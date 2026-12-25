#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "$0")/.." && pwd)"
DEST="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/syspulse@n-jangra.github.io"
mkdir -p "$DEST"
rm -f "$DEST"/*.js
cp "$ROOT/metadata.json" "$ROOT/extension.js" "$ROOT/prefs.js" "$ROOT/stylesheet.css" "$ROOT/sampler.js" "$ROOT/LICENSE" "$DEST/"
rm -rf "$DEST/schemas"
mkdir -p "$DEST/schemas"
cp "$ROOT/schemas/org.gnome.shell.extensions.syspulse.gschema.xml" "$DEST/schemas/"
glib-compile-schemas --strict "$DEST/schemas"
printf 'Installed SysPulse to %s\nEnable it with: gnome-extensions enable syspulse@n-jangra.github.io\n' "$DEST"
