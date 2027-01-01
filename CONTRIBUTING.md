# Working on Gemini Bridge

This page is for people changing the code. To install and use Gemini Bridge, follow the [README](README.md#install). You do not need anything on this page for that.

## Layout

| Path | What it is |
| --- | --- |
| `server/index.js` | The whole server. No dependencies. |
| `.claude-plugin/plugin.json` | The Claude Code plugin: how to start the server, and its six options. |
| `.claude-plugin/marketplace.json` | Lists the plugin, so `claude plugin install` can find it in this repository. |
| `manifest.json` | The Claude desktop extension: the same server and the same six options. |
| `test/` | Checks that run against a stand-in Antigravity CLI. |
| `.github/workflows/` | Runs the tests on every push to `main` and on pull requests, and builds a release from a version tag. |

## Run the tests

```bash
npm test
```

The tests take about a minute and need no Google account. They start the server, talk to it as an MCP client would, and use `test/fake/agy` in place of the real Antigravity CLI.

## Try your changes in Claude Code

Check the plugin files:

```bash
claude plugin validate . --strict
```

Start a session that loads the plugin straight from this folder, without installing it:

```bash
claude --plugin-dir .
```

## Build the desktop bundle

Releases build the bundle for you, so this is only for trying a change in the Claude desktop app.

```bash
npm run build
```

It writes `gemini-bridge.mcpb` in this folder. Run it from inside the repository. The answers the bundle needs are already in `manifest.json`.

If you run the packaging tool by hand in a folder with no `manifest.json`, it starts a questionnaire to create one. Press Ctrl+C: you are in the wrong folder.

## Release a version

1. Set the same version in `package.json`, `manifest.json` and `.claude-plugin/plugin.json`. The tests fail if they differ. The server reads its version from `package.json`.
2. Commit and push to `main`, and wait for the tests to pass.
3. Tag the commit and push the tag, with your version number in place of `X.Y.Z`:

```bash
git tag vX.Y.Z
```

```bash
git push origin vX.Y.Z
```

The Release workflow then runs the tests, builds `gemini-bridge.mcpb` and publishes a GitHub release with the bundle attached. It stops if the tag does not match the version in `package.json`.

Claude Code users get the new version when they update the plugin. The version in `plugin.json` is what tells Claude Code there is an update, so a change without a version bump does not reach them.
