#!/usr/bin/env bash
# Release notes for a version, as markdown on stdout: the CHANGELOG section
# of that version, with a line about the portable builds before it and the
# SHA-256 of every executable after it.
#
#   tools/release-notes.sh <x.y.z> <dir-with-executables>
#
# Reads CHANGELOG.md from the working directory (the release workflow
# checks out the tag first, so the notes come from the commit that was
# gated). Exits non-zero when the version has no section - a release is
# documented before it is tagged.
set -euo pipefail

version="${1:?version, e.g. 0.1.7}"
dir="${2:-out}"
dir="${dir//\\//}"

body="$(awk -v v="$version" '
  BEGIN { gsub(/\./, "\\.", v) }
  $0 ~ "^## \\[" v "\\]" { emit = 1; next }
  emit && /^## \[/ { exit }
  emit { print }
' CHANGELOG.md)"

if [ -z "${body//[[:space:]]/}" ]; then
  echo "::error::CHANGELOG.md has no section for $version - document the release before tagging" >&2
  exit 1
fi
if ! compgen -G "$dir/MermaidEditor-*" > /dev/null; then
  echo "::error::no executables in $dir" >&2
  exit 1
fi

echo "Portable one-file builds - no installer. Download the file for your platform and run it."
echo
echo "$body"
echo
echo "### SHA-256"
echo
echo '```'
(cd "$dir" && sha256sum MermaidEditor-*)
echo '```'
