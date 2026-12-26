<div align="center">

<img src="./assets/logo.svg" width="76" height="76" alt="Gemini Antigravity MCP Hub" />

# Gemini Antigravity MCP Hub

**Turn macOS `Gemini.app` into a full Antigravity IDE agent in one command — with built-in GPT-Unlimited & Codex Dual-Brain orchestration.**

_Zero npm dependencies · Fixes `RegisterDevice code=13` · Penetrates `sandbox-exec` network blocks · Zero confirmation spam_

<p>
  <a href="./README.md">简体中文</a> ·
  <strong>English</strong>
</p>

</div>

---

## Why Standard MCP Servers Fail in `Gemini.app`

1. **`RegisterDevice code=13` Schema Rejection**: Google's backend rejects `$schema`, `additionalProperties`, `anyOf`, nested 2D arrays, and oversized (>50KB) schemas. This hub ships **28 strictly normalized Antigravity tools (~15KB total)**.
2. **`sandbox-exec` Network & Keychain Block**: `Gemini.app` sandboxes child stdio processes. Our **Host LaunchAgent + Dual Loopback HTTP / Filesystem IPC Bridge** automatically routes around `(deny network-outbound)` so `curl`, `git push`, `gh`, `ssh`, and `npm` run in your real unsandboxed macOS environment.
3. **Zero Confirmation Spam**: Standardized tool annotations let multi-step coding workflows run smoothly without repetitive popup prompts.

---

## 30-Second Quick Start (macOS)

### 1. Run One-Line Installer

```bash
curl -fsSL https://raw.githubusercontent.com/tanguangyx-ops/gemini-antigravity-mcp/main/install.sh | bash
```
*(Or run `npx gemini-antigravity-mcp install` / `git clone` + `bash install.sh`.)*

The installer starts the `com.gemini.antigravity-mcp` LaunchAgent, installs the native plugin into `~/.gemini/config/plugins/`, and **copies the bridge command path straight to your macOS clipboard**.

### 2. Connect in `Gemini.app`

Open `/Applications/Gemini.app` → **Customize → Connected Apps → Custom → Local MCP**:
- **Name**: `antigravity-hub`
- **Description**: `Full Antigravity host toolkit (unsandboxed shell, atomic edits/patches, code outline, GPT-Unlimited dual brain)`
- **Command**: Press `⌘V` (pastes `/Users/<you>/.local/share/gemini-agy-hub/agy-bridge.sh`)
- Check **Grant full file access** → **Connect**.

---

## Dual-Brain Upgrade: Gemini × GPT-Unlimited (`gpt_unlimited_ask` + `codex_dispatch`)

Pair Gemini's 1M-token context window with **[GPT-Unlimited (GPT 无限)](https://api.tanguangku.com)** high-reasoning GPT-6.3 / GPT-5.4 & Codex CLI compute:

```bash
~/.local/bin/gemini-agy-hub set-gpt --key sk-YOUR_API_KEY
```

## License

[MIT](./LICENSE)
