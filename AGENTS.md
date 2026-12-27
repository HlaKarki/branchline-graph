# Branchline graph

A commit graph engine. The core is written in Blood and ships as one WebAssembly file, `loader/graph.wasm`, with a TypeScript loader in `loader/`.

## Build and check

You need Blood 0.0.24, Clang 16 or later with a WebAssembly target, `wasm-ld`, Bun, and Node 22.18 or later in version 22, or Node 23.6 or later. The package itself also runs on Node 22.3, and on Node 20 from 20.16.

- `scripts/build-wasm.sh` builds `loader/graph.wasm`.
- `scripts/check.sh` runs everything: the core rules, `blood check`, `blood lint`, `blood test`, the WebAssembly build, the type check, the loader tests and the benchmark's own tests. Run it before each commit.
- `node bench/run.ts` measures the engine against a TypeScript baseline on the history of the Linux kernel. The first run clones about 900 MB into `bench/.cache/`. It needs the builds of `scripts/check.sh`. `--commits 100000` measures a made-up history and downloads nothing.
- `blood test core` runs the tests of one package. Add `-k "<name>"` to run one test.

Set `BLOOD_CC` to your Clang and `BLOOD_WASM_LD` to your `wasm-ld` if Blood does not find them.

`workspace.blood` pins Blood to 0.0.24. Never run `blood update` in this repo.

## Rules for the code

- `core` and `draw` never allocate. They use no `Vec`, no `std.sys`, no `std.mem` and no floats. The loader owns every array and passes it in as a slice.
- Each `core` and `draw` function that an export calls has a test that runs it through a private wrapper marked `@budget(max_heap_allocs: 0)`.
- `wasm/exports.blood` holds one thin wrapper per function and no logic.
- Bad input returns an error code. An export never traps on input bytes.
- A comment states a constraint or a reason that the code cannot show, in one line. Write no other comments. A file ported from JetBrains starts with the copyright notices of its original files, word for word and each one once. The next line names the original paths and the commit, and says that the file was translated and changed.

## Commits

One line: `type: area; what changed`. No body and no attribution trailer.

## Wiki

Project knowledge lives in `wiki/`, a link to Hla's private wiki repo that other clones do not have. If `wiki/` exists, read `wiki/now.md` and `wiki/index.md` first, and follow `wiki/AGENTS.md`.
