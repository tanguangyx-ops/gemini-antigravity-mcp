#!/usr/bin/env bash
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

if [[ -x "$HOME/.local/bin/gemini-agy-hub" ]]; then
  exec "$HOME/.local/bin/gemini-agy-hub" uninstall "$@"
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node "$SCRIPT_DIR/bin/cli.mjs" uninstall "$@"
