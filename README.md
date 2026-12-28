# Branchline graph

Branchline graph draws the commit graph of a Git repository, with lanes and colours similar to the Git log in JetBrains IDEs.

```
●  fbe8d30 (tag: v2.48.0)
●  b28fb93
├─╮
● │  3ae3564
├─╮╲
│ ● │  64f3ff3
│ │ ●  e7fb2ca
│ │ ●  1fbb8d7
├─╯╱
● ↓  a60673e
```

You give it the output of `git log`. It tells you where each dot and each line of the graph goes, and in which colour. Use it as a library to draw the graph in your own program, or as a command to print the graph in a terminal. The picture above is the command on the newest 7 commits of Git 2.48.0.

It is written in [Blood](https://github.com/anomalyco/blood) and ships as one WebAssembly file with a TypeScript loader. It loads the 1,531,081 commits of the Linux kernel in about half a second.

Version 0.1.0 loads a history once and draws all of it. It cannot filter commits, collapse branches, respond to hover or clicks, or add new commits to a loaded graph.

## Install

The package is not on npm, so you build it in a clone of this repository. You need Blood 0.0.24, Clang with a WebAssembly target, `wasm-ld`, Bun and Node. [docs/install.md](docs/install.md) has the versions and the commands that install them.

```sh
scripts/build-wasm.sh
cd loader
bun install
npm pack
npm install --global ./branchline-graph-0.1.0.tgz
```

## Print a graph

Run these in a Git repository:

```sh
git for-each-ref --format='%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end) %(refname)' > refs.txt
git log --all --date-order --no-show-signature --format='%H %ct %P' | branchline-graph draw --refs refs.txt
```

The first command saves your branches and tags. They give the lanes the order and the colours that the IDE shows. [docs/command.md](docs/command.md) has the flags and the meaning of each glyph.

## Use it in your program

```js
import { spawn } from 'node:child_process'
import { Graph, unpackRows } from 'branchline-graph'

const git = spawn('git', ['log', '--date-order', '--no-show-signature', '--format=%H %ct %P'])
const loader = Graph.begin()
for await (const bytes of git.stdout) loader.push(bytes)
const graph = loader.finish()

const view = graph.view()
for (const { commit, dot, lines } of unpackRows(view.rows(0, Math.min(view.rowCount, 30)))) {
  console.log(graph.hashOf(commit).slice(0, 7), 'dot in column', dot.column, 'and', lines.length, 'lines')
}
graph.free()
```

Each row has its commit, the column and the colour of its dot, and its lines to the rows above and below. [docs/api.md](docs/api.md) has every call, field and error.

## Accuracy and speed

Its rows are identical to those of the graph code in WebStorm 2026.3 on the 5 histories compared. The largest is the Linux kernel. [docs/jetbrains.md](docs/jetbrains.md) has the comparison and the 3 known differences.

This is the CPU time to load the Linux kernel on an Apple M2 Max:

| Engine | Fastest load | Slowest load |
| --- | --- | --- |
| Native Blood | 0.27 s | 0.36 s |
| WebAssembly, which the package uses | 0.38 s | 0.56 s |
| A TypeScript baseline | 0.43 s | 0.66 s |

Native Blood was the fastest in every load. WebAssembly and the baseline are too close to compare, and the baseline does less work: it makes no rows and picks no colours. [docs/benchmark.md](docs/benchmark.md) has the method and the full output.

Everything ran on macOS on Apple silicon only. [docs/development.md](docs/development.md) lists what is not tested, and says how to work on the engine.

## Licence and credit

Copyright 2026 Hla Htun. The licence is Apache 2.0, in `LICENSE`.

The graph code is a port of the commit graph code of the [IntelliJ Platform](https://github.com/JetBrains/intellij-community), copyright JetBrains s.r.o. and contributors, also under Apache 2.0. `NOTICE` has the full credit.

This is not a JetBrains product, and JetBrains does not endorse it.
