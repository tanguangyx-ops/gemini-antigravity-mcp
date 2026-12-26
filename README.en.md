<div align="center">

<img src="./assets/hero-banner.png" width="100%" alt="Gemini Antigravity MCP Hub Hero Banner" />

<br />

# Gemini Antigravity MCP Hub

**Turn macOS `Gemini.app` & Web `gemini.google.com` into a full Antigravity IDE agent in one command — zero dependencies, 37 unsandboxed tools, `/ui` console, auto-checkpoint rollback, Local MCP Hub, and GPT-Unlimited Dual Brain.**

<p>
  <a href="./README.md">简体中文</a> ·
  <strong>English</strong>
</p>

<p>
  <img src="https://img.shields.io/badge/Version-v1.2.0-2d6a4f?style=flat-square" alt="v1.2.0" />
  <img src="https://img.shields.io/badge/Node.js-18%2B%20Zero%20Deps-3b5998?style=flat-square" alt="Zero Deps" />
  <img src="https://img.shields.io/badge/MCP-37%20Tools%20%2B%20Local%20Hub-2d6a4f?style=flat-square" alt="37 Tools" />
  <img src="https://img.shields.io/badge/QQ%20Group-877852073-2d6a4f?style=flat-square" alt="QQ 877852073" />
  <img src="https://img.shields.io/badge/License-MIT-1e293b?style=flat-square" alt="MIT" />
</p>

</div>

---

<div align="center">
  <img src="./assets/demo.gif" width="100%" alt="Gemini Antigravity MCP Hub Demo" />
</div>

---

## Architecture Overview

<div align="center">
  <img src="./assets/architecture-flow.png" width="100%" alt="Architecture Flow" />
</div>

- **Fixes `RegisterDevice code=13`**: 37 strictly normalized tools (~24KB total schema), zero popup confirmation spam, and `*_b64` / `host+path` cloud URL filter bypass.
- **Penetrates macOS `sandbox-exec`**: Host LaunchAgent + dual Loopback HTTP / Filesystem IPC transport lets `curl`, `git push`, `gh`, `ssh`, and `npm` run with full real macOS access even when `Gemini.app` blocks outbound network.
- **Loopback-Only Console (`/ui`) + 2-Min Pairing Codes**: Local visual cockpit (`127.0.0.1` only; returns `404` on any proxy request) with 0ms permission profile hot-switch (`full` / `standard` / `readonly`), 1-click write freeze (`423`), automatic pre-edit checkpoints + 1-click rollback (`checkpoints_manage`), and 2-minute one-time `XXXX-XXXX` OAuth 2.1 pairing codes for Web Gemini / Claude Web.
- **Unified Local MCP Hub (`mcp_hub`)**: Auto-discovers stdio MCP servers from Antigravity, Claude Code, Cursor, Codex, and OpenCode behind a single catalog tool (48KB cap) without blowing up tool schemas.
- **1-RTT Speedups**: `workspace_overview` (tree + git + active ports in 1 turn) and `batch_search` (8-way parallel ripgrep/glob).

---

## 30-Second Quick Start

```bash
curl -fsSL https://raw.githubusercontent.com/tanguangyx-ops/gemini-antigravity-mcp/main/install.sh | bash
```

- **Route A (macOS `Gemini.app` Local MCP)**: Open `Gemini.app` → **Customize → Connected Apps → Custom → Local MCP** → paste the auto-copied `agy-bridge.sh` path (`⌘V`) → check **Grant full file access** → **Connect**.
- **Route B (Web `gemini.google.com` / Claude Web)**: Run `~/.local/bin/gemini-agy-hub tunnel`, open `http://127.0.0.1:28795/ui` to generate a 2-minute `XXXX-XXXX` pairing code, and connect your `/mcp` (or read-only `/mcp/ro`) URL.

---

## Gemini × GPT-Unlimited Dual-Brain Workflow

<div align="center">
  <img src="./assets/dual-brain-banner.png" width="100%" alt="Gemini x GPT-Unlimited Dual Brain" />
</div>

Pair Gemini's 1M-token context orchestrator with **[GPT-Unlimited (api.tanguangku.com)](https://api.tanguangku.com)** high-reasoning GPT / Codex CLI compute (`high` / `xhigh` / `max`):

```bash
~/.local/bin/gemini-agy-hub set-gpt --key sk-YOUR_API_KEY
```

- **Community & Support QQ Group**: `877852073`
- **Portal**: [https://api.tanguangku.com](https://api.tanguangku.com)

## License

[MIT](./LICENSE) © tanguangyx-ops
