#!/usr/bin/env bash
# Builds a minimal MermaidEditor.app around the portable executable so the
# Finder can open .mmd and .mermaid with it: macOS opens documents through
# app bundles, and the portable one-file build is not one.
#
# Owner-run on purpose: the app itself never installs anything (AGENTS.md).
# The bundle is plain files; remove it (its path is printed at the end) to
# undo, then re-run Launch Services' lsregister once.
#
# Usage: tools/make-macos-app.sh [--dry-run] [path-to-MermaidEditor] [install-dir]
#   --dry-run   print the bundle that would be written, write nothing
#   path        the portable executable (MermaidEditor-macos-aarch64 from a
#               release, or the gate build); defaults to the gate build
#   install-dir where the bundle goes; defaults to ~/Applications
set -euo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
dry=0
if [ "${1:-}" = "--dry-run" ]; then
  dry=1
  shift
fi
exe=${1:-"$repo/src-tauri/target/release/MermaidEditor"}
dir=${2:-"$HOME/Applications"}
if [ ! -f "$exe" ]; then
  echo "MermaidEditor executable not found: $exe (pass the path of the copy you keep)" >&2
  exit 1
fi
exe=$(cd "$(dirname "$exe")" && pwd)/$(basename "$exe")

# The bundle version is the repo's when this runs from a checkout.
version="0.0.0"
if [ -f "$repo/package.json" ]; then
  v=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$repo/package.json" | head -1)
  [ -n "$v" ] && version=$v
fi

app="$dir/MermaidEditor.app"
plist_file() {
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>MermaidEditor</string>
  <key>CFBundleDisplayName</key><string>MermaidEditor</string>
  <key>CFBundleIdentifier</key><string>com.mermaideditor.app</string>
  <key>CFBundleExecutable</key><string>MermaidEditor</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>CFBundleDocumentTypes</key>
  <array>
    <dict>
      <key>CFBundleTypeName</key><string>Mermaid diagram</string>
      <key>CFBundleTypeRole</key><string>Editor</string>
      <key>LSHandlerRank</key><string>Owner</string>
      <key>LSItemContentTypes</key>
      <array><string>org.js.mermaid</string></array>
    </dict>
  </array>
  <key>UTExportedTypeDeclarations</key>
  <array>
    <dict>
      <key>UTTypeIdentifier</key><string>org.js.mermaid</string>
      <key>UTTypeDescription</key><string>Mermaid diagram</string>
      <key>UTTypeConformsTo</key>
      <array><string>public.utf8-plain-text</string></array>
      <key>UTTypeTagSpecification</key>
      <dict>
        <key>public.filename-extension</key>
        <array><string>mmd</string><string>mermaid</string></array>
      </dict>
    </dict>
  </array>
</dict>
</plist>
EOF
}

if [ "$dry" = 1 ]; then
  echo "would write $app/Contents/MacOS/MermaidEditor (copy of $exe)"
  echo "would write $app/Contents/Info.plist:"
  plist_file | sed 's/^/    /'
  echo "would register the bundle with Launch Services (lsregister -f)"
  exit 0
fi

mkdir -p "$app/Contents/MacOS"
cp "$exe" "$app/Contents/MacOS/MermaidEditor"
chmod +x "$app/Contents/MacOS/MermaidEditor"
plist_file > "$app/Contents/Info.plist"

# Hand the bundle to Launch Services so the Finder picks it up. The
# location has been stable for years; without it the desktop finds the
# bundle on the next login anyway.
lsregister="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ -x "$lsregister" ]; then
  "$lsregister" -f "$app"
else
  echo "note: lsregister not found - the bundle is in place; macOS registers it at the next login"
fi

echo "MermaidEditor.app is built and registered as the handler for .mmd and .mermaid:"
echo "  bundle   $app"
echo "  undo     rm -rf \"$app\" (then run lsregister once)"
