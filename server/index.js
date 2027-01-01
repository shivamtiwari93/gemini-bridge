#!/usr/bin/env node
'use strict';
/*
 * gemini-bridge: a small MCP (stdio) server that lets an MCP client, such as
 * Claude Cowork, ask Gemini models through the locally installed Antigravity
 * CLI (`agy`), which replaced Gemini CLI for personal Google accounts in 2026.
 *
 * It has no dependencies: it speaks newline-delimited JSON-RPC itself and
 * shells out to `agy --input-format stream-json --output-format stream-json`.
 *
 * Every run is a job. Desktop clients cut a tool call off after about a
 * minute, while a high-effort run can take many minutes, so a call returns
 * the answer if it arrives in time and a job_id to poll otherwise.
 */

const { spawn, execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// The version lives in package.json, which ships beside this folder in every install.
function readVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

// Not readline: it also ends a line at U+2028 and U+2029, which JSON may contain as they are.
function onLines(stream, onLine) {
  let rest = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    lines.forEach(onLine);
  });
  stream.on('end', () => rest && onLine(rest));
}

const SERVER_INFO = { name: 'gemini-bridge', title: 'Gemini Bridge', version: readVersion() };
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MAX_ANSWER_CHARS = 200000;
const KEEP_FINISHED_MS = 60 * 60 * 1000;
// agy cuts a prompt off at 64K tokens and can still report success. Dense text gets there
// at around 150 KB, ordinary text at around 190 KB.
const MAX_PROMPT_BYTES = 150000;
const MAX_LISTED_FILES = 400;
const MAX_LIST_BYTES = 30000;
const MAX_PICTURES = 4;
const MAX_PICTURE_BYTES = 20 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 600000;
const MAX_RESULT_BYTES = 980000; // some clients refuse a tool result over 1 MB

// ── Settings (environment variables; the desktop extension fills them in) ────

// An option left blank in the extension settings can arrive as "" or as the
// unsubstituted "${user_config.name}" placeholder. Both mean "not set".
function setting(name) {
  const value = (process.env[name] || '').trim();
  return value.startsWith('${') ? '' : value;
}

function numberSetting(name, fallback, min, max) {
  const n = Number(setting(name));
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.max(min, n)) : fallback;
}

const HOME = os.homedir();
const DEFAULT_MODEL = setting('GEMINI_BRIDGE_MODEL');
const DEFAULT_EFFORT = setting('GEMINI_BRIDGE_EFFORT');
const flagSetting = (name) => /^(1|true|yes|on)$/i.test(setting(name));
const ALLOW_WRITE = flagSetting('GEMINI_BRIDGE_ALLOW_WRITE');
const ALLOW_ACTIONS = flagSetting('GEMINI_BRIDGE_ALLOW_ACTIONS');
const LOAD_ALL_TOOLS = flagSetting('GEMINI_BRIDGE_LOAD_ALL_TOOLS');
const MAX_WAIT_S = numberSetting('GEMINI_BRIDGE_MAX_WAIT', 45, 1, 3600);
const JOB_TIMEOUT_S = numberSetting('GEMINI_BRIDGE_JOB_TIMEOUT', 3600, 10, 86400);
const WORKDIR = setting('GEMINI_BRIDGE_WORKDIR').replace(/^~(?=\/)/, HOME) || path.join(HOME, '.gemini-bridge');

// After its result, agy normally exits at once. If it does not, the answer is
// handed over anyway and agy gets this long to finish saving the conversation.
const SETTLE_MS = 3000;
const LINGER_MS = 45000;

// ── Finding and launching the Antigravity CLI ────────────────────────────────

