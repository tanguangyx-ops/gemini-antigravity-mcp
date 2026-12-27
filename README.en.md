# Gemini Hub v1.3.0 for macOS

Connect Gemini.app to 37 MCP tools for inspecting a project, making file edits, checking Git diffs and running tests. The local connector starts on demand. The optional menu bar app can freeze writes and show requests awaiting your review.

[Mac download and checksums](https://github.com/tanguangyx-ops/gemini-antigravity-mcp/releases/latest) · [简体中文](README.md) · [Tool catalog](desktop/GeminiLocal/tools.json)

## First run

1. Install Node.js 18 or later from Homebrew or the official installer. The downloadable Apple silicon build targets macOS 13 or newer. It is ad hoc signed and has no Apple notarization.
2. Open Gemini Hub.app and copy the local MCP path from its menu. In Gemini.app, add or edit the local MCP entry named `antigravity-hub`. Paste the complete path as the command and leave arguments empty. Choose only the access required by your project.
3. Ask Gemini to summarize the current Git diff and identify affected tests. When running a background command, use its original command identifier to retrieve the output and check the exit status.

## Upgrading

Keep your existing entry and check that the command ends in `gemini-hub-1.3/agy-bridge.sh`. The desktop app installs the engine in a stable local directory. Opening the menu again preserves that path. Supported edits can have file checkpoints. Shell side effects and external changes cannot be restored through those checkpoints.

## Permissions

Desktop Turbo is opt-in. With Accessibility permission it can select Always allow for recognized tool cards from the registered local connector, including commands, writes and deletes. Gemini retains saved permissions until you revoke them in the app. Build 133 shows pending information sharing in the menu bar. A separate option, off by default, can approve a single local test write when Gemini shows a new text file directly under /tmp with a test marker in the name. The body can be elided. The helper checks the path again before acting. Other disclosures require review, including window titles and application directories. A write freeze affects future operations. It does not interrupt a running command.

## Optional gateway

Run `bash install.sh` from this repository to install or update the CLI gateway on macOS. This updates the local service and plugin directories. The dashboard is at http://127.0.0.1:28795/ui. Web clients need an HTTPS endpoint and a single-use pairing code valid for two minutes. Choose `/mcp/ro` for read-only use. The gateway bridge requires loopback connectivity. The desktop connector works independently.

Use `npm test`, `npm run test:desktop` and `npm run build:desktop` for development. The app requires a macOS SDK and Swift 5.9 or later to build.

[MIT](LICENSE) · [Upstream desktop attribution](desktop/LICENSE) · [Optional GPT service](https://api.tanguangku.com)
