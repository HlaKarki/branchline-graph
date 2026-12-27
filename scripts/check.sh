#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

status=0
grep -rnE 'Vec<|std\.sys|std\.mem|f32|f64' core draw || status=$?
if [ "$status" -eq 0 ]; then
  echo "core and draw must not use Vec, std.sys, std.mem or floats." >&2
  exit 1
elif [ "$status" -ne 1 ]; then
  exit "$status"
fi

blood check
blood lint
blood test
scripts/build-wasm.sh
scripts/build-cli.sh

cd loader
bun install --frozen-lockfile
bun run typecheck
bun run build
node_modules/.bin/tsc -p ../bench
bun test

cd ../bench
bun test