// Desktop apps start servers with a short PATH, so look in the usual places too.
const EXTRA_BIN_DIRS = [path.join(HOME, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin'];

function isExecutable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function findAgy() {
  const explicit = setting('AGY_BIN');
  if (explicit) {
    if (isExecutable(explicit)) return explicit;
    throw new Error(`The Antigravity CLI path (AGY_BIN) is "${explicit}", which is not an executable file. Use the full path that \`which agy\` prints.`);
  }
  const dirs = [...(process.env.PATH || '').split(path.delimiter), ...EXTRA_BIN_DIRS];
  for (const dir of dirs) {
    if (dir && isExecutable(path.join(dir, 'agy'))) return path.join(dir, 'agy');
  }
  throw new Error(
    'The Antigravity CLI (`agy`) was not found. Install it from https://antigravity.google/docs/cli/getting-started, ' +
      'sign in with `agy login`, or put its full path in the setting "Antigravity CLI path" (AGY_BIN).'
  );
}

function childEnv(bin) {
  const dirs = [path.dirname(bin), ...EXTRA_BIN_DIRS, ...(process.env.PATH || '').split(path.delimiter)];
  const env = { ...process.env, PATH: [...new Set(dirs.filter(Boolean))].join(path.delimiter) };
  // With these set, agy takes the computer for a remote one and does not look in the keychain.
  for (const name of ['SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY']) delete env[name];
  return env;
}

// agy always starts here and never in the folder it is asked about: it runs the hooks
// and MCP servers it finds in its starting folder (.agents/) without asking, and in the
// folders above it up to a repository root. So the folder has to be ours alone, nothing may be
// written to it, and it is not in the temp folder, where sandboxed commands may write.
function scratchFolder() {
  if (!path.isAbsolute(WORKDIR)) throw new Error('GEMINI_BRIDGE_WORKDIR must be an absolute path.');
  fs.mkdirSync(WORKDIR, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(WORKDIR);
  const ours = stat.isDirectory() && (!process.getuid || stat.uid === process.getuid()) && !(stat.mode & 0o022);
  if (!ours) throw new Error(`The working folder ${WORKDIR} must be a folder that only you can write to. Set GEMINI_BRIDGE_WORKDIR to another one.`);
  const scratch = fs.realpathSync.native(WORKDIR);
  markAsRepository(scratch);
  writeAgent(scratch);
  return scratch;
}

// The least that Git accepts as a repository. agy stops looking for hooks there, which matters
// when the home folder above is a repository itself. An empty .git folder does not stop it.
function markAsRepository(scratch) {
  const git = path.join(scratch, '.git');
  if (fs.existsSync(path.join(git, 'HEAD'))) return;
  for (const dir of ['objects', 'refs']) fs.mkdirSync(path.join(git, dir), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(git, 'HEAD'), 'ref: refs/heads/main\n');
}

// agy's own agent brings its full set of tools and instructions to every conversation. This one has
// the few that most runs need, which takes a new conversation from about 11,600 input tokens to
// about 3,000. A request can ask for agy's own agent instead (all_tools).
// It is a workspace agent of the folder above, so the user's own setup stays as it is.
// With write access on, the user's own hooks and rules are kept, since they may guard edits.
const AGENT = ALLOW_WRITE ? 'gemini-bridge-write' : 'gemini-bridge';
function writeAgent(scratch) {
  // agy hands over an answer in a set format (--json-schema) through `finish`.
  const tools = ['read_file', 'search_web', 'generate_image', 'finish', ...(ALLOW_WRITE ? ['edit_file', 'write_file', 'run_command', 'command_status'] : [])];
  const text = [
    '---',
    `name: ${AGENT}`,
    'description: Answers a question or task handed over by another program.',
    `tools: [${tools.join(', ')}]`,
    'excludeDefaultComponents: true',
    'subagent: false',
    'inheritMcp: false',
    `inheritCustomizations: ${ALLOW_WRITE}`,
    '---',
    '',
    '# Role',
    'Another program hands you a question or a task, and your last message goes back to it as the answer.',
    'Use your tools when they help. Make the answer complete on its own, and say what you could not check.',
    '',
  ].join('\n');
  const file = path.join(scratch, '.agents', 'agents', `${AGENT}.md`);
  try {
    if (fs.readFileSync(file, 'utf8') === text) return;
  } catch {}
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, text);
}

// ── What a run may do ────────────────────────────────────────────────────────

function readAgySettings() {
  try {
    const text = fs.readFileSync(path.join(HOME, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8');
    const data = JSON.parse(text.replace(/^\uFEFF/, ''));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

const isUnder = (inner, outer) => !/^\.\.(\/|$)/.test(path.relative(outer, inner));

// agy lets every run read the system temp folder. A rule against it would also shut out a cwd
// inside it or around it, because "deny" beats "allow".
function closedTempFolders(cwd) {
  const real = (dir) => {
    try {
      return fs.realpathSync.native(dir);
    } catch {
      return '';
    }
  };
  const inside = (dir) => cwd && (isUnder(cwd, dir) || isUnder(dir, cwd));
  return [...new Set([real(os.tmpdir()), real('/tmp')])].filter((dir) => dir && !inside(dir));
}

// Passed with --settings, so it holds for one run and is never saved. These rules should take the
// place of the ones in settings.json, so the user's own "deny" and "ask" rules are repeated.
// A denied tool is refused and the run goes on. A tool that no rule names would need a
// person's approval, which ends the run: hence a rule for everything known in advance.
function runSettings({ sandbox, cwd, actions }, scratch, pictures = []) {
  const own = readAgySettings();
  const rules = (name) => {
    const list = own.permissions && own.permissions[name];
    return Array.isArray(list) ? list.filter((rule) => typeof rule === 'string') : [];
  };
  const write = sandbox === 'workspace-write';
  // Tools that reach past files and commands: MCP servers, web addresses and the browser. Allowing
  // web addresses also gives sandboxed commands the network.
  const outside = ['mcp(*)', 'read_url(*)', 'execute_url(*)'];
  const settings = {
    allowNonWorkspaceAccess: false,
    permissions: {
      allow: [
        ...(cwd ? [`${write ? 'write_file' : 'read_file'}(${cwd})`] : []),
        ...pictures.map((file) => `read_file(${file})`),
        ...(actions ? outside : []),
      ],
      ask: rules('ask'),
      deny: [
        ...rules('deny'),
        ...(write ? [`write_file(${scratch})`] : ['write_file(*)', 'command(*)', ...closedTempFolders(cwd).map((dir) => `read_file(${dir})`)]),
        ...(actions ? [] : outside),
      ],
    },
  };
  if (write) settings.enableTerminalSandbox = true;
  // "strict" is the user asking for more care than this, so it stays.
  if (own.toolPermission !== 'strict') settings.toolPermission = write ? 'proceed-in-sandbox' : 'request-review';
  return settings;
}

// The model is told its limits, because it cannot see them and a refusal can end its turn.
function preamble({ sandbox, cwd, allTools, actions }) {
  const write = sandbox === 'workspace-write';
  const can = [
    write ? `read and edit files under ${cwd}` : cwd ? `read files under ${cwd}` : '',
    write ? `run commands in a sandbox ${actions ? 'with' : 'without'} network access` : '',
    'search the web',
    'create images',
    allTools ? 'start sub-agents' : '',
    actions ? "use the user's MCP servers and browser for what the task asks" : '',
  ].filter(Boolean);
  const cannot = [cwd ? '' : 'You have no files to read.', write ? '' : 'You cannot edit files or run commands.'].filter(Boolean);
  return (
    `[Nobody is here to approve actions. You can ${can.join(', ').replace(/, ([^,]*)$/, ' and $1')}. ` +
    [...cannot, cwd ? 'Use full paths.' : '', allTools ? 'Wait for your sub-agents before you answer.' : ''].filter(Boolean).join(' ').replace(/$/, ' ') +
    'Anything else is refused and can end your turn, so answer with what you have.]\n\n'
  );
}

// With agy's own agent, a prompt can start with its commands, such as /browser or /plan. They only
// count in front, so what the bridge has to say goes behind them. A path is not a command.
function message(settings, prompt, list) {
  const next = (text) => (settings.allTools && /^\s*(\/[a-z][\w:-]*)(?=\s|$)/i.exec(text)) || [];
  let commands = '';
  let rest = prompt;
  for (let [all, name] = next(rest); name && !fs.existsSync(name); [all, name] = next(rest)) {
    commands += `${name} `;
    rest = rest.slice(all.length);
  }
  return `${commands}${preamble(settings)}${list}${commands ? rest.trimStart() : prompt}`;
}

// ── Pictures ─────────────────────────────────────────────────────────────────

const PICTURE_TYPES = [
  ['image/png', '.png', /^\x89PNG/],
  ['image/jpeg', '.jpg', /^\xff\xd8\xff/],
  ['image/gif', '.gif', /^GIF8/],
  ['image/webp', '.webp', /^RIFF.{4}WEBP/s],
];

// Goes by the content: a name could make any private file pass for a picture.
function pictureType(file) {
  const head = Buffer.alloc(12);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, head, 0, 12, 0);
  } finally {
    fs.closeSync(fd);
  }
  return PICTURE_TYPES.find(([, , start]) => start.test(head.toString('latin1')));
}

function resolvePictures(value) {
  if (value === undefined || value === null || value === '') return [];
  if (!Array.isArray(value) || value.some((file) => typeof file !== 'string')) throw new Error('`images` must be a list of file paths.');
  if (value.length > 10) throw new Error('`images` can hold up to 10 files.');
  return value.map((name) => {
    const file = name.startsWith('~/') ? path.join(HOME, name.slice(2)) : name;
    if (!path.isAbsolute(file)) throw new Error(`\`images\` needs absolute paths, not ${JSON.stringify(name)}.`);
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {}
    if (!stat || !stat.isFile()) throw new Error(`No such file on the machine running gemini-bridge: ${file}`);
    if (stat.size > MAX_PICTURE_BYTES) throw new Error(`${file} is larger than ${MAX_PICTURE_BYTES / 1024 / 1024} MB.`);
    if (!pictureType(file)) throw new Error(`${file} is not a PNG, JPEG, GIF or WebP image.`);
    return fs.realpathSync.native(file);
  });
}

// agy takes no pictures on its command line, so the model opens them. It gets copies in the
// bridge's own folder, which needs no access to the folders they came from.
const lentFiles = new Set();
function takeBack(files) {
  for (const file of files) {
    try {
      fs.rmSync(file, { force: true });
      lentFiles.delete(file);
    } catch {}
  }
}
process.on('exit', () => takeBack([...lentFiles]));

function lendPictures(scratch, files) {
  const dir = path.join(scratch, 'images');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const old of fs.readdirSync(dir)) {
    // Another bridge may use this folder at the same time and be faster.
    // Only names made here count: the user may have chosen a folder with pictures of their own.
    if (!/^[0-9a-f]{12}\.(png|jpg|gif|webp)$/.test(old)) continue;
    try {
      const file = path.join(dir, old);
      if (Date.now() - fs.lstatSync(file).mtimeMs > 24 * 3600 * 1000) fs.rmSync(file, { force: true });
    } catch {}
  }
  return files.map((file) => {
    const copy = path.join(dir, `${crypto.randomBytes(6).toString('hex')}${pictureType(file)[1]}`);
    lentFiles.add(copy);
    fs.writeFileSync(copy, fs.readFileSync(file), { mode: 0o600 });
    return copy;
  });
}

// What the run created. agy keeps it in the folder of the conversation, next to what earlier runs did.
function createdPictures(job) {
  if (!job.sessionId) return [];
  const dir = path.join(HOME, '.gemini', 'antigravity-cli', 'brain', path.basename(job.sessionId));
  return picturesIn(dir, job.startedAt, job.endedAt);
}

// Links are left out: they could lead to any file.
function picturesIn(dir, from, to) {
  let names = [];
  try {
    names = fs.readdirSync(dir).sort();
  } catch {}
  return names
    .map((name) => path.join(dir, name))
    .filter((file) => {
      try {
        const stat = fs.lstatSync(file);
        return stat.isFile() && stat.mtimeMs >= from && stat.mtimeMs <= to && pictureType(file);
      } catch {
        return false;
      }
    });
}

// The client may run where it cannot open files of this computer, so it gets the picture itself
// too, made smaller if it is large. `sips` comes with macOS; elsewhere a large one stays a path.
async function preview(file) {
  const [type] = pictureType(file);
  if (fs.statSync(file).size <= MAX_PREVIEW_BYTES / 2) return { type: 'image', data: fs.readFileSync(file, 'base64'), mimeType: type };
  const small = path.join(WORKDIR, 'images', `${crypto.randomBytes(6).toString('hex')}.jpg`); // a folder only this user can open
  lentFiles.add(small);
  try {
    await new Promise((resolve, reject) => {
      execFile('/usr/bin/sips', ['-s', 'format', 'jpeg', '-Z', '1024', file, '--out', small], { timeout: 10000 }, (err) => (err ? reject(err) : resolve()));
    });
    // sips also enlarges, so a small picture with a lot of detail can come out bigger than it was.
    if (fs.statSync(small).size >= fs.statSync(file).size) throw new Error('not smaller');
    return { type: 'image', data: fs.readFileSync(small, 'base64'), mimeType: 'image/jpeg' };
  } catch {
    return fs.statSync(file).size <= MAX_PREVIEW_BYTES ? { type: 'image', data: fs.readFileSync(file, 'base64'), mimeType: type } : null;
  } finally {
    takeBack([small]);
  }
}

async function withPictures(job, result) {
  if (job.status === 'running') return result;
  const files = createdPictures(job);
  if (!files.length) return result;
  const text = `${result.text}\n${files.map((file) => `[Created image: ${file}]`).join('\n')}`;
  const pictures = [];
  let room = MAX_RESULT_BYTES - Buffer.byteLength(JSON.stringify(text));
  for (const file of files.slice(0, MAX_PICTURES)) {
    const picture = await preview(file).catch(() => null);
    if (picture && picture.data.length <= room) {
      pictures.push(picture);
      room -= picture.data.length;
    }
  }
  return { ...result, text, pictures };
}

// agy has no tool that lists a folder, and a read-only run may not use the shell for it.
// The files nearest the top come first, in case there are too many.
const SKIPPED_FOLDERS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', 'target', '.next', '.cache']);
function listFiles(root, maxBytes) {
  const files = [];
  const skipped = new Set();
  const queue = [''];
  let bytes = 0;
  let partial = false;
  for (let visited = 0; queue.length && files.length < MAX_LISTED_FILES && visited < 2000; visited += 1) {
    const dir = queue.shift();
    let entries = [];
    try {
      entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true });
    } catch (err) {
      if (!dir) throw new Error(`Cannot list the files in ${root}: ${err.message}`);
      partial = true;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIPPED_FOLDERS.has(entry.name)) skipped.add(entry.name);
        else queue.push(file);
      } else if (entry.name !== '.DS_Store' && (entry.isFile() || linksToFileInside(root, file))) {
        const size = Buffer.byteLength(file) + 1;
        // A line break in a name could pass for the end of this list.
        if (files.length === MAX_LISTED_FILES || bytes + size > maxBytes || /[\p{Cc}\u2028\u2029]/u.test(file)) partial = true;
        else {
          files.push(file);
          bytes += size;
        }
      }
    }
  }
  const heading = `Files in that folder${partial || queue.length ? ', not all of them' : ''}${skipped.size ? `, without folders named ${[...skipped].join(', ')}` : ''}`;
  return `[${heading}:\n${files.join('\n') || (partial ? '(none shown)' : '(none)')}]\n\n`;
}

