#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${GEMINI_AGY_REPO_URL:-https://github.com/tanguangyx-ops/gemini-antigravity-mcp.git}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

if ! command -v node >/dev/null 2>&1; then
  echo "❌ 未检测到 Node.js（需 Node.js 18+）。"
  echo "   Mac 一键安装命令: brew install node  （或前往 https://nodejs.org 下载 pkg 安装包）"
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [[ "$NODE_MAJOR" -lt 18 ]]; then
  echo "❌ 当前 Node.js 版本过低 ($(node -v))，需要 Node.js 18+。"
  exit 1
fi

# 支持两种执行方式：
# 1) git clone 后在仓库目录执行 `bash install.sh`
# 2) 远程一行安装 `curl -fsSL https://raw.githubusercontent.com/.../install.sh | bash`
SCRIPT_DIR=""
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi

if [[ -n "$SCRIPT_DIR" && -f "$SCRIPT_DIR/bin/cli.mjs" ]]; then
  exec node "$SCRIPT_DIR/bin/cli.mjs" install "$@"
fi

TMP_CLONE="$(mktemp -d "${TMPDIR:-/tmp}/gemini-agy-mcp.XXXXXX")"
trap 'rm -rf "$TMP_CLONE"' EXIT
echo "⬇️  正在拉取 Gemini Antigravity MCP Hub 最新版本..."
if command -v git >/dev/null 2>&1 && { [[ "$(uname -s)" != "Darwin" ]] || xcode-select -p >/dev/null 2>&1; }; then
  git clone --depth 1 "$REPO_URL" "$TMP_CLONE/repo"
else
  TARBALL_URL="${GEMINI_AGY_TARBALL_URL:-https://codeload.github.com/tanguangyx-ops/gemini-antigravity-mcp/tar.gz/refs/heads/main}"
  mkdir -p "$TMP_CLONE/repo"
  curl -fsSL "$TARBALL_URL" | tar -xz -C "$TMP_CLONE/repo" --strip-components=1
fi
node "$TMP_CLONE/repo/bin/cli.mjs" install "$@"
