#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
blood build wasm --target wasm32-unknown-unknown --emit cdylib -o loader/graph.wasm