// agy looks at where a link leads, and refuses a file outside the folder.
function linksToFileInside(root, file) {
  try {
    const real = fs.realpathSync.native(path.join(root, file));
    return isUnder(real, root) && fs.statSync(real).isFile();
  } catch {
    return false;
  }
}

// A slug can carry its effort, as in gemini-4-neon-high. An effort the caller names wins over it.
function pickModel(model, effort, fallbackEffort) {
  const [, base, suffix] = /^(.+)-(low|medium|high|xhigh|max)$/.exec(model) || [];
  if (suffix && !effort) return { model, effort: '', effortLabel: suffix };
  const chosen = effort || fallbackEffort;
  return { model: base || model, effort: chosen, effortLabel: chosen || 'default' };
}

// ── Jobs ─────────────────────────────────────────────────────────────────────

const jobs = new Map(); // job id → job
const sessions = new Map(); // conversation id → the settings it was started with
let shuttingDown = false;

const isAlive = (job) => Boolean(job.child && job.child.pid && job.child.exitCode === null && !job.child.signalCode);

function pruneJobs() {
  const cutoff = Date.now() - KEEP_FINISHED_MS;
  for (const [id, job] of jobs) {
    if (job.status !== 'running' && job.endedAt < cutoff && !isAlive(job)) jobs.delete(id);
  }
}

