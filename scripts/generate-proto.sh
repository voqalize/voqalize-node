#!/usr/bin/env bash
# Generates src/wire/gen/ from proto/voqalize/frames/frames.proto. The output is committed.
#
#   scripts/generate-proto.sh            writes src/wire/gen/
#   scripts/generate-proto.sh --check    exits 1 when the committed files differ
#
# Needs uv (https://docs.astral.sh/uv/) and `npm ci`. protoc comes from the pinned grpcio-tools,
# the TypeScript plugin from package-lock.json.
set -euo pipefail

GRPCIO_TOOLS=1.86.1
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
gen="$root/src/wire/gen"

generate() {
  mkdir -p "$1"
  uvx --python 3.12 --from "grpcio-tools==$GRPCIO_TOOLS" python -m grpc_tools.protoc \
    --proto_path="$root/proto" \
    --plugin="protoc-gen-es=$root/node_modules/.bin/protoc-gen-es" \
    --es_out="$1" \
    --es_opt=target=ts,import_extension=ts,erasable_syntax=true \
    voqalize/frames/frames.proto
}

case "${1:-}" in
  '')
    rm -rf "$gen"
    generate "$gen"
    ;;
  --check)
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    generate "$tmp/gen"
    if ! diff -r "$tmp/gen" "$gen"; then
      echo "src/wire/gen/ is not what the proto generates: run scripts/generate-proto.sh" >&2
      exit 1
    fi
    ;;
  *)
    echo "usage: $0 [--check]" >&2
    exit 2
    ;;
esac
