#!/usr/bin/env bash
# Registers MermaidEditor as the handler for .mmd and .mermaid files - for
# the current user only (~/.local), no root needed.
#
# Owner-run on purpose: the app itself never writes the desktop database
# (AGENTS.md). After registering, opening a diagram starts MermaidEditor -
# in the editor that is already running (its window is raised), or in a new
# one. Undo with tools/unregister-file-association.sh.
#
# Usage: tools/register-file-association.sh [--dry-run] [path-to-MermaidEditor]
#   --dry-run   print the files that would be written, write nothing
#   path        the editor executable to register; defaults to the gate
#               build (src-tauri/target/release/MermaidEditor). Pass the
#               path of the copy you keep to register that one.
set -euo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
dry=0
if [ "${1:-}" = "--dry-run" ]; then
  dry=1
  shift
fi
exe=${1:-"$repo/src-tauri/target/release/MermaidEditor"}
if [ ! -f "$exe" ]; then
  echo "MermaidEditor not found: $exe (pass the path of the copy you keep)" >&2
  exit 1
fi
exe=$(cd "$(dirname "$exe")" && pwd)/$(basename "$exe")

# The IANA media type for mermaid documents (registered 2023-09-18): file
# extensions .mmd and .mermaid.
mime=application/vnd.mermaid
apps="$HOME/.local/share/applications"
mimepkg="$HOME/.local/share/mime/packages"

desktop_file() {
  cat <<EOF
[Desktop Entry]
Type=Application
Name=MermaidEditor
Comment=Mermaid diagram editor
Exec="$exe" %f
Terminal=false
Categories=Development;Utility;
MimeType=$mime;
EOF
}

mime_file() {
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="$mime">
    <comment>Mermaid diagram</comment>
    <glob pattern="*.mmd"/>
    <glob pattern="*.mermaid"/>
  </mime-type>
</mime-info>
EOF
}

if [ "$dry" = 1 ]; then
  echo "would write $apps/mermaideditor.desktop:"
  desktop_file | sed 's/^/    /'
  echo "would write $mimepkg/mermaideditor.xml:"
  mime_file | sed 's/^/    /'
  echo "would refresh the user mime/desktop databases and set the default handler"
  exit 0
fi

mkdir -p "$apps" "$mimepkg"
desktop_file > "$apps/mermaideditor.desktop"
mime_file > "$mimepkg/mermaideditor.xml"

# Refresh the per-user databases; the tools are optional on a minimal
# system (a desktop that reads ~/.local directly still finds the files).
if command -v update-mime-database >/dev/null 2>&1; then
  update-mime-database "$HOME/.local/share/mime"
else
  echo "note: update-mime-database not found - the type file is in place, the desktop will pick it up"
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$apps"
else
  echo "note: update-desktop-database not found - the entry is in place, the desktop will pick it up"
fi
if command -v xdg-mime >/dev/null 2>&1; then
  xdg-mime default mermaideditor.desktop "$mime"
else
  echo "note: xdg-mime not found - set the default handler for $mime in your desktop's settings"
fi

echo "MermaidEditor is the handler for .mmd and .mermaid:"
echo "  command  \"$exe\" %f"
echo "  scope    the current user (~/.local); undo with tools/unregister-file-association.sh"
