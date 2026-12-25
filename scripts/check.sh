#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "$0")/.." && pwd)"

# Without a system Node, use the runtime bundled with VS Code (or set NODE_BIN).
if ! command -v node >/dev/null 2>&1; then
    NODE_BIN="${NODE_BIN:-/snap/code/current/usr/share/code/code}"
    [[ -x "$NODE_BIN" ]] || { echo "Node 18 or later is required (or set NODE_BIN)." >&2; exit 1; }
    node() { ELECTRON_RUN_AS_NODE=1 "$NODE_BIN" "$@"; }
fi
node --check "$ROOT/extension.js"
node --check "$ROOT/prefs.js"
node --check "$ROOT/sampler.js"
glib-compile-schemas --strict --dry-run "$ROOT/schemas"
python3 -m json.tool "$ROOT/metadata.json" >/dev/null
node "$ROOT/test/sampler.test.js"
printf 'Syntax, schema, and metadata checks passed.\n'
