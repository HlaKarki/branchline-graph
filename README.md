# Kvisto graph

Kvisto graph turns the output of `git log` into a commit graph like the one in JetBrains IDEs.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/HlaKarki/kvisto-graph/main/docs/graph-dark.svg">
  <img src="https://raw.githubusercontent.com/HlaKarki/kvisto-graph/main/docs/graph-light.svg" width="860" alt="14 commits of Git's own history. Coloured lanes split at each merge and join again at the shared parent, beside the tag, subject and short hash of each commit.">
</picture>

It works out the column and the colour of every dot and line. Draw them in your own program, or let the command print the graph in a terminal. The picture is the history of Git 2.31.7, drawn from the engine's rows by [scripts/draw-picture.ts](scripts/draw-picture.ts).

It is written in [Blood](https://github.com/anomalyco/blood) and ships as one WebAssembly file with a TypeScript loader. It loads the 1,531,081 commits of the Linux kernel in about half a second.

Version 0.3.0 loads a history once. It draws all of it, or only what a filter keeps: the commits of some branches, the results of a search, or the history that first parents lead through. It cannot collapse branches, respond to hover or clicks, or add new commits to a loaded graph.

## Install

```sh
npm install @kvisto/graph
```

Add `--global` to get the `kvisto-graph` command. The package has no dependencies and runs on Node `^20.16.0 || >=22.3.0`. To build it from this repository instead, see [docs/install.md](docs/install.md). Up to version 0.2.0 the package and the command were called `branchline-graph`.

## Print a graph

Run these in a Git repository:

```sh
git for-each-ref --format='%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end) %(refname)' > refs.txt
git log --all --date-order --no-show-signature --format='%H %ct %P' | kvisto-graph draw --refs refs.txt
```

The newest 7 commits of Git 2.48.0 print like this, in colour if your terminal has it:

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

The first command saves your branches and tags. They give the lanes the order and the colours that the IDE shows. With `--branch`, `--matching` or `--first-parent`, the command prints only a part of the history. [docs/command.md](docs/command.md) has the flags and the meaning of each glyph.

## Use it in your program

```js
import { spawn } from 'node:child_process'
import { Graph, unpackRows } from '@kvisto/graph'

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

Each row has its commit, the column and the colour of its dot, and its lines to the rows above and below. A view can take the same filters as the command, and the graph can say which branches contain a commit. [docs/api.md](docs/api.md) has every call, field and error.

## Accuracy and speed

With no filter, its rows are identical to those of the graph code in WebStorm 2026.3 on the 5 histories compared. The largest is the Linux kernel. With a matching filter, a few rows can have other columns. [docs/jetbrains.md](docs/jetbrains.md) has the comparison and the 3 known differences.

This is the CPU time to load the Linux kernel on an Apple M2 Max:

| Engine | Fastest load | Slowest load |
| --- | --- | --- |
| Native Blood | 0.27 s | 0.36 s |
| WebAssembly, which the package uses | 0.38 s | 0.56 s |
| A TypeScript baseline | 0.43 s | 0.66 s |

Native Blood was the fastest in every load. WebAssembly and the baseline are too close to compare, and the baseline does less work: it makes no rows and picks no colours. [docs/benchmark.md](docs/benchmark.md) has the method and the full output.

The tests pass on macOS on Apple silicon and on Linux x64. The comparison and the benchmark ran on macOS only. [docs/development.md](docs/development.md) lists what is not tested, and says how to work on the engine.

## Licence and credit

Copyright 2026 Hla Htun. The licence is Apache 2.0, in `LICENSE`.

The graph code is a port of the commit graph code of the [IntelliJ Platform](https://github.com/JetBrains/intellij-community), copyright JetBrains s.r.o. and contributors, also under Apache 2.0. `NOTICE` has the full credit.

This is not a JetBrains product, and JetBrains does not endorse it.