function finish(job, status) {
  if (job.status !== 'running') return;
  job.status = status;
  job.endedAt = Date.now();
  clearTimeout(job.timeoutTimer);
  clearTimeout(job.settleTimer);
  for (const wake of [...job.waiters]) wake();
}

// agy runs in its own process group so its helpers stop with it.
function kill(job) {
  if (!isAlive(job)) return;
  const signal = (name) => {
    try {
      process.kill(-job.child.pid, name);
    } catch {
      try {
        job.child.kill(name);
      } catch {}
    }
  };
  signal('SIGTERM');
  clearTimeout(job.killTimer);
  job.killTimer = setTimeout(() => signal('SIGKILL'), 5000);
}

function addError(job, message) {
  const text = String(message || '').trim();
  if (text && !job.errors.includes(text)) job.errors.push(text);
}

const USAGE_KEYS = ['input_tokens', 'cache_read_tokens', 'output_tokens', 'thinking_tokens'];

// A new conversation: the result's totals. A follow-up: the steps of this run added up,
// because the result can count the whole conversation.
function usageOf(job) {
  const total = job.result && job.result.usage;
  if (!job.isFollowUp || !job.stepUsage.size) return { usage: total || null, isTotal: Boolean(total && job.isFollowUp) };
  const usage = Object.fromEntries(USAGE_KEYS.map((key) => [key, 0]));
  for (const step of job.stepUsage.values()) for (const key of USAGE_KEYS) usage[key] += Number(step[key] || 0);
  return { usage, isTotal: false };
}

function rememberSession(job, id) {
  if (typeof id !== 'string' || !id) return;
  job.sessionId = id;
  sessions.set(id, job.settings);
}

function onAgyEvent(job, event) {
  if (job.status !== 'running') return;
  job.lastEventAt = Date.now();
  if (event.event === 'init') {
    const { model, agent } = event.init || {};
    if (model) job.modelLabel = model;
    // agy keeps a conversation on the agent it began with. Its own, which it leaves unnamed, has every tool.
    const lacks =
      agent && job.settings.allTools ? 'without all_tools' : agent && agent !== AGENT && job.settings.sandbox === 'workspace-write' ? 'without write access' : '';
    if (!agent) job.settings.allTools = true;
    if (lacks) {
      addError(job, `This conversation was started ${lacks} and cannot get it later. Start a new one, without session_id.`);
      finish(job, 'failed');
      kill(job);
    } else rememberSession(job, event.conversation_id);
  } else if (event.event === 'step_update' && event.step_update) {
    const step = event.step_update;
    if (step.usage) job.stepUsage.set(step.step_index, step.usage);
    if (step.step_type === 'agent_response') {
      if (typeof step.text_delta === 'string') job.streamed += step.text_delta;
      job.activity = 'writing the answer';
    } else if (step.step_type === 'tool') {
      const info = step.tool_info || {};
      const name = step.tool_name || info.name || 'a tool';
      job.activity = `using ${name}`;
      if (step.state === 'ERROR' && /deny rule|denied permission/i.test(JSON.stringify([info.error, info.output]))) {
        const { Path, CommandLine } = info.parameters || {};
        job.refused.add(Path || CommandLine ? `${name}(${Path || CommandLine})` : name);
      }
    }
  } else if (event.event === 'result' && event.result) {
    job.result = event.result;
    if (event.result.conversation_id) rememberSession(job, event.result.conversation_id);
    job.settleTimer = setTimeout(() => {
      settle(job);
      job.lingerTimer = setTimeout(() => kill(job), LINGER_MS);
    }, SETTLE_MS);
  }
}

