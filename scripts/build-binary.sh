#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODE="local"
OUT_DIR="$ROOT_DIR/dist-binary"

usage() {
  echo "Usage: scripts/build-binary.sh [output-dir]" >&2
  echo "       scripts/build-binary.sh --release <output-dir>" >&2
}

case "$#" in
  0) ;;
  1)
    if [[ "$1" == --* ]]; then
      usage
      exit 2
    fi
    OUT_DIR="$1"
    ;;
  2)
    if [[ "$1" != "--release" ]]; then
      usage
      exit 2
    fi
    MODE="release"
    OUT_DIR="$2"
    ;;
  *)
    usage
    exit 2
    ;;
esac

cd "$ROOT_DIR"
mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"

echo "Building workspace packages..."
pnpm --filter '@device-mcp/cli...' build

if ! WASM_SRC="$(node --input-type=module -e '
import { findPackageJSON, createRequire } from "node:module";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
const hostPackage = resolve("packages/host/package.json");
const piPackage = realpathSync(findPackageJSON("@earendil-works/pi-coding-agent", hostPackage));
process.stdout.write(createRequire(piPackage).resolve("@silvia-odwyer/photon-node/photon_rs_bg.wasm"));
')"; then
  echo "ERROR: unable to resolve photon_rs_bg.wasm from the installed dependency chain" >&2
  exit 1
fi
if [[ -z "$WASM_SRC" || ! -f "$WASM_SRC" ]]; then
  echo "ERROR: photon_rs_bg.wasm not found at $WASM_SRC" >&2
  exit 1
fi

if [[ "$MODE" == "local" ]]; then
  BIN_PATH="$OUT_DIR/device-mcp"
  if [[ "$(node -p 'process.platform')" == "win32" ]]; then
    BIN_PATH="$BIN_PATH.exe"
  fi
  echo "Compiling standalone binary with Bun..."
  bun build --compile packages/cli/dist/index.js --outfile "$BIN_PATH"
  cp -f "$WASM_SRC" "$OUT_DIR/photon_rs_bg.wasm"
  echo "Standalone binary ready:"
  ls -lh "$BIN_PATH" "$OUT_DIR/photon_rs_bg.wasm"
  exit 0
fi

TARGETS=(
  "windows-x64 bun-windows-x64 device-mcp.exe"
  "linux-x64 bun-linux-x64 device-mcp"
  "linux-arm64 bun-linux-arm64 device-mcp"
  "darwin-x64 bun-darwin-x64 device-mcp"
  "darwin-arm64 bun-darwin-arm64 device-mcp"
)

STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT

for entry in "${TARGETS[@]}"; do
  read -r name target binary <<<"$entry"
  dir="$STAGE_DIR/$name"
  mkdir -p "$dir"
  echo "Compiling $name..."
  bun build --compile --target="$target" packages/cli/dist/index.js --outfile "$dir/$binary"
  cp -f "$WASM_SRC" "$dir/photon_rs_bg.wasm"
  if [[ "$name" == windows-* ]]; then
    archive="$STAGE_DIR/device-mcp-$name.zip"
    zip -j -q "$archive" "$dir/$binary" "$dir/photon_rs_bg.wasm"
    mv -f "$archive" "$OUT_DIR/device-mcp-$name.zip"
  else
    tar -C "$dir" -czf "$OUT_DIR/device-mcp-$name.tar.gz" "$binary" photon_rs_bg.wasm
  fi
  rm -rf "$dir"
done

echo "Release archives ready:"
ls -lh "$OUT_DIR"/device-mcp-*
