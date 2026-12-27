#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
# Level 2 runs as fast as level 3, the default, and the file is smaller. Levels s and z are smaller still but slower.
blood build wasm --target wasm32-unknown-unknown --emit cdylib --opt 2 -o loader/graph.wasm
