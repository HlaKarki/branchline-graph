# Work on the engine

- `scripts/check.sh` builds everything and runs every test.
- `cd loader && bun install && bun run build && node dist/cli.js draw` runs the command from your checkout. It needs `scripts/build-wasm.sh` once.
- `scripts/build-cli.sh && build/branchline-graph draw` runs the native build. It has only the flags `--refs` and `--max-count`, and prints no colour.
- `GIT_DIR=<clone of git/git>/.git node scripts/draw-picture.ts` draws the picture of the README again. It needs `scripts/check.sh` once.

`AGENTS.md` has the rules for the code.

The WebAssembly file and the loader each hold a version number, and the loader refuses a file with another number. They are `bg_abi` in `wasm/exports.blood` and `ABI_VERSION` in `loader/src/engine.ts`. Raise both by 1 in the same commit when one of these changes:

- An export that the loader calls is added, renamed or removed, or its parameters change.
- A return code, or a number that the core writes to report its state or the room it needs, gets another meaning.
- The layout of the packed rows, the refs or the edge list changes.

Do not raise them for a faster or smaller build with the same results, or for a new export that the loader does not call.

## What is not tested

`scripts/check.sh` passes in CI on macOS on Apple silicon and on Linux x64, where Clang 18 builds the WebAssembly file. Everything else here ran on one Mac with Apple silicon. The tests, the benchmark and the comparison with JetBrains used a WebAssembly file built with Homebrew Clang 23.1.8. Apple clang 21.0.0 builds a file with other bytes from the same source. The loader tests pass on that file too, and it gives the same rows on the 5 histories in the table in [How close it is to JetBrains](jetbrains.md). The command and a small program ran from the installed package on Node 22.21.1, 24.22.3, 26.13.0 and 26.15.1. The test suite ran on Node 26.15.1 and Bun 1.4.5.

These have not run:

- Windows, Intel Macs and Linux on ARM
- The install commands under [Get the tools](install.md#get-the-tools). They come from the documentation of each tool and from `.github/workflows/ci.yml`. The tools were on the test machine already.
- An Apple clang older than 21, and a Bun other than 1.4.5
- Node 20
- A browser, which includes Firefox, Safari and VS Code for the Web
- A graph that needs more than 2 GiB of memory
- A real terminal with 256 colours. The tests use a simulated one
- The benchmark on a quiet machine
