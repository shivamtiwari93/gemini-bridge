# Gemini Bridge

Ask Google's Gemini models from inside Claude, using the Antigravity CLI and Google sign-in on your computer.

**[Install](#install)** · [Use it](#use-it) · [What works](#what-works) · [Turn on more](#turn-on-more) · [Settings](#settings) · [Token use](#token-use) · [Troubleshooting](#troubleshooting)

Gemini Bridge is a small [MCP](https://modelcontextprotocol.io) server that runs on your computer. It gives Claude four tools for sending a question or task to a Gemini model and getting the answer back. It is one file with no dependencies: [server/index.js](server/index.js).

**Why the Antigravity CLI and not Gemini CLI?** Since June 18, 2026, Gemini CLI no longer accepts a personal Google sign-in, including Google AI Pro and Ultra. Google moved those accounts to the Antigravity CLI, a command called `agy`. Google's FAQ allows calling `agy` as a tool from another program.

## Install

It takes about five minutes. You need macOS or Linux, and a Google account. Windows is not supported.

### Step 1. Get the Antigravity CLI working

Open a terminal (on a Mac, the Terminal app) and run:

```bash
agy login --status
```

| What you see | What to do |
| --- | --- |
| It says you are signed in | Run `agy update`, then go to step 2. |
| It says you are not signed in | Run `agy login` and sign in in the browser. |
| `command not found` | Install it with the command below, open a **new** terminal window, and run `agy login`. |
| Anything else | Your version may be too old for this command. Run `agy update`, then try again. |

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
```

If the installer says `agy` is already installed, run `~/.local/bin/agy install` and open a new terminal window.

The bridge was tested with version 1.6.7, and older versions may not work. `agy --version` shows yours. [Google's guide](https://antigravity.google/docs/getting-started) has more detail.

Which models you get depends on your Google plan. Free and AI Plus accounts get Helium and Hydrogen. Neon and Carbon need AI Ultra or a paid AI Pro plan; a standard AI Pro trial does not include them.

### Step 2. Add the bridge to your app

Do **one** of these. With two of them, every tool shows up twice.

| You use | Follow |
| --- | --- |
| The Claude desktop app | [A. Claude desktop app](#a-claude-desktop-app) |
| Claude Code in a terminal | [B. Claude Code](#b-claude-code) |
| Another MCP client | [C. Another MCP client](#c-another-mcp-client) |

#### A. Claude desktop app

1. Download **[gemini-bridge.mcpb](https://github.com/shivamtiwari93/gemini-bridge/releases/latest/download/gemini-bridge.mcpb)**.
2. Open the file. Claude opens and shows the extension.
3. Choose **Install**. The six options are all optional, so you can leave them as they are.

If the file does not open in Claude, drag it into the Claude window. You do not need Node for the bridge: the app brings its own.

To find the extension again later, open Settings > Desktop app in Claude and choose **Manage** next to Extensions. In older versions it is Settings > Extensions. The rest of this page calls this the Extensions page.

#### B. Claude Code

You need Node 18 or later (`node --version`). The command below also needs Claude Code 2.1.292 or later (`claude --version`). For an older one, see the end of this section.

1. Run this in a terminal:

   ```bash
   claude plugin install gemini-bridge --marketplace shivamtiwari93/gemini-bridge
   ```

2. It tells you that six options are not set. That is fine: they are all optional.
3. Start a new Claude Code session.

On an older Claude Code, run `claude plugin marketplace add shivamtiwari93/gemini-bridge` and then `claude plugin install gemini-bridge@gemini-bridge`.

#### C. Another MCP client

You need Node 18 or later.

1. Clone the repository:

   ```bash
   git clone https://github.com/shivamtiwari93/gemini-bridge.git
   ```

2. Add this to your client's MCP config, with the full path to the clone:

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

   Some clients use another name for the outer key. In VS Code's `mcp.json` it is `servers`. If the client cannot find `node`, use the full path that `which node` prints.

3. Restart the client.

### Step 3. Check that it works

Start a new conversation and ask:

> Ask Gemini what the 30th prime number is.

Claude should use the `gemini` tool and answer 113. If Claude asks whether it may use the tool, allow it. Then ask:

> Which Gemini models can I use?

Claude should use the `gemini_models` tool and list your models. If both work, you are done. If not, see [Troubleshooting](#troubleshooting).

### Update or uninstall

| Installed as | Update | Uninstall |
| --- | --- | --- |
| Desktop extension | Download the [latest file](https://github.com/shivamtiwari93/gemini-bridge/releases/latest/download/gemini-bridge.mcpb) and open it again. | On the Extensions page in Claude, remove Gemini Bridge. |
| Claude Code plugin | Run `claude plugin marketplace update gemini-bridge`, then `claude plugin update gemini-bridge@gemini-bridge`, and start a new session. | Run `claude plugin uninstall gemini-bridge@gemini-bridge`. |
| Clone | Run `git pull` in the clone and restart your client. | Delete the entry from your client's MCP config. |

The bridge keeps one small folder, `~/.gemini-bridge`. You can delete it after uninstalling.

Antigravity saves each Gemini conversation on your computer, and those stay after you uninstall. This shows the ones that came from the bridge. It leaves out any that ran with all tools (also through `allow_actions`), any you pinned or starred, and any changed in the last 10 minutes:

```bash
agy conversations clean --agent gemini-bridge,gemini-bridge-write --dry-run
```

Run it again without `--dry-run` to delete them. Follow-ups to a deleted conversation no longer work.

## Use it

Ask Claude in plain words. Claude writes the prompt for Gemini and picks the tool.

- "Ask Gemini to review the files in ~/projects/shop for security problems."
- "Get a second opinion from Gemini on this plan, at high effort."
- "Ask Gemini what is wrong in the screenshot ~/Desktop/error.png."
- "Have Gemini create a header image: a paper plane over mountains, flat."
- "Ask Gemini a follow-up: would that still hold with two regions?"

A finished answer comes back to Claude with a line like this one, which shows what ran and what it used. Claude may leave it out of its reply. To see it, open the tool call in the conversation.

```text
[gemini-bridge: session_id 7f3c… | model gemini-helium | effort high | 48s | tokens 10,302 in, 8,113 from cache, 582 out (551 thinking)]
```

Gemini does not see your Claude conversation. It sees only the prompt Claude sends, plus any folder or image you point it at.

## What works

| You want Gemini to | Works | How |
| --- | --- | --- |
| Answer and search the web | yes | Just ask. |
| Read or review files in a folder | yes | Name the folder. Gemini gets a list of its files and opens the ones it picks. |
| Look at an image | yes | Give the path of a PNG, JPEG, GIF or WebP file. An image dropped into the desktop app's chat does not reach Gemini. |
| Create an image | yes | Just ask. The image comes back in the answer, and the file stays in Antigravity's folder for that conversation. |
| Answer in a fixed JSON format | yes | Ask for the format, or give a JSON Schema. |
| Use sub-agents, your own Antigravity rules and skills, or commands such as `/plan` | on request | Say "with all its tools". |
| Edit files and run commands | [turn it on](#edit-files-and-run-commands) | |
| Use a browser or your MCP servers | [turn it on](#use-a-browser-and-your-mcp-servers) | |
| Open a web address you give it | turn it on | Use a browser, or turn on both settings below. Web search needs neither. |
| Control Mac apps | no | The Antigravity CLI has no tool for this. An MCP server that does it can be added. |
| Run with no permission rules at all | no | Left out on purpose. |

## Turn on more

These are off until you choose them. [Settings](#settings) shows where the options are.

### Edit files and run commands

Turn on **Allow Gemini to edit files** (`allow_write`). Then ask for it, and name the folder:

> Have Gemini fix the failing test in ~/projects/shop. It may edit files there.

Runs stay read-only unless the request says otherwise. A conversation that began with this option off cannot edit files later, so start a new one.

### Use a browser and your MCP servers

Turn on **Let Gemini use your browser and MCP servers** (`allow_actions`). **Nobody checks each step of such a run**, so ask for it only with pages and tools you trust.

Then pick a browser. Both ways need Google Chrome and [Node](https://nodejs.org) 22.12 or later, also if you use the desktop app.

**A separate Chrome (safer).** This adds Google's Chrome DevTools server to your Antigravity setup:

```bash
agy mcp add chrome -- npx -y chrome-devtools-mcp@latest --headless --isolated
```

It starts an invisible Chrome with an empty profile, so Gemini is not signed in to your accounts. Antigravity now starts this server with every run. To remove it, run `agy mcp remove chrome`. Then ask:

> Ask Gemini to open https://example.com in the chrome server and tell me the page title. It may take actions.

For a site you are building, give its address, such as `http://localhost:3000`.

**Your own Chrome.** Gemini then works in the Chrome you use, with your sign-ins. You need Chrome 144 or later. These steps follow Google's guide. So far they are tested only to the point where Gemini asks for remote debugging.

1. Open Chrome and go to `chrome://inspect/#remote-debugging`.
2. Turn on **Allow remote debugging for this browser instance**.
3. Ask for it:

   > Ask Gemini to /browser open https://example.com and tell me the page title. It may take actions.

4. Chrome asks whether to allow remote debugging. Choose **Allow** within 60 seconds.
5. Turn remote debugging off again when you are done.

MCP servers you have already set up in Antigravity work too. With both this setting and `allow_write` on, a request can ask for both, and its commands can then open web addresses.

## Tools

| Tool | What it does |
| --- | --- |
| `gemini` | Sends a prompt to a Gemini model. Returns the answer, or a `job_id` if the run is still going. |
| `gemini_result` | Keeps waiting for a run that was not finished, and returns its answer. |
| `gemini_cancel` | Stops a run. |
| `gemini_models` | Lists the models your account can use, and the defaults. |

Options of `gemini`. Claude fills these in for you:

| Option | Meaning |
| --- | --- |
| `prompt` | The whole question or task, up to 150 KB. Antigravity cuts prompts off at about 64,000 tokens. Required. |
| `model` | A model name from `gemini_models`, such as `gemini-4-neon` or `gemini-4-neon-high`. |
| `effort` | `low`, `medium`, `high`, `xhigh` or `max`. Not every model has every level. |
| `session_id` | Continues an earlier Gemini conversation. |
| `cwd` | A folder on your computer whose files Gemini may read. It gets a list of their names, up to 400. Default: no files. |
| `images` | Full paths of up to 10 image files to look at. They need not be in `cwd`. |
| `output_schema` | A JSON Schema the answer has to fit. |
| `all_tools` | `true` starts the conversation with Antigravity's full set of tools. It cannot be added to a conversation later. |
| `wait_seconds` | How long to wait before returning a `job_id` instead. |
| `sandbox` | `read-only` or `workspace-write`. Offered only when `allow_write` is on. It does not carry over to follow-ups. |
| `allow_actions` | `true` lets this run use the browser and your MCP servers, and turns `all_tools` on. Together with `workspace-write`, its commands also get network access. Offered only when the setting of the same name is on. It does not carry over to follow-ups. |

## Settings

Everything works with no settings. These change the defaults.

| Setting | Option name | Environment variable | Default |
| --- | --- | --- | --- |
| Antigravity CLI path | `agy_path` | `AGY_BIN` | found on `PATH` and in the usual install folders |
| Default model | `default_model` | `GEMINI_BRIDGE_MODEL` | the one chosen in Antigravity |
| Default reasoning effort | `default_effort` | `GEMINI_BRIDGE_EFFORT` | the model's own |
| Allow Gemini to edit files and run commands, when a request asks for it | `allow_write` | `GEMINI_BRIDGE_ALLOW_WRITE` | off |
| Let Gemini use your browser and MCP servers, when a request asks for it | `allow_actions` | `GEMINI_BRIDGE_ALLOW_ACTIONS` | off |
| Use Antigravity's full set of tools in every conversation | `load_all_tools` | `GEMINI_BRIDGE_LOAD_ALL_TOOLS` | off |
| Longest time, in seconds, one tool call waits before it returns a `job_id` | none | `GEMINI_BRIDGE_MAX_WAIT` | `45` |
| Longest time, in seconds, one run may take before it is stopped | none | `GEMINI_BRIDGE_JOB_TIMEOUT` | `3600` |
| Private folder that `agy` is started in. Do not put it inside a repository or the system temp folder. | none | `GEMINI_BRIDGE_WORKDIR` | `~/.gemini-bridge` |

Where to set them:

- **Claude desktop app.** Open Gemini Bridge on the Extensions page. Only the six settings with an option name can be changed there. Then start a new conversation. If nothing changed, restart Claude.
- **Claude Code.** Type `/plugin configure gemini-bridge@gemini-bridge` in a session, then restart Claude Code. Or add them to the install command, for example `--config default_effort=high --config allow_write=true`. A setting with no option name is read from the environment of the shell that starts Claude Code.
- **Another MCP client.** Add an `env` block to the config entry, for example `"env": { "GEMINI_BRIDGE_EFFORT": "high" }`.

## Token use

Antigravity normally starts every conversation with its full instructions and tools. Most questions need only a few of them, so the bridge starts `agy` with a small agent of its own, which can read files, search the web and create images. Measured for a one-word prompt with `agy` 1.6.7 on a free account:

| New conversation | Input tokens |
| --- | --- |
| Gemini Bridge | 3,052 |
| Antigravity's own agent, as with `all_tools` | 11,549 |

**Does the small agent make the answers worse?** Not in our test. Six tasks with a known answer (arithmetic, tracing code, reading a small project, finding three planted bugs, a web search, and an exact output format) ran twice each through the plain CLI and through the bridge, at medium effort:

| | Right | Average time | Average input tokens, cached ones included |
| --- | --- | --- | --- |
| `agy -p` | 12 of 12 | 7.4 s | 21,093 |
| Gemini Bridge | 12 of 12 | 7.1 s | 5,489 |

That is a small test of fairly easy tasks. For a long task that could use sub-agents or your own skills, ask for all tools.

- **Naming a folder adds its file list.** That is a few tokens per file, for up to 400 files and 30 KB. Folders such as `.git`, `node_modules` and `build` are left out. A follow-up gets the list again only if it changed.
- **With `allow_write` on, a conversation costs more.** It has more tools, and it includes your own global rules and skills.
- **Runs count against your Antigravity quota.** The free plan's weekly quota is small: about 90 short test runs used half of it in one day. `agy usage` shows what is left. When it is used up, runs fail until it resets. Paid AI Pro and AI Ultra plans can use AI credits instead, if you turned on overages.

## What a run may do

| | Default | With `all_tools` | With `workspace-write` | With `allow_actions` |
| --- | --- | --- | --- | --- |
| Search the web, create images | yes | yes | yes | yes |
| Read files under `cwd` | yes | yes | yes | yes |
| Start sub-agents | no | yes | no | yes |
| Edit files under `cwd` | no | no | yes | no |
| Change files in the system temp folder and build caches | no | no | yes | no |
| Run commands | no | no | in Antigravity's sandbox, no network | no |
| Use the browser and your MCP servers | no | no | no | yes |

They add up: a request with both `workspace-write` and `allow_actions` may do everything in both columns, and its commands get network access. Sub-agents have the same limits as the run that starts them.

The bridge passes these limits to `agy` as permission rules for that run alone. Your saved Antigravity settings are not changed, and your own `deny` and `ask` rules still apply. So do the rules you saved under Shared in Antigravity, and a Shared `allow` rule can let a run read other folders or, with `workspace-write`, run the command it names outside the sandbox.

- **These are Antigravity's rules, not a wall around it.** The bridge relies on `agy` to enforce them. In our tests, a read-only run with all tools could not create a file by editing, by a command, by a workflow or by a sub-agent.
- **An MCP server follows its own rules.** With `allow_actions`, one that can change files or send messages can do so in a read-only run too.
- **A folder inside the system temp folder opens all of it.** Antigravity lets runs read the temp folder. The bridge closes it in read-only runs, unless `cwd` is inside it or contains it.
- **Your own MCP servers may still start.** `agy` starts the ones in your global Antigravity setup, even in runs that cannot use them.
- **Hooks and MCP servers inside `cwd` do not.** `agy` would run a project's own `.agents` hooks without asking if it were started there. The bridge starts it in its own private folder and only grants access to `cwd`. For the same reason a project's own `AGENTS.md`, `GEMINI.md` and skills are not applied. Ask Gemini to read them if they matter.
- **Your global rules, skills and hooks apply only with `all_tools` or with `allow_write` on.**
- **Gemini runs on your computer, under your account.** That is outside any sandbox or VM your Claude client uses.
- **Prompts go to Google.** The prompt, the path of the folder you name, the names of up to 400 files in it, and any file or image Gemini reads are sent under your Google account. On a personal account Google may use this content to improve its products, and its staff may review it, unless Enable Telemetry is off in `/config` in `agy`.
- **The bridge never touches your Google sign-in.** It reads one Antigravity file, `settings.json`, for your default model and permission rules, and the images a run created.

You are responsible for using it within Google's terms and your plan's limits. Google does not allow sharing one account between people, or using the CLI as a plain model API for another agent.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| "The Antigravity CLI (`agy`) was not found" | Install it as in [step 1](#step-1-get-the-antigravity-cli-working). If it is installed, run `which agy` and put that path in the setting **Antigravity CLI path**. |
| An error about signing in | Run `agy login` in a terminal, then ask again. |
| Claude does not have the Gemini tools | Start a new conversation. In the desktop app, check that Gemini Bridge is turned on on the Extensions page. In Claude Code, `/mcp` should list `plugin:gemini-bridge:gemini`. |
| The server does not start in Claude Code | It needs Node 18 or later. Check with `node --version`. |
| Every Gemini tool appears twice | Both the plugin and the desktop extension are installed. Remove one. |
| "RESOURCE_EXHAUSTED" or an error about quota | The plan's allowance is used up. `agy usage` shows when it resets. |
| "Refused by this bridge's rules" | The run tried something that is off. See [Turn on more](#turn-on-more). |
| "Gemini stopped without an answer" | It tried something the rules do not allow. Ask again and name the folder it needs, or paste the text into your request. If `toolPermission` is `strict` in your Antigravity settings, every tool is refused. |
| "This conversation was started without all_tools" | The tools of a conversation are set when it starts. Start a new one. |
| "Could not connect to Chrome" | Turn on remote debugging. See [Use a browser](#use-a-browser-and-your-mcp-servers). |
| Every run hangs at the start | `agy` waits for all your Antigravity MCP servers to start. `agy mcp list` shows their names. Remove the stuck one with `agy mcp remove <name>`, or add `"timeoutSeconds": 30` to its entry in `~/.gemini/config/mcp_config.json`. That also limits each of its tool calls, everywhere you use Antigravity. |
| "Antigravity is still saving the last answer" | Ask the follow-up again a few seconds later. |
| "Gemini is still working", with the latest activity minutes ago | `agy` can hang after a refused tool. Cancel the run and ask again with the folder or text it needs. |
| A `workspace-write` run on Linux stops as soon as Gemini runs a command | Antigravity's sandbox is not available, which is the default on Ubuntu 24.04 and later. [Google's sandbox page](https://antigravity.google/docs/sandbox) says how to turn it on. |
| "unknown model key" after about five minutes | A reported fault in `agy` 1.6.7 on longer runs. Ask for a smaller task or use a lower effort, and update `agy` once a version after 1.6.7 is out. |

## Limits

- Images are the only attachments, up to 20 MB each. For other files, name the folder they are in.
- Gemini cannot search the files in a folder. It sees their names and opens the ones it picks, so name the files that matter in a large project. With `workspace-write` it can search with commands.
- Links that lead out of the folder are left off that list, because Antigravity refuses to open them.
- Opening a web address directly takes `workspace-write` and `allow_actions` together, or a browser. Web search works in every run.
- No partial output. You get the final answer, and the latest activity while you wait.
- A small created image comes back as it is. On macOS, one over about 300 KB is first made smaller, to at most 1,024 pixels. One that is still too large, and on Linux any over about 600 KB, comes back as a path only. The original file is always kept.
- Jobs and the settings of a conversation are kept in memory. After the server restarts, give the model, effort and folder again on a follow-up.
- A path from inside a client's VM or sandbox does not exist on your computer, so it cannot be used as `cwd` or as an image.
- After a cancelled `workspace-write` run, a command that Gemini had started may keep running.

## Development

To change the code, run the tests or cut a release, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Status

Version 0.2.0. Tested on macOS with Antigravity CLI 1.6.7, Node 26 and a free Google account, through the real CLI: answers, follow-ups, web search, reading a folder, editing one with write access on, attached images, created images, JSON answers, sub-agents, and a separate Chrome through an MCP server with `allow_actions` on. In those runs Gemini was also asked to break its limits. It could not edit files or run commands in a read-only run, or read outside `cwd`. In a `workspace-write` run, its commands could not write to a folder next to `cwd` or reach the network. A hook planted in the project did not run.

Not tested yet: `/browser` in your own Chrome beyond the point where it asks for remote debugging, Linux with the real CLI, the Neon and Carbon models, and Cowork. The automated tests use a stand-in for `agy`, and run on macOS and Linux for every push to `main` and every pull request.

## License

[MIT](LICENSE).

## Disclaimer

This is an independent project. It is not affiliated with or endorsed by Google or Anthropic. Gemini and Antigravity are trademarks of Google. Claude is a trademark of Anthropic.
