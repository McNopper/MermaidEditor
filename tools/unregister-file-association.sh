#!/usr/bin/env bash
# Undoes tools/register-file-association.sh: removes the MermaidEditor
# desktop entry and the .mmd/.mermaid type file it wrote into ~/.local and
# refreshes the user databases.
#
# Usage: tools/unregister-file-association.sh
set -euo pipefail

apps="$HOME/.local/share/applications"
mimepkg="$HOME/.local/share/mime/packages"
mime=application/vnd.mermaid

removed=0
for f in "$apps/mermaideditor.desktop" "$mimepkg/mermaideditor.xml"; do
  if [ -e "$f" ]; then
    rm -f "$f"
    echo "removed $f"
    removed=1
  fi
done
if [ "$removed" = 0 ]; then
  echo "nothing to remove - MermaidEditor is not registered for this user"
  exit 0
fi

if command -v update-mime-database >/dev/null 2>&1; then
  update-mime-database "$HOME/.local/share/mime" || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$apps" || true
fi
echo "MermaidEditor is no longer the handler for .mmd and .mermaid ($mime)"