// Turns what agy reported into the outcome of the job. SUCCESS alone proves little:
// a run that ended on a refused tool reports it too, with an empty response. What was
// streamed before that is an opening line and not an answer.
function settle(job) {
  if (job.status !== 'running') return;
  const result = job.result || {};
  // The steps say more, such as which file, so this list only counts without them.
  for (const denied of !job.refused.size && Array.isArray(result.denied_actions) ? result.denied_actions : []) {
    job.refused.add(typeof denied === 'string' ? denied : denied.display_name || denied.action || 'a tool');
  }
  const structured = result.structured_output;
  const response = structured === undefined || structured === null ? String(result.response || '').trim() : JSON.stringify(structured, null, 2);
  job.answer = response || job.streamed.trim();
  if (result.error) addError(job, result.error);
  // Left out when a turn ends normally; otherwise the answer is only a part of one.
  if (result.finished_reason) addError(job, `Gemini stopped early (${result.finished_reason}).`);

  if (job.cancelRequested) return finish(job, 'cancelled');
  if (job.wantsFormat && response && result.status === 'SUCCESS' && (structured === undefined || structured === null)) {
    addError(job, 'Gemini did not answer in the format of output_schema.');
    return finish(job, 'failed');
  }
  if (result.status === 'SUCCESS' && response && !result.finished_reason && !job.timedOut) return finish(job, 'done');
  if (result.status === 'SUCCESS' && !response) {
    addError(
      job,
      job.refused.size
        ? 'Gemini stopped without an answer, because it tried something this bridge does not allow. Put what it needs in the prompt, or pass the folder as cwd.'
        : 'Gemini finished without writing an answer.'
    );
  }
  finish(job, 'failed');
}

function startRun({ prompt, list, sessionId, settings, schema, pictures }) {
  const bin = findAgy();
  const scratch = scratchFolder();
  const { model, effort, effortLabel, sandbox, allTools } = settings;
  const lent = lendPictures(scratch, pictures);

  // The mode is named because the default one, "auto", reads files anywhere and runs commands.
  const args = ['--input-format', 'stream-json', '--output-format', 'stream-json'];
  if (!allTools) args.push('--disable-slash-commands', '--agent', AGENT);
  args.push('--mode', 'accept-edits', '--settings', JSON.stringify(runSettings(settings, scratch, lent)));
  if (schema) args.push('--json-schema', schema);
  if (sandbox === 'workspace-write') args.push('--sandbox');
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  if (sessionId) args.push('--conversation', sessionId);

  const ownModel = readAgySettings().model;
  const job = {
    id: `job_${crypto.randomBytes(4).toString('hex')}`,
    status: 'running',
    startedAt: Date.now(),
    lastEventAt: Date.now(),
    endedAt: 0,
    settings,
    modelLabel: model || (typeof ownModel === 'string' && ownModel ? `${ownModel} (Antigravity default)` : 'Antigravity default'),
    effortLabel,
    sessionId: sessionId || '',
    isFollowUp: Boolean(sessionId),
    wantsFormat: Boolean(schema),
    result: null,
    streamed: '',
    answer: '',
    stepUsage: new Map(),
    refused: new Set(),
    errors: [],
    stderrTail: '',
    activity: '',
    exit: '',
    waiters: new Set(),
    cancelRequested: false,
    timedOut: false,
    child: null,
  };

  let child;
  try {
    child = spawn(bin, args, { cwd: scratch, env: childEnv(bin), stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  } catch (err) {
    takeBack(lent);
    throw err;
  }
  job.child = child;
  pruneJobs();
  jobs.set(job.id, job); // not before spawn, which can throw

  // One message and the end of input: agy answers it, then exits.
  child.stdin.on('error', () => {});
  const attached = lent.length ? `\n\n[Attached images. Open them with read_file before you answer:\n${lent.join('\n')}]` : '';
  child.stdin.end(`${JSON.stringify({ event: 'user', message: { content: message(settings, prompt, list) + attached } })}\n`);

  onLines(child.stdout, (line) => {
    try {
      onAgyEvent(job, JSON.parse(line));
    } catch {
      // Not an event line; ignore it.
    }
  });
  child.stderr.on('data', (chunk) => {
    job.stderrTail = (job.stderrTail + chunk.toString()).slice(-4000);
  });

  child.on('error', (err) => {
    addError(job, `Could not start ${bin}: ${err.message}`);
    job.exit = 'not started';
    finish(job, 'failed');
  });

  // A helper that outlives agy can hold its output open, and then 'close' never comes.
  child.on('exit', () => {
    job.drainTimer = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {}
      child.stdout.destroy();
      child.stderr.destroy();
    }, 2000);
  });

  child.on('close', (code, signal) => {
    clearTimeout(job.drainTimer);
    clearTimeout(job.killTimer);
    clearTimeout(job.lingerTimer);
    takeBack(lent);
    job.exit = signal ? `signal ${signal}` : `exit code ${code}`;
    settle(job);
    if (shuttingDown && ![...jobs.values()].some(isAlive)) process.exit(0);
  });

  job.timeoutTimer = setTimeout(() => {
    job.timedOut = true;
    addError(job, `Stopped after ${JOB_TIMEOUT_S}s, the limit for one run (GEMINI_BRIDGE_JOB_TIMEOUT).`);
    kill(job);
  }, JOB_TIMEOUT_S * 1000);

  return job;
}

// Resolves when the job ends, the time runs out, or the request is cancelled.
function waitFor(job, seconds, ctx) {
  if (job.status !== 'running' || seconds <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      clearInterval(ticker);
      job.waiters.delete(wake);
      ctx.wake = null;
      resolve();
    };
    const timer = setTimeout(wake, seconds * 1000);
    const ticker = setInterval(() => sendProgress(ctx, job), 10000);
    job.waiters.add(wake);
    ctx.wake = wake;
  });
}

// ── Turning a job into a tool result ─────────────────────────────────────────

function duration(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}
const elapsed = (job) => duration((job.endedAt || Date.now()) - job.startedAt);

function footer(job) {
  const parts = [];
  if (job.sessionId) parts.push(`session_id ${job.sessionId}`);
  parts.push(`model ${job.modelLabel}`, `effort ${job.effortLabel}`, elapsed(job));
  const { usage, isTotal } = usageOf(job);
  if (usage) {
    const n = (key) => Number(usage[key] || 0).toLocaleString('en-US');
    const cached = usage.cache_read_tokens ? `, ${n('cache_read_tokens')} from cache` : '';
    parts.push(
      `${isTotal ? 'conversation total ' : ''}tokens ${n('input_tokens')} in${cached}, ` +
        `${n('output_tokens')} out (${n('thinking_tokens')} thinking)`
    );
  }
  return `[gemini-bridge: ${parts.join(' | ')}]`;
}

