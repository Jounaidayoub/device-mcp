#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="${1:-$ROOT_DIR/dist-binary}"
BIN_PATH="$OUT_DIR/device-mcp"

cd "$ROOT_DIR"
mkdir -p "$OUT_DIR"

echo "Building workspace packages..."
pnpm --filter @device-mcp/core build
pnpm --filter @device-mcp/host build
pnpm --filter @device-mcp/cli build

echo "Compiling standalone binary with Bun..."
bun build --compile packages/cli/dist/index.js --outfile "$BIN_PATH"

echo "Copying runtime WASM assets..."
WASM_SRC="$(find node_modules -path '*@silvia-odwyer/photon-node/photon_rs_bg.wasm' -print -quit || true)"
if [[ -z "$WASM_SRC" || ! -f "$WASM_SRC" ]]; then
  echo "ERROR: photon_rs_bg.wasm not found in node_modules" >&2
  exit 1
fi
cp -f "$WASM_SRC" "$OUT_DIR/photon_rs_bg.wasm"

echo "Standalone binary ready:"
ls -lh "$BIN_PATH" "$OUT_DIR/photon_rs_bg.wasm"
