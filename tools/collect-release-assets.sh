#!/usr/bin/env bash
# Collect the gated executables for a release.
#
# Input:  assets/<artifact>/ holding exactly one file each, as the gate's
#         upload steps wrote them (artifact = platform and architecture).
# Output: out/<artifact>[.exe] - one file per platform, named after the
#         artifact; the Windows build keeps its extension.
#
# Called by .github/workflows/release.yml; runnable anywhere with bash, so
# the logic can be tried on a simulated layout:
#   tools/collect-release-assets.sh <assets-dir> <out-dir>
# Exits non-zero when an artifact does not hold exactly one file, or when
# the three platforms are not all there.
set -euo pipefail

# forward slashes everywhere, so the script also runs under Git Bash on
# Windows (a backslash is an escape character in a bash glob)
assets="${1:-assets}"
assets="${assets//\\//}"
out="${2:-out}"
out="${out//\\//}"
mkdir -p "$out"

for d in "$assets"/MermaidEditor-*/; do
  [ -d "$d" ] || continue
  name="$(basename "$d")"
  file="$(find "$d" -maxdepth 1 -type f)"
  if [ "$(printf '%s\n' "$file" | wc -l)" -ne 1 ]; then
    echo "::error::artifact $name must hold exactly one file"
    ls -la "$d"
    exit 1
  fi
  ext=""
  case "$name" in MermaidEditor-windows-*) ext=".exe" ;; esac
  mv "$file" "$out/$name$ext"
  rmdir "$d"
done

count="$(find "$out" -maxdepth 1 -type f -name 'MermaidEditor-*' | wc -l)"
if [ "$count" -ne 3 ]; then
  echo "::error::expected 3 executables, found $count"
  ls -la "$out"
  exit 1
fi
# one build per platform (the architecture is whatever the runner reported)
for pattern in 'MermaidEditor-windows-*.exe' 'MermaidEditor-linux-*' 'MermaidEditor-macos-*'; do
  if ! compgen -G "$out/$pattern" > /dev/null; then
    echo "::error::no executable matches $pattern"
    ls -la "$out"
    exit 1
  fi
done
ls -la "$out"
