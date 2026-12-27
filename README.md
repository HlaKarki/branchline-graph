# Branchline graph

Branchline graph turns the commit records of `git log` into the rows of a commit graph: where each dot goes, where each line goes, and the colour of both. Give it your branches and tags too, and it orders and colours the lanes like the Git log in JetBrains IDEs. With refs, its rows are identical to those of JetBrains' compiled code on the 83,404 commits of Git's own history, which has 1 branch tip, and on an older part of that history set up with 519 branch tips. [How close it is to JetBrains](#how-close-it-is-to-jetbrains) has the limits of that check and the known differences. The engine is written in [Blood](https://github.com/anomalyco/blood) and ships as one WebAssembly file with a TypeScript loader. You can draw the rows in your own program, or print them with the `branchline-graph` command.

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

These are the newest 7 commits of Git 2.48.0, as the command printed them in a clone of [git/git](https://github.com/git/git). `refs.txt` comes from the first command under [Print a graph](#print-a-graph).

```sh
git log --date-order --format='%H %ct %P' v2.48.0 | branchline-graph draw --refs refs.txt --max-count 7
```

Version 0.1.0 loads a history once and draws all of it. It does not filter commits, collapse branches, respond to hover or clicks, or add new commits to a loaded graph.

## Install

The package is not on npm, so you build it from this repository.

You need:

- Blood 0.0.24
- Clang 16 or later with a WebAssembly target, which Apple's Clang does not have
- `wasm-ld`
- Bun
- Node 22.18 or later in version 22, or Node 23.6 or later

If Blood does not find your Clang or your `wasm-ld`, set `BLOOD_CC` and `BLOOD_WASM_LD` to their paths.

1. Build the WebAssembly file:

   ```sh
   scripts/build-wasm.sh
   ```

2. Build and pack the package:

   ```sh
   cd loader
   bun install
   npm pack
   ```

3. Install the packed file, for the command or in your own project:

   ```sh
   npm install --global ./branchline-graph-0.1.0.tgz
   ```

The built package runs on Node `^20.16.0 || >=22.3.0` and has no dependencies.

## Print a graph

Run these in a Git repository:

```sh
git for-each-ref --format='%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end) %(refname)' > refs.txt
git log --all --date-order --format='%H %ct %P' | branchline-graph draw --refs refs.txt
```

An annotated tag is an object of its own, so the first command writes the commit that the tag points at. The graph knows only commits, and ignores a ref to anything else.

You can load part of a history. The last commit then draws no line to a parent outside the input, so `git log -n 60 --date-order --format='%H %ct %P' | branchline-graph draw` ends as if its last commit were a root.

| Flag | What it does |
| --- | --- |
| `--refs <file>` | Shows branch and tag names, and uses them to order and colour the lanes |
| `--max-count <n>` | Prints only the first n commits. The whole input still loads |
| `--color auto\|always\|never` | `auto` is the default |
| `--help` | Shows the flags and the 2 Git commands |
| `--version` | Shows the version |

`--color auto` colours a terminal that has 256 colours or more, unless `NO_COLOR` is set. It ignores `FORCE_COLOR`, so use `--color always` to colour a pipe.

| Glyph | Meaning |
| --- | --- |
| `●` | A commit |
| `○` | A line ends here, because the parent is not in the input |
| `│` | A line |
| `╲` `╱` | A line that moves to another column |
| `├` `┤` `┬` `┴` `╭` `╮` `╰` `╯` `─` | Lines that split or join |
| `┼` | Two lines that cross, or a line that splits or joins on both sides, as in `╭─┼─┬─╮` |
| `↓` `↑` | A long line is cut here, and continues at the other arrow |
| `▼` `▲` | An arrow on a long line that is not cut. The command cuts long lines, so it never prints these |
| `┆` | A dashed line. No `git log` output makes one in this version |

## Use it in your program

This prints the first 4 rows of the history above. Run it in a clone of git/git.

```js
import { spawn } from 'node:child_process'
import { colorOf, Graph, unpackRows } from 'branchline-graph'

const git = spawn('git', ['log', '--date-order', '--format=%H %ct %P', 'v2.48.0'])
const loader = Graph.begin()
for await (const bytes of git.stdout) loader.push(bytes)
const graph = loader.finish()

const view = graph.view()
for (const { commit, dot, lines } of unpackRows(view.rows(0, 4))) {
  const down = lines.filter((line) => line.direction === 'down')
  const moves = down.map((line) => `${line.column} to ${line.otherColumn}`)
  console.log(graph.hashOf(commit).slice(0, 7), 'column', dot.column, 'colour', colorOf(dot.color), 'lines', moves)
}
console.log(graph.commitCount, 'commits, recommended width', view.recommendedWidth)
view.free()
graph.free()
```

```
fbe8d30 column 0 colour null lines [ '0 to 0' ]
b28fb93 column 0 colour null lines [ '0 to 0', '0 to 1' ]
3ae3564 column 0 colour null lines [ '0 to 0', '0 to 1', '1 to 2' ]
64f3ff3 column 1 colour [ 109, 166, 99 ] lines [ '0 to 0', '1 to 1', '2 to 2' ]
75848 commits, recommended width 7
```

The main lane has the colour `null` because this example passes no refs. Pass the bytes of `refs.txt` to `finish` to colour it by its branch or tag.

| Call | What it gives |
| --- | --- |
| `Graph.begin(root?, options?)` | A loader. `root` is a number for the repository, and this version does not use it |
| `loader.push(bytes)` | Adds the next bytes of the `git log` output, cut anywhere |
| `loader.finish(refs?)` | The graph. `refs` is bytes with one `<hash> <full ref name>` per line, and it decides the order and the colours of the lanes |
| `graph.commitCount` | The number of commits |
| `graph.indexOf(hash)` | The number of a commit, or `undefined` if it is not loaded. It takes the full lowercase hash |
| `graph.hashOf(index)` | The hash of a commit number, or `undefined` |
| `graph.view()` | A view, which starts with long lines cut |
| `graph.free()` | Gives the memory of the graph and its views back |
| `view.rowCount` | The number of rows |
| `view.recommendedWidth` | A width in columns that suits the first 20,000 rows |
| `view.rows(start, count)` | An `Int32Array` of packed rows for `unpackRows` |
| `view.rowOf(index)` | The row of a commit number, or `undefined` |
| `view.setLongLinesHidden(on)` | Cuts long lines or shows them whole, and returns the row ranges to draw again, each `{ start, end }` without `end` |
| `view.free()` | Gives the memory of the view back |
| `unpackRows(packed)` | An array of `Row`, described below |
| `colorOf(color)` | `[red, green, blue]` for a `color` of a dot or a line, or `null` for the default text colour |

A `Row` has these fields:

| Field | Meaning |
| --- | --- |
| `commit` | The number of the commit, for `graph.hashOf` |
| `head` | The row of a [branch tip](#how-close-it-is-to-jetbrains): the first one, in the order of the lanes, that this commit can be reached from. The commit can be in another lane than that tip, with another colour |
| `dot` | `column`, `color` and `highlighted` of the commit's dot |
| `lines` | An array of `Line`: the parts of lines in this row. A line from one row to the next has a part in both rows |

A `Line` has these fields:

| Field | Meaning |
| --- | --- |
| `column` | Its column in this row |
| `direction` | `'down'` for a part that goes to the next row, `'up'` for one that goes to the row above |
| `otherColumn` | Its column in that other row |
| `style` | `'solid'`, `'dashed'` or `'dotted'`. Every line of a `git log` is solid in this version |
| `arrow` | `true` if the part has an arrow |
| `terminal` | `true` if the line stops at this arrow and connects to no other row |
| `color` | A colour number for `colorOf` |
| `highlighted` | Always `false` in this version, and so is that of a dot |

`recommendedWidth` can be 0 for a graph that is not empty, so draw at least as wide as the rows on screen.

Each graph is its own WebAssembly instance. Free it when you are done with it.

| Option of `Graph.begin` | Meaning |
| --- | --- |
| `wasm` | The bytes of `graph.wasm` or its compiled `WebAssembly.Module`. Node reads the packaged file if you leave it out. In a browser you must pass it, and the package exports the file as `branchline-graph/graph.wasm` |
| `maxBytes` | The most memory the graph can take, 2 GiB by default |
| `hashSeed` | A `bigint` that places hashes in a hash table. Leave it out |

A call that fails throws an `EngineError` with one of these codes:

| `code` | Cause | Afterwards |
| --- | --- | --- |
| `BadRecord` | A line of the input is not `<hash> <commit time> <parent hashes>`. `line` has its number | Start a new loader |
| `BadRef` | A line of the refs is not `<hash> <full ref name>`. `line` has its number | Start a new loader |
| `TooLarge` | The graph needs more than `maxBytes`, or the system has no more memory | After `push` or `finish`, start a new loader. After a call on a graph or a view, you can continue |
| `OutOfRange` | An argument is outside its range | Call again with a valid argument |
| `EngineFailed` | `graph.wasm` cannot be read or started, the engine stopped, or you called something after `free` or `finish` | Read the message. If the engine stopped, load the graph again |

## How close it is to JetBrains

The match needs the refs. A branch tip is a commit with a branch, or one with no child in the input. The names of its branches and tags decide which tip gets the first lane, and what colour that lane has. Without refs you still get a graph, but its lanes can be in another order and in other colours: in one small test history, a commit moves from column 0 to column 1.

The rows were compared with those of the compiled graph code in WebStorm 2026.3.0.1: the columns, the lines, the arrows and the colour numbers. All of these were identical:

| History | Rows | Branch tips | Refs |
| --- | --- | --- | --- |
| Git | 83,404 | 1 | 1 branch and 1,021 tags |
| Git without its newest 5,000 commits | 78,404 | 519 | 494 branches and 494 tags |
| `small` in `loader/test/golden` | 13 | 6 | 7 branches and 1 tag |
| `long` in `loader/test/golden` | 268 | 6 | 6 branches and 5 tags |
| The Linux kernel | 1,531,081 | 1 | None |

Git and the Linux kernel show that the rows of a long real history match. With 1 tip each, they do not test the order of the tips. The shortened Git history tests that order and the colours that come from it. Its commits are real, but its branches are not: half of the tags were renamed to branches for the check. Its refs change the columns in 29,799 of the 78,404 rows.

The check has 2 more limits. It ran with long lines cut, as a new view has them. And the order of the refs did not come from compiled code: a few lines written for the check, after the JetBrains source, sorted the names and turned them into colour numbers.

These are the known differences:

**Branch tips with no ref.** JetBrains orders them by an internal number that is not in the input, and this engine orders them by row. If you pass no refs, or a commit with no child has no branch or tag, the lanes can be in another order than in the IDE, and in other colours, because a side lane gets its colour from its place in that order.

**Two parents that are both outside the input.** JetBrains can keep the 2 lines to them in another order. The lines look the same, so you see no difference.

**Ties in the JetBrains order.** JetBrains sorts the parts of a row with a comparison that sometimes has no defined order: two parts tie, or three parts form a cycle. This engine then uses one fixed order, so the columns of that row can differ from the IDE. With long lines cut, it happened in 3 of 10,000 rows (0.03%) of generated histories with many branches, in none of the 83,404 rows of Git's own history, and in none of the 1,531,081 rows of the Linux kernel.

## Random numbers

The core uses none. The loader gives each graph a random hash seed, to stop a prepared repository from making the load slow. No output depends on the seed.

## Benchmark

`node bench/run.ts` loads the history of the Linux kernel in 3 engines: the native build, the WebAssembly file under Node, and a TypeScript baseline that parses the records, builds the edges and orders the lanes, but does not sort the branch tips, pick colours or make rows. The first run downloads about 900 MB. `node bench/run.ts --commits 100000` measures a made-up history and downloads nothing. Run `scripts/check.sh` first, because the benchmark needs its builds.

The table is from commit `4477b08`, on an Apple M2 Max with 12 cores. The command names the newest commit to load, so you can load the same history:

```sh
node bench/run.ts --head a79543c10b2022bbe6bc557a4c2f945f3b959e9e
```

The machine was busy: the load average was 372.5. Read the CPU times, because the wall times include waiting for a core.

```
Streamed: the input comes in pieces of 1 MiB, and no engine knows its size

CPU time in milliseconds: the best of 5 loads, and the range
               Native Blood    WebAssembly     TypeScript
Parse          487 (to 563)    669 (to 836)    417 (to 484)
Build          33.0 (to 37.4)  44.0 (to 118)   44.0 (to 87.4)
Lane order     27.7 (to 32.0)  31.5 (to 63.0)  33.8 (to 215)
Whole load     551 (to 628)    745 (to 913)    544 (to 712)
First load     628             901             587
rows(0, 2000)  1.52 (to 1.97)  2.67 (to 6.91)  none
Too close to compare, because the ranges overlap:
  Build: WebAssembly and TypeScript
  Lane order: Native Blood and WebAssembly, WebAssembly and TypeScript
  Whole load: Native Blood and TypeScript
```

- All 3 engines give the same lanes on the 1,531,081 commits.
- Native Blood and TypeScript are level: 0.55 s and 0.54 s of CPU time for a streamed load.
- WebAssembly is slower than both, at 0.75 s.
- Packing 2,000 rows takes about 3 ms in WebAssembly.

An earlier run on the same busy machine gave 0.41 s, 0.40 s and 0.57 s for the same 3 loads.

<details>
<summary>The full output of the run</summary>

```
History        https://github.com/torvalds/linux.git
Head commit    a79543c10b2022bbe6bc557a4c2f945f3b959e9e
Commits        1,531,081
Edges          3,309,360
Lane checksum  2186655048
Records        147,458,260 bytes, SHA-256 bd34c677e3a41e2440d0f939e8997af46f7cabc038e6b55314d78461985665fa
Processor      Apple M2 Max, 12 cores
Memory         32 GiB
System         Darwin 27.2.0 arm64
Versions       Node 26.15.1, Bun 1.4.5, Blood 0.0.24
Builds         Native Blood --release, WebAssembly --opt 2
Repository     4477b086b0ad95fbcaa4a6d5cede9b320a05185a
Load average   372.5 over the last minute, at the start

The load average was 372.5 on 12 cores, so each process often waited for a core. Read the CPU times, not the wall times.

Streamed: the input comes in pieces of 1 MiB, and no engine knows its size

CPU time in milliseconds: the best of 5 loads, and the range
               Native Blood    WebAssembly     TypeScript
Parse          487 (to 563)    669 (to 836)    417 (to 484)
Build          33.0 (to 37.4)  44.0 (to 118)   44.0 (to 87.4)
Lane order     27.7 (to 32.0)  31.5 (to 63.0)  33.8 (to 215)
Whole load     551 (to 628)    745 (to 913)    544 (to 712)
First load     628             901             587
rows(0, 2000)  1.52 (to 1.97)  2.67 (to 6.91)  none
Too close to compare, because the ranges overlap:
  Build: WebAssembly and TypeScript
  Lane order: Native Blood and WebAssembly, WebAssembly and TypeScript
  Whole load: Native Blood and TypeScript

Wall time in milliseconds: the best of 5 loads, and the range
               Native Blood    WebAssembly     TypeScript
Parse          753 (to 997)    1093 (to 3284)  481 (to 842)
Build          38.2 (to 255)   53.2 (to 241)   40.4 (to 191)
Lane order     28.4 (to 58.3)  59.5 (to 94.6)  30.7 (to 550)
Whole load     835 (to 1282)   1241 (to 3443)  676 (to 1153)
First load     1282            1621            676
rows(0, 2000)  1.52 (to 4.56)  2.67 (to 52.1)  none
Too close to compare, because the ranges overlap:
  Parse: Native Blood and TypeScript
  Build: all three
  Lane order: Native Blood and TypeScript, WebAssembly and TypeScript
  Whole load: Native Blood and WebAssembly, Native Blood and TypeScript
  rows(0, 2000): Native Blood and WebAssembly

One piece: the whole input at once, so each engine makes its room first

CPU time in milliseconds: the best of 5 loads, and the range
               Native Blood    WebAssembly     TypeScript
Parse          423 (to 467)    554 (to 1333)   337 (to 433)
Build          31.3 (to 39.1)  41.9 (to 108)   29.5 (to 77.4)
Lane order     27.9 (to 31.2)  31.6 (to 56.3)  27.9 (to 202)
Whole load     484 (to 534)    630 (to 1497)   397 (to 673)
First load     522             1497            541
rows(0, 2000)  1.52 (to 1.59)  2.60 (to 9.34)  none
Too close to compare, because the ranges overlap:
  Parse: Native Blood and TypeScript
  Build: Native Blood and TypeScript, WebAssembly and TypeScript
  Lane order: Native Blood and TypeScript, WebAssembly and TypeScript
  Whole load: Native Blood and TypeScript, WebAssembly and TypeScript

Wall time in milliseconds: the best of 5 loads, and the range
               Native Blood    WebAssembly     TypeScript
Parse          542 (to 742)    629 (to 2275)   461 (to 622)
Build          31.3 (to 53.7)  44.3 (to 162)   31.2 (to 81.8)
Lane order     30.4 (to 59.6)  34.8 (to 99.4)  27.9 (to 275)
Whole load     609 (to 820)    723 (to 2493)   521 (to 979)
First load     792             2493            653
rows(0, 2000)  1.53 (to 1.59)  2.60 (to 4.03)  none
Too close to compare, because the ranges overlap:
  Parse: Native Blood and WebAssembly, Native Blood and TypeScript
  Build: all three
  Lane order: all three
  Whole load: all three

Peak memory of one process, in MB
                     Native Blood  WebAssembly  TypeScript
One load, streamed   312           370          426
One load, one piece  281           477          364
The input alone      149           226          223
The memory of graph.wasm itself grew to: 167 MB streamed, 384 MB one piece.

Cold start of graph.wasm in milliseconds, the best of 5 new processes, and the range
CPU time   compile 4.91 (to 9.23), start 5.55 (to 12.6)
Wall time  compile 0.32 (to 0.62), start 5.14 (to 8.61)

What the numbers include
Compare the engines inside one mode only. The two modes give them different work.
  Streamed       As from a pipe. All three copy each piece into a buffer, and keep the start of a line there until the
                 rest comes. All three start with a small hash table and small arrays. They build a bigger table when it
                 gets too full, and move an array to a bigger one when it has no more room. Native Blood also writes
                 zeros to the new room in its arrays.
  One piece      All three make each array once, with room for the most hashes that the bytes can hold, so no array
                 grows. Native Blood and WebAssembly size the hash table the same way. TypeScript sizes it for lines of
                 the usual length, and builds a bigger one when that was too small. WebAssembly copies the whole input
                 into its memory first, and the other two read it in place.
  Parse          From the bytes in memory to numbered commits and parents: the hex hashes, the hash table, the times.
  Build          Repeated parents, missing parents and the sorted list of edges.
  Lane order     The branch tips and the lane number of each commit. The two engines also sort the tips and pick a
                 colour for each one, and TypeScript does neither. No engine gets branch names.
  Whole load     Parse, build and lane order together.
  rows(0, 2000)  The first 2000 rows, packed for drawing, on a view that has drawn them once before.
                 WebAssembly also copies them out. TypeScript draws no rows.
  First load     The first whole load of each process. In Node it includes compiling the hot code.
  CPU time       The time that all threads of the process ran. Wall time also counts waiting for a free core.
  Peak memory    The most memory the system gave the process, as the system reports it. All three hold the whole input
                 in both modes. Node itself is in two of them, so compare each one with the row for its input alone.
  Cold start     Compile is new WebAssembly.Module with the bytes of graph.wasm in memory. Start makes the instance, its
                 memory and an empty graph. V8 compiles most functions at their first call, which is in the first load.
```

</details>

## Work on the engine

- `scripts/check.sh` builds everything and runs every test.
- `cd loader && bun install && bun run build && node dist/cli.js draw` runs the command from your checkout. It needs `scripts/build-wasm.sh` once.
- `scripts/build-cli.sh && build/branchline-graph draw` runs the native build. It has only the flags `--refs` and `--max-count`, and prints no colour.

`AGENTS.md` has the rules for the code.

The WebAssembly file and the loader each hold a version number, and the loader refuses a file with another number. They are `bg_abi` in `wasm/exports.blood` and `ABI_VERSION` in `loader/src/engine.ts`. Raise both by 1 in the same commit when one of these changes:

- An export that the loader calls is added, renamed or removed, or its parameters change.
- A return code, or a number that the core writes to report its state or the room it needs, gets another meaning.
- The layout of the packed rows, the refs or the edge list changes.

Do not raise them for a faster or smaller build with the same results, or for a new export that the loader does not call.

## What is not tested

Everything here ran on macOS on Apple silicon only. The command and a small program ran from the installed package on Node 22.21.1, 24.22.3, 26.13.0 and 26.15.1. The test suite ran on Node 26.15.1 and Bun 1.4.5.

These have not run:

- Linux, Windows and Intel Macs. A workflow for Linux x64 is in `.github/workflows/ci.yml`, and it has not run.
- Node 20
- A browser, which includes Firefox, Safari and VS Code for the Web
- A graph that needs more than 2 GiB of memory
- A real terminal with 256 colours. The tests use a simulated one
- The benchmark on a quiet machine

## Licence and credit

Copyright 2026 Hla Htun. The licence is Apache 2.0, in `LICENSE`.

This is a port of the commit graph code of the [IntelliJ Platform](https://github.com/JetBrains/intellij-community), copyright JetBrains s.r.o. and contributors, also under Apache 2.0. The graph builder, the lane order, the row generator, the order of branch names and the colours come from it. So do the test histories in `fixtures/data` and some of the tests. Each ported file starts with the copyright notices of its original files, then their paths and the commit. `NOTICE` has the full credit.

This is not a JetBrains product, and JetBrains does not endorse it.