function clip(text) {
  if (text.length <= MAX_ANSWER_CHARS) return text;
  return `${text.slice(0, MAX_ANSWER_CHARS)}\n\n[Cut off here: the answer was ${text.length.toLocaleString('en-US')} characters long.]`;
}

function hintFor(text) {
  if (/authenticat|sign(ed)?[ -]?in|log(ged)?[ -]?in|credential|keyring/i.test(text)) {
    return 'To sign in, run `agy login` in a terminal once, then try again.';
  }
  if (/RESOURCE_EXHAUSTED|quota/i.test(text)) return 'To see what is left of the plan, run `agy usage` in a terminal.';
  return '';
}

// Says how a refused browser or MCP tool could be allowed. Goes by the name of the tool alone:
// a command or a path can contain any word.
function wayIn(job) {
  if (job.settings.actions || ![...job.refused].some((name) => /mcp|browser|url|devtools/i.test(name.split('(')[0]))) return '';
  return ALLOW_ACTIONS
    ? '. Pass allow_actions: true in a new conversation to allow it.'
    : '. To allow it, the user can turn on "Let Gemini use your browser and MCP servers" (allow_actions) in the settings of this bridge.';
}

async function render(job) {
  return withPictures(job, describe(job));
}

function describe(job) {
  if (job.status === 'running') {
    const lines = [`Gemini is still working (${elapsed(job)} so far).`, `job_id: ${job.id}`];
    if (job.activity) lines.push(`Latest activity: ${job.activity}, ${duration(Date.now() - job.lastEventAt)} ago`);
    lines.push('Call gemini_result with this job_id to keep waiting, or gemini_cancel to stop the run.');
    return { text: lines.join('\n') };
  }
  const refused = job.refused.size ? `Refused by this bridge's rules: ${[...job.refused].join(', ')}${wayIn(job)}` : '';
  if (job.status === 'cancelled') {
    const partial = job.answer ? `\n\nOutput so far:\n${clip(job.answer)}` : '';
    return { text: `Gemini run ${job.id} was cancelled after ${elapsed(job)}.${partial}` };
  }
  if (job.status === 'failed') {
    const why = job.errors.length ? job.errors.join('\n') : job.stderrTail.trim() || 'agy gave no error message.';
    const partial = job.answer ? `Output so far:\n${clip(job.answer)}` : '';
    const head = `Gemini run failed (${job.exit || (job.result && job.result.status) || 'no exit yet'}).`;
    return { isError: true, text: [head, why, hintFor(why), refused, partial, footer(job)].filter(Boolean).join('\n\n') };
  }
  return { text: `${clip(job.answer)}\n\n${refused ? `${refused}\n` : ''}${footer(job)}` };
}

// ── Tools ────────────────────────────────────────────────────────────────────

function toolDefinitions() {
  const geminiProperties = {
    prompt: {
      type: 'string',
      description: 'The whole question or task. Gemini sees nothing else, so include the context it needs.',
    },
    model: {
      type: 'string',
      description:
        'Model slug from gemini_models, with or without its effort: gemini-4-neon or gemini-4-neon-high. ' +
        `Default: ${DEFAULT_MODEL || 'the one chosen in Antigravity'}.`,
    },
    effort: {
      type: 'string',
      enum: EFFORTS,
      description:
        `Reasoning effort. Default: ${DEFAULT_EFFORT || "the model's own"}. Higher levels are slower and use more of ` +
        'the plan; not every model has every level.',
    },
    session_id: {
      type: 'string',
      description:
        'Continue an earlier Gemini conversation: the session_id shown under a previous answer. ' +
        'The model, effort, folder and set of tools carry over unless given again.',
    },
    cwd: {
      type: 'string',
      description:
        'Absolute path of a folder, on the machine this server runs on, whose files Gemini may read. It gets a list of ' +
        `their names, up to ${MAX_LISTED_FILES}, but cannot search them, so name the files that matter in a large folder. ` +
        'A path from inside a sandbox or VM does not exist there. Default: no files.',
    },
    images: {
      type: 'array',
      items: { type: 'string' },
      description: 'Absolute paths of up to 10 PNG, JPEG, GIF or WebP files for Gemini to look at. They need not be in cwd.',
    },
    output_schema: {
      type: 'object',
      description: 'JSON Schema for the answer. Gemini then answers with JSON that fits it.',
    },
    all_tools: {
      type: 'boolean',
      description:
        "Use Antigravity's own agent with its full set of tools instead of the small default one: sub-agents, the user's own rules and " +
        `skills, and commands at the start of the prompt such as /plan. Default: ${LOAD_ALL_TOOLS}. It adds about 9,000 tokens, and ` +
        'web search, reading files and creating images work without it. It cannot be added to a conversation later.',
    },
    wait_seconds: {
      type: 'number',
      description: `Seconds to wait for the answer before returning a job_id instead. Default and maximum: ${MAX_WAIT_S}.`,
    },
  };
  if (ALLOW_WRITE) {
    geminiProperties.sandbox = {
      type: 'string',
      enum: ['read-only', 'workspace-write'],
      description:
        'read-only (default): Gemini can read files under cwd but not change them. workspace-write: it may also edit them ' +
        'and run commands in a sandbox, and change files in the system temp folder and build caches. This does not carry over to follow-ups.',
    };
  }
  if (ALLOW_ACTIONS) {
    geminiProperties.allow_actions = {
      type: 'boolean',
      description:
        "Let this run use the user's MCP servers and Google Chrome, with nobody checking each step. Set it to " +
        'true only when the task needs one of them. It turns all_tools on. If the request names an MCP server, name it in the prompt. Only for the Chrome of the user, start the prompt with /browser and the task. This does not carry over to follow-ups.',
    };
  }

  return [
    {
      name: 'gemini',
      title: 'Ask Gemini',
      description:
        'Ask a Google Gemini model through the Antigravity CLI installed on this machine, and get its answer. ' +
        'Use it for a second opinion, a review, or to hand over a self-contained question or task. ' +
        'Gemini does not see this conversation. It can search the web and create images. A run can take minutes at high effort: if it is not ' +
        'done within wait_seconds, the result is a job_id, and gemini_result with that job_id keeps waiting. ' +
        'To ask a follow-up in the same Gemini conversation, pass session_id.',
      inputSchema: { type: 'object', properties: geminiProperties, required: ['prompt'], additionalProperties: false },
      annotations: {
        title: 'Ask Gemini',
        readOnlyHint: !ALLOW_WRITE && !ALLOW_ACTIONS,
        destructiveHint: ALLOW_WRITE || ALLOW_ACTIONS,
        openWorldHint: true,
      },
    },
    {
      name: 'gemini_result',
      title: 'Get Gemini result',
      description:
        'Wait for a Gemini run that was still working, and return its answer when it is done. ' +
        'Call it again with the same job_id while the result says Gemini is still working.',
      inputSchema: {
        type: 'object',
        properties: {
          job_id: { type: 'string', description: 'The job_id from a gemini result.' },
          wait_seconds: {
            type: 'number',
            description: `Seconds to wait this time; 0 only reports the status. Default and maximum: ${MAX_WAIT_S}.`,
          },
        },
        required: ['job_id'],
        additionalProperties: false,
      },
      annotations: { title: 'Get Gemini result', readOnlyHint: true, openWorldHint: false },
    },
    {
      name: 'gemini_cancel',
      title: 'Cancel Gemini run',
      description: 'Stop a Gemini run that is still working.',
      inputSchema: {
        type: 'object',
        properties: { job_id: { type: 'string', description: 'The job_id of the run to stop.' } },
        required: ['job_id'],
        additionalProperties: false,
      },
      annotations: { title: 'Cancel Gemini run', readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    {
      name: 'gemini_models',
      title: 'List Gemini models',
      description: 'List the models this Antigravity account can use, with their effort levels, and the defaults.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { title: 'List Gemini models', readOnlyHint: true, openWorldHint: false },
    },
  ];
}

function optionalString(value, name, pattern) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error(`\`${name}\` is not a valid value: ${JSON.stringify(value)}`);
  return value;
}

function optionalBoolean(value, name) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 'false') return value === 'true';
  throw new Error(`\`${name}\` must be true or false.`);
}

