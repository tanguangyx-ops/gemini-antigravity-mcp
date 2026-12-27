#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")" && pwd)"
out="$root/.build/Gemini Hub.app"
if [[ $# -gt 0 ]]; then out="$1"; fi
case "$out" in
  /*/"Gemini Hub.app") ;;
  *) echo 'Expected an absolute path ending in Gemini Hub.app' >&2; exit 2 ;;
esac
if [[ -L "$out" || -e "$out" ]]; then
  if [[ -L "$out" || "$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$out/Contents/Info.plist" 2>/dev/null || true)" != "com.tanguangyx.geminihub.desktop" ]]; then
    echo "目标位置已有其他文件，保留原文件。" >&2
    exit 1
  fi
fi
/usr/bin/plutil -lint "$root/Info.plist"
mkdir -p "$(dirname "$out")"
stage="$(mktemp -d "$(dirname "$out")/.hub-build-XXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
bundle="$stage/Gemini Hub.app"
contents="$bundle/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
swift build --package-path "$root" -c release --product GeminiHub --jobs 4
bin="$(swift build --package-path "$root" -c release --show-bin-path)"
install -m 755 "$bin/GeminiHub" "$contents/MacOS/GeminiHub"
# Remove local Swift build paths before signing the distributable.
/usr/bin/xcrun strip -S -x "$contents/MacOS/GeminiHub"
cp "$root/Info.plist" "$contents/"
cp "$root/gemini-launch.sh" "$contents/Resources/gemini-launch.sh"
mkdir -p "$contents/Resources/engine/src"
cp "$root"/../src/*.mjs "$contents/Resources/engine/src/"
cp "$root"/../promo.config.json "$contents/Resources/engine/"
local_src="$root/GeminiLocal"
cp "$local_src/start.mjs" "$contents/Resources/engine/start.mjs"
node "$local_src/manifest.mjs" > "$stage/Fingerprint.swift"
swiftc -O -target "$(uname -m)-apple-macosx13.0" "$local_src/Card.swift" "$local_src/Session.swift" "$stage/Fingerprint.swift" "$local_src/main.swift" -o "$contents/MacOS/GeminiCardSession"
/usr/bin/codesign --force --sign - --timestamp=none "$contents/MacOS/GeminiCardSession"
cp "$root/LICENSE" "$contents/Resources/AutoGemini-LICENSE.txt"
cp "$root/../LICENSE" "$contents/Resources/LICENSE.txt"
if [[ -f "$root/AppIcon.icns" ]]; then
  cp "$root/AppIcon.icns" "$contents/Resources/"
else
  /usr/bin/plutil -remove CFBundleIconFile "$contents/Info.plist"
fi
/usr/bin/codesign --force --sign - --timestamp=none "$bundle"
/usr/bin/codesign --verify --strict "$bundle"
if [[ -d "$out" ]]; then mv "$out" "$stage/old.app"; fi
if ! mv "$bundle" "$out"; then
  if [[ -e "$stage/old.app" ]]; then
    if ! mv "$stage/old.app" "$out"; then trap - EXIT; echo "原版保留在 $stage/old.app" >&2; fi
  fi
  exit 1
fi
printf '%s\n' "$out"
