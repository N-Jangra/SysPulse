#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "$0")/.." && pwd)"
mkdir -p "$ROOT/dist"
cd "$ROOT"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
cp metadata.json extension.js prefs.js stylesheet.css sampler.js LICENSE "$STAGE/"
mkdir -p "$STAGE/schemas"
cp schemas/org.gnome.shell.extensions.syspulse.gschema.xml "$STAGE/schemas/"
gnome-extensions pack --force --extra-source="$STAGE/LICENSE" --extra-source="$STAGE/sampler.js" --out-dir="$ROOT/dist" "$STAGE"
printf 'Created %s\n' "$ROOT/dist/syspulse@n-jangra.github.io.shell-extension.zip"