// Some clients send an object as JSON text.
function optionalSchema(value) {
  if (value === undefined || value === null || value === '') return '';
  let schema = value;
  try {
    if (typeof value === 'string') schema = JSON.parse(value);
  } catch {}
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) throw new Error('`output_schema` must be a JSON Schema object.');
  const text = JSON.stringify(schema);
  if (Buffer.byteLength(text) > 100000) throw new Error('`output_schema` is larger than 100 KB.'); // Linux allows 128 KB for one argument
  return text;
}

function waitSeconds(value) {
  const n = Number(value);
  return value === undefined || value === null || !Number.isFinite(n) ? MAX_WAIT_S : Math.min(MAX_WAIT_S, Math.max(0, n));
}

function resolveCwd(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') throw new Error('`cwd` must be a string.');
  const dir = value.startsWith('~/') ? path.join(HOME, value.slice(2)) : value;
  if (!path.isAbsolute(dir)) throw new Error('`cwd` must be an absolute path.');
  try {
    // The real path, because that is what the permission rules are matched against.
    if (fs.statSync(dir).isDirectory()) return fs.realpathSync.native(dir);
  } catch {}
  throw new Error(
    `\`cwd\` is not a folder on the machine running gemini-bridge: ${dir}. ` +
      'Leave it out, or put the file contents Gemini needs in the prompt.'
  );
}

function findJob(args) {
  const job = jobs.get(args.job_id);
  if (job) return job;
  const known = [...jobs.keys()];
  throw new Error(
    `No Gemini run with job_id ${JSON.stringify(args.job_id)}. ` +
      (known.length ? `Known: ${known.join(', ')}.` : 'There are no runs; they are forgotten when the server restarts.')
  );
}

function listModels() {
  const bin = findAgy();
  const options = { cwd: scratchFolder(), env: childEnv(bin), timeout: 40000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024 };
  return new Promise((resolve, reject) => {
    const child = execFile(bin, ['models'], options, (err, stdout, stderr) => {
      if (!err) return resolve(stdout.trim());
      const why = err.killed ? '`agy models` did not answer within 40 seconds.' : stderr.trim() || stdout.trim() || err.message;
      reject(new Error([why, hintFor(why)].filter(Boolean).join('\n')));
    });
    child.stdin.end();
  });
}

