# Gemini Bridge

Ask Google's Gemini models from inside Claude, using the Antigravity CLI and Google sign-in on your computer.

**[Install](#install)** · [Use it](#use-it) · [Settings](#settings) · [Token use](#token-use) · [What a run may do](#what-a-run-may-do) · [Troubleshooting](#troubleshooting)

Gemini Bridge is a small [MCP](https://modelcontextprotocol.io) server that runs on your computer. It gives Claude four tools for sending a question or task to a Gemini model and getting the answer back. It is one file with no dependencies: [server/index.js](server/index.js).

## Why the Antigravity CLI and not Gemini CLI

Since June 18, 2026, Gemini CLI no longer accepts a personal Google sign-in, including Google AI Pro and Ultra. Google moved those accounts to the Antigravity CLI, a command called `agy`. Google's FAQ allows calling `agy` as a tool from another program.

## Install

### 1. Install the Antigravity CLI and sign in

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
```

If you already have `agy`, run `agy update` instead. The bridge was tested with version 1.6.7, and older versions may not work.

Open a new terminal window, then sign in. This opens your browser:

```bash
agy login
```

Check that it worked:

```bash
agy login --status
```

[Google's guide](https://antigravity.google/docs/getting-started) has more detail. Free and AI Plus accounts get the Helium and Hydrogen models. Neon and Carbon need AI Ultra or a paid AI Pro plan; a standard AI Pro trial does not include them.

You also need macOS or Linux. Windows is not supported.

### 2. Add the bridge

| You use | How you install |
| --- | --- |
| Claude Code | [One command](#claude-code) |
| Claude desktop app | [Download one file and open it](#claude-desktop-app) |
| Another MCP client | [Add a short config entry](#other-mcp-clients) |

Pick one. The plugin also loads in the desktop app's Code sessions and the extension loads across the desktop app, so with both installed every tool appears twice there.

#### Claude Code

```bash
claude plugin install gemini-bridge --marketplace shivamtiwari93/gemini-bridge
```

Then start a new Claude Code session.

- **The installer says four options are not set.** That is expected. All four are optional, and [Settings](#settings) lists them.
- **You need `node` 18 or later on your PATH.** Check with `node --version`.
- **You need Claude Code 2.1.292 or later.** On an older version, run `claude plugin marketplace add shivamtiwari93/gemini-bridge` and then `claude plugin install gemini-bridge@gemini-bridge`.

#### Claude desktop app

1. Download **[gemini-bridge.mcpb](https://github.com/shivamtiwari93/gemini-bridge/releases/latest/download/gemini-bridge.mcpb)**.
2. Open the file. Claude shows the extension. Choose Install.
3. Leave the four options as they are, or fill in the ones you want.

If the file does not open in Claude, open Settings in Claude, go to Extensions, and install the file from there.

#### Other MCP clients

Clone the repository:

```bash
git clone https://github.com/shivamtiwari93/gemini-bridge.git
```

Then add a stdio server to your client's MCP config, with the full path to the clone:

```json
{
  "mcpServers": {
    "gemini-bridge": {
      "command": "node",
      "args": ["/full/path/to/gemini-bridge/server/index.js"]
    }
  }
}
```

### 3. Check that it works

Start a new conversation and ask:

> Which Gemini models can I use?

Claude should call the `gemini_models` tool and list your models. Then try a real question:

> Ask Gemini what the 30th prime number is.

### Update or uninstall

| Installed as | Update | Uninstall |
| --- | --- | --- |
| Claude Code plugin | Run `claude plugin marketplace update gemini-bridge`, then `claude plugin update gemini-bridge@gemini-bridge`, and start a new session. | Run `claude plugin uninstall gemini-bridge@gemini-bridge`. |
| Desktop extension | Download the [latest file](https://github.com/shivamtiwari93/gemini-bridge/releases/latest/download/gemini-bridge.mcpb) and open it again. | Open Settings in Claude, go to Extensions, and remove Gemini Bridge. |
| Clone | Run `git pull` in the clone and restart your client. | Delete the entry from your client's MCP config. |

The bridge keeps one small folder, `~/.gemini-bridge`. You can delete it after uninstalling.

Antigravity saves each Gemini conversation on your computer, and those stay after you uninstall. This shows the ones that came from the bridge:

```bash
agy conversations clean --agent gemini-bridge,gemini-bridge-write --dry-run
```

Run it again without `--dry-run` to delete them. Follow-ups to a deleted conversation no longer work.

## Use it

Ask Claude in plain words. Claude writes the prompt for Gemini and picks the tool.

- "Ask Gemini to review the files in ~/projects/shop for security problems."
- "Get a second opinion from Gemini on this plan, at high effort."
- "Ask Gemini a follow-up: would that still hold with two regions?"

Every answer ends with a line that shows what ran and what it used:

```text
[gemini-bridge: session_id 7f3c… | model gemini-4-neon | effort high | 48s | tokens 10,302 in, 8,113 from cache, 582 out (551 thinking)]
```

Gemini does not see your Claude conversation. It sees only the prompt Claude sends, plus any folder you point it at.

## Tools

| Tool | What it does |
| --- | --- |
| `gemini` | Sends a prompt to a Gemini model. Returns the answer, or a `job_id` if the run is still going. |
| `gemini_result` | Keeps waiting for a run that was not finished, and returns its answer. |
| `gemini_cancel` | Stops a run. |
| `gemini_models` | Lists the models your account can use, and the defaults. |

Options of `gemini`:

| Option | Meaning |
| --- | --- |
| `prompt` | The whole question or task, up to 150 KB. Antigravity cuts prompts off at about 64,000 tokens. Required. |
| `model` | A model name from `gemini_models`, such as `gemini-4-neon` or `gemini-4-neon-high`. |
| `effort` | `low`, `medium`, `high`, `xhigh` or `max`. Not every model has every level. |
| `session_id` | Continues an earlier Gemini conversation. |
| `cwd` | A folder on your computer whose files Gemini may read. It gets a list of their names, up to 400. Default: no files. |
| `wait_seconds` | How long to wait before returning a `job_id` instead. |
| `sandbox` | `read-only` or `workspace-write`. Offered only when write access is turned on. It does not carry over to follow-ups. |

## Settings

Everything works with no settings. These change the defaults. In Claude Code, set an option with `--config` on the install command, for example `--config default_effort=high`, or later with `/plugin configure gemini-bridge@gemini-bridge`. In the desktop app, open Settings, go to Extensions, and open Gemini Bridge. In another MCP client, add an `env` block to the config entry, for example `"env": { "GEMINI_BRIDGE_EFFORT": "high" }`. In Claude Code, a setting with no option name is read from the environment of the shell that starts it.

| Setting | Option name | Environment variable | Default |
| --- | --- | --- | --- |
| Full path to the `agy` command | `agy_path` | `AGY_BIN` | found on `PATH` and in the usual install folders |
| Model for requests that name none | `default_model` | `GEMINI_BRIDGE_MODEL` | the one chosen in Antigravity |
| Effort for requests that name none | `default_effort` | `GEMINI_BRIDGE_EFFORT` | the model's own |
| Let a request ask for `workspace-write`, so Gemini can edit files under `cwd` | `allow_write` | `GEMINI_BRIDGE_ALLOW_WRITE` | off |
| Longest time, in seconds, one tool call waits before it returns a `job_id` | none | `GEMINI_BRIDGE_MAX_WAIT` | `45` |
| Longest time, in seconds, one run may take before it is stopped | none | `GEMINI_BRIDGE_JOB_TIMEOUT` | `3600` |
| Private folder that `agy` is started in. Do not put it inside a repository. | none | `GEMINI_BRIDGE_WORKDIR` | `~/.gemini-bridge` |

## Token use

Antigravity normally starts every conversation with its own instructions and about 60 tools. A run through this bridge can use only a few of them, so the bridge starts `agy` with a small agent of its own. Measured for a one-word prompt with `agy` 1.6.7 on a free account:

| New conversation | Input tokens |
| --- | --- |
| Antigravity's own agent | 11,558 |
| Gemini Bridge | 2,810 |

- **No MCP tools are loaded.** The bridge's agent does not take over the MCP servers from your Antigravity setup.
- **Naming a folder adds its file list.** That is a few tokens per file, for up to 400 files and 30 KB. Folders such as `.git`, `node_modules` and `build` are left out. A follow-up gets the list again only if it changed.
- **With write access on, a conversation costs more.** It has more tools, and it includes your own global rules and skills.
- **Runs count against your Antigravity quota.** After that they use your AI credits, if you turned on overages.

## What a run may do

| | Read-only (default) | `workspace-write` |
| --- | --- | --- |
| Search the web | yes | yes |
| Read files under `cwd` | yes | yes |
| Edit files under `cwd` | no | yes |
| Change files in the system temp folder and build caches | no | yes |
| Run commands | no | in Antigravity's sandbox |
| Use your MCP servers | no | no |
| Open a web address | no | no |

The bridge passes these limits to `agy` as permission rules for that run alone. Your saved Antigravity settings are not changed, and your own `deny` and `ask` rules still apply. So do the rules you saved under Shared in Antigravity, and a Shared `allow` rule can let a run read other folders or, with `workspace-write`, run the command it names outside the sandbox.

- **These are Antigravity's rules, not a wall around it.** The bridge relies on `agy` to enforce them.
- **A folder inside the system temp folder opens all of it.** Antigravity lets runs read the temp folder. The bridge closes it in read-only runs, unless `cwd` is inside it or contains it.
- **Your own MCP servers may still start.** `agy` starts the ones in your global Antigravity setup, even though these runs cannot use them.
- **Hooks and MCP servers inside `cwd` do not.** `agy` would run a project's own `.agents` hooks without asking if it were started there. The bridge starts it in an empty private folder and only grants access to `cwd`. For the same reason a project's own `AGENTS.md`, `GEMINI.md` and skills are not applied. Ask Gemini to read them if they matter.
- **Your global rules, skills and hooks apply only with write access on.**
- **Gemini runs on your computer, under your account.** That is outside any sandbox or VM your Claude client uses.
- **Prompts go to Google.** The prompt, the path of the folder you name, the names of up to 400 files in it, and any file Gemini reads are sent under your Google account. On a personal account Google may use this content to improve its products, and its staff may review it, unless Enable Telemetry is off in `/config` in `agy`.
- **The bridge never touches your Google sign-in.** It reads one Antigravity file, `settings.json`, for your default model and permission rules.

You are responsible for using it within Google's terms and your plan's limits. Google does not allow sharing one account between people, or using the CLI as a plain model API for another agent.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| "The Antigravity CLI (`agy`) was not found" | Install it. If it is installed, run `which agy` and put that path in the `agy_path` option. |
| An error about signing in | Run `agy login` in a terminal, then ask again. |
| "Gemini stopped without an answer" | It tried something the rules above do not allow. Pass the folder it needs as `cwd`, or put the text in the prompt. If `toolPermission` is `strict` in your Antigravity settings, every tool is refused. |
| Every run hangs at the start | `agy` waits for all your Antigravity MCP servers to start. Remove the stuck one with `agy mcp remove`, or give it a `timeoutSeconds` of, say, 30. That also limits each of its tool calls, everywhere you use Antigravity. |
| "Antigravity is still saving the last answer" | Ask the follow-up again a few seconds later. |
| "Gemini is still working", with the latest activity minutes ago | `agy` can hang after a refused tool. Cancel the run and ask again with the folder or text it needs. |
| A `workspace-write` run on Linux stops as soon as Gemini runs a command | Antigravity's sandbox is not available, which is the default on Ubuntu 24.04 and later. [Google's sandbox page](https://antigravity.google/docs/sandbox) says how to turn it on. |
| "unknown model key" after about five minutes | A reported fault in `agy` 1.6.7 on longer runs. Ask for a smaller task or use a lower effort, and update `agy` once a version after 1.6.7 is out. |

## Limits

- Text only. A prompt cannot carry images or attachments.
- Gemini cannot search the files in a folder. It sees their names and opens the ones it picks, so name the files that matter in a large project.
- Links that lead out of the folder are left off that list, because Antigravity refuses to open them.
- A conversation that began with write access off cannot edit files later. Start a new one after turning it on.
- No partial output. You get the final answer, and the latest activity while you wait.
- Jobs and the settings of a conversation are kept in memory. After the server restarts, give the model, effort and folder again on a follow-up.
- A path from inside a client's VM or sandbox does not exist on your computer, so it cannot be used as `cwd`.
- After a cancelled `workspace-write` run, a command that Gemini had started may keep running.

## Development

To change the code, run the tests or cut a release, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Status

Version 0.1.0. Tested on macOS with Antigravity CLI 1.6.7, Node 26 and a free Google account: answers, follow-ups, web search, reading a folder, and editing one with write access on. In those runs Gemini was also asked to break its limits. It could not edit files or run commands in a read-only run, or read outside `cwd`. In a `workspace-write` run, its commands could not write to a folder next to `cwd` or reach the network. A hook planted in the project did not run.

Not tested yet: Linux with the real CLI, the Neon and Carbon models, and Cowork. The automated tests use a stand-in for `agy`.

## License

[MIT](LICENSE).

## Disclaimer

This is an independent project. It is not affiliated with or endorsed by Google or Anthropic. Gemini and Antigravity are trademarks of Google. Claude is a trademark of Anthropic.
