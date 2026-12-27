#!/bin/bash
set -eu
umask 077
root="$(cd -P -- "$(/usr/bin/dirname "$0")" && /bin/pwd)"
for node in /opt/homebrew/bin/node /usr/local/bin/node; do
  if [ -x "$node" ]; then
    exec "$node" "$root/gemini-stdio-v130/start.mjs"
  fi
done
echo 'Gemini Hub requires local Node.js.' >&2
exit 1
