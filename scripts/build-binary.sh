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

compile_binary() {
  bun -e '
    const [outfile, target] = Bun.argv.slice(1);
    let embeddedPhoton = false;
    await Bun.build({
      entrypoints: ["packages/cli/dist/index.js"],
      compile: { outfile, ...(target ? { target } : {}) },
      plugins: [{
        name: "embed-photon-wasm",
        setup(build) {
          build.onLoad({ filter: /[\\/]@silvia-odwyer[\\/]photon-node[\\/]photon_rs\.js$/ }, async ({ path }) => {
            const source = await Bun.file(path).text();
            const loader = /const path = require\(\x27path\x27\)\.join\(__dirname, \x27photon_rs_bg\.wasm\x27\);\r?\nconst bytes = require\(\x27fs\x27\)\.readFileSync\(path\);/;
            const match = loader.exec(source);
            if (!match) throw new Error(`Photon WASM loader changed in ${path}`);
            const replacement = `import photonWasmPath from "./photon_rs_bg.wasm" with { type: "file" };
const bytes = require("node:fs").readFileSync(photonWasmPath);`;
            embeddedPhoton = true;
            return {
              contents: source.slice(0, match.index) + replacement + source.slice(match.index + match[0].length),
              loader: "js",
            };
          });
        },
      }],
    });
    if (!embeddedPhoton) throw new Error("Photon WASM was not embedded in the executable");
  ' "$@"
}

STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT

if [[ "$MODE" == "local" ]]; then
  binary="device-mcp"
  if [[ "$(node -p 'process.platform')" == "win32" ]]; then
    binary="$binary.exe"
  fi
  echo "Compiling standalone binary with Bun..."
  compile_binary "$STAGE_DIR/$binary"
  mv -f "$STAGE_DIR/$binary" "$OUT_DIR/$binary"
  echo "Standalone binary ready:"
  ls -lh "$OUT_DIR/$binary"
  exit 0
fi

TARGETS=(
  "windows-x64 bun-windows-x64 device-mcp.exe"
  "linux-x64 bun-linux-x64 device-mcp"
  "linux-arm64 bun-linux-arm64 device-mcp"
  "darwin-x64 bun-darwin-x64 device-mcp"
  "darwin-arm64 bun-darwin-arm64 device-mcp"
)

for entry in "${TARGETS[@]}"; do
  read -r name target binary <<<"$entry"
  dir="$STAGE_DIR/$name"
  mkdir -p "$dir"
  echo "Compiling $name..."
  compile_binary "$dir/$binary" "$target"
  if [[ "$name" == windows-* ]]; then
    archive="$STAGE_DIR/device-mcp-$name.zip"
    zip -j -q "$archive" "$dir/$binary"
    mv -f "$dir/$binary" "$STAGE_DIR/device-mcp-$name.exe"
  else
    tar -C "$dir" -czf "$STAGE_DIR/device-mcp-$name.tar.gz" "$binary"
  fi
done

mv -f "$STAGE_DIR"/device-mcp-* "$OUT_DIR/"
echo "Release binaries ready:"
ls -lh "$OUT_DIR"/device-mcp-*