const handlers = {
  async gemini(args, ctx) {
    if (typeof args.prompt !== 'string' || !args.prompt.trim()) throw new Error('`prompt` is required.');
    const bytes = Buffer.byteLength(args.prompt);
    if (bytes > MAX_PROMPT_BYTES) {
      throw new Error(
        `\`prompt\` is ${Math.round(bytes / 1000)} KB. The limit is ${MAX_PROMPT_BYTES / 1000} KB, because Antigravity cuts prompts off at 64K tokens. ` +
          'Shorten it, or pass the folder that holds the files as `cwd`.'
      );
    }
    const sessionId = optionalString(args.session_id, 'session_id', /^[A-Za-z0-9][A-Za-z0-9-]{7,}$/);
    const earlier = (sessionId && sessions.get(sessionId)) || {};
    const busy = sessionId && [...jobs.values()].find((job) => job.sessionId === sessionId && isAlive(job));
    if (busy) {
      throw new Error(
        busy.status === 'running'
          ? `Run ${busy.id} of this conversation is still going. Wait for it with gemini_result, then ask again.`
          : 'Antigravity is still saving the last answer of this conversation. Ask again in a few seconds.'
      );
    }

    const sandbox = optionalString(args.sandbox, 'sandbox', /^(read-only|workspace-write)$/) || 'read-only';
    if (sandbox !== 'read-only' && !ALLOW_WRITE) {
      throw new Error('Write access is turned off for this server. Turn on "Allow Gemini to edit files" (GEMINI_BRIDGE_ALLOW_WRITE) to use it.');
    }
    const cwd = resolveCwd(args.cwd) || earlier.cwd || '';
    if (sandbox !== 'read-only' && !cwd) throw new Error('`cwd` is required with workspace-write: name the folder Gemini may edit.');

    const actions = optionalBoolean(args.allow_actions, 'allow_actions') || false;
    if (actions && !ALLOW_ACTIONS) {
      throw new Error(
        'This is turned off for this server. Turn on "Let Gemini use your browser and MCP servers" (GEMINI_BRIDGE_ALLOW_ACTIONS) to use allow_actions.'
      );
    }
    const allTools = actions || (optionalBoolean(args.all_tools, 'all_tools') ?? earlier.allTools ?? (!sessionId && LOAD_ALL_TOOLS));
    const pictures = resolvePictures(args.images);
    const schema = optionalSchema(args.output_schema);

    const model = optionalString(args.model, 'model', /^[A-Za-z0-9][\w.:/-]*$/);
    const effort = optionalString(args.effort, 'effort', /^(low|medium|high|xhigh|max)$/);
    const list = cwd ? listFiles(cwd, Math.min(MAX_LIST_BYTES, MAX_PROMPT_BYTES - bytes)) : '';
    const settings = {
      ...pickModel(model || earlier.model || DEFAULT_MODEL, effort, earlier.effort || DEFAULT_EFFORT),
      sandbox,
      cwd,
      allTools,
      actions,
      listHash: crypto.createHash('sha256').update(list).digest('hex'),
    };

    // A follow-up has the list already, unless the folder or the files in it changed.
    const known = earlier.cwd === cwd && earlier.listHash === settings.listHash;
    const job = startRun({ prompt: args.prompt, list: known ? '' : list, sessionId, settings, schema, pictures });
    // Until this call returns nobody holds the job_id, so a cancelled call stops the run.
    ctx.onCancel = () => {
      job.cancelRequested = true;
      kill(job);
    };
    await waitFor(job, waitSeconds(args.wait_seconds), ctx);
    return render(job);
  },

  async gemini_result(args, ctx) {
    const job = findJob(args);
    await waitFor(job, waitSeconds(args.wait_seconds), ctx);
    return render(job);
  },

  async gemini_cancel(args, ctx) {
    const job = findJob(args);
    if (job.status === 'running') {
      job.cancelRequested = true;
      kill(job);
      await waitFor(job, 8, ctx);
    }
    return job.status === 'running' ? { text: `Asked Gemini run ${job.id} to stop; it has not exited yet.` } : render(job);
  },

  async gemini_models() {
    const list = await listModels();
    return {
      text: [
        'Models this Antigravity account can use (slug, then name):',
        clip(list) || '(agy listed none.)',
        '',
        `Used when a call names none: model ${DEFAULT_MODEL || readAgySettings().model || 'the Antigravity default'}, ` +
          `effort ${DEFAULT_EFFORT || "the model's own"}.`,
        `File access: ${ALLOW_WRITE ? 'read-only by default; workspace-write can be requested' : 'read-only'}, in the folder a request names and any that your shared Antigravity rules allow.`,
        `Tools: ${LOAD_ALL_TOOLS ? "Antigravity's full set in every new conversation" : "a small set; a request can ask for Antigravity's full one with all_tools"}.`,
        `Browser and MCP servers: ${ALLOW_ACTIONS ? 'a request can ask for them with allow_actions' : 'off'}.`,
      ].join('\n'),
    };
  },
};

// ── JSON-RPC over stdio ──────────────────────────────────────────────────────

const inflight = new Map(); // request id → call context

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

// Progress keeps clients that reset their timer on it from giving up early.
function sendProgress(ctx, job) {
  if (ctx.progressToken === undefined || ctx.progressToken === null) return;
  ctx.ticks += 1;
  send({
    jsonrpc: '2.0',
    method: 'notifications/progress',
    params: { progressToken: ctx.progressToken, progress: ctx.ticks, message: `Gemini is working (${elapsed(job)})` },
  });
}

async function callTool(id, params) {
  const handler = Object.prototype.hasOwnProperty.call(handlers, params.name) ? handlers[params.name] : null;
  if (!handler) return fail(id, -32602, `Unknown tool: ${params.name}`);

  const ctx = { cancelled: false, wake: null, onCancel: null, ticks: 0, progressToken: params._meta && params._meta.progressToken };
  inflight.set(id, ctx);
  let result;
  try {
    const out = await handler(params.arguments || {}, ctx);
    result = { content: [{ type: 'text', text: out.text }, ...(out.pictures || [])], isError: Boolean(out.isError) };
  } catch (err) {
    result = { content: [{ type: 'text', text: `gemini-bridge: ${err.message}` }], isError: true };
  }
  inflight.delete(id);
  if (!ctx.cancelled) reply(id, result);
}

function handle(message) {
  if (!message || typeof message !== 'object' || typeof message.method !== 'string') return;
  const { id, method } = message;
  const params = message.params || {};

  if (id === undefined || id === null) {
    if (method === 'notifications/cancelled') {
      const ctx = inflight.get(params.requestId);
      if (ctx) {
        ctx.cancelled = true;
        if (ctx.onCancel) ctx.onCancel();
        if (ctx.wake) ctx.wake();
      }
    }
    return;
  }

  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[1],
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
        instructions:
          'Tools for asking Google Gemini models through the local Antigravity CLI. Start with `gemini`; ' +
          'when a result carries a job_id, call `gemini_result` until the answer arrives.',
      });
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: toolDefinitions() });
    case 'tools/call':
      return void callTool(id, params);
    case 'resources/list':
      return reply(id, { resources: [] });
    case 'resources/templates/list':
      return reply(id, { resourceTemplates: [] });
    case 'prompts/list':
      return reply(id, { prompts: [] });
    default:
      return fail(id, -32601, `Method not found: ${method}`);
  }
}

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  const alive = [...jobs.values()].filter(isAlive);
  if (!alive.length) process.exit(0);
  for (const job of alive) {
    job.cancelRequested = true;
    kill(job);
  }
  setTimeout(() => process.exit(0), 6000);
}

onLines(process.stdin, (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  }
  for (const one of Array.isArray(message) ? message : [message]) {
    try {
      handle(one);
    } catch (err) {
      if (one && one.id !== undefined && one.id !== null) fail(one.id, -32603, err.message);
    }
  }
});
process.stdin.on('end', shutdown);
process.stdin.on('close', shutdown);
process.stdout.on('error', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGHUP', shutdown);
