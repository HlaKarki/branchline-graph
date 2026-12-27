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
git log --date-order --no-show-signature --format='%H %ct %P' v2.48.0 | branchline-graph draw --refs refs.txt --max-count 7
```

Version 0.1.0 loads a history once and draws all of it. It does not filter commits, collapse branches, respond to hover or clicks, or add new commits to a loaded graph.

## Install

The package is not on npm, so you build it from this repository.

### Get the tools

You need:

- Blood 0.0.24. Its installer takes the latest version unless you name one.
- Clang 16 or later with a WebAssembly target. `clang --print-targets` must list `wasm32`. Apple clang 21 has it.
- `wasm-ld`, which is part of LLD
- Bun 1.4.5, or a later version. An older one may not read `loader/bun.lock`.
- Node 22.18 or later in version 22, or Node 23.6 or later

On macOS, with [Homebrew](https://brew.sh):

```sh
# Clang, if you do not have the Command Line Tools
xcode-select --install
# wasm-ld
brew install lld
# Node
brew install node
# Bun
brew install oven-sh/bun/bun
# Blood
curl -fsSLO https://raw.githubusercontent.com/anomalyco/blood/HEAD/tools/install/install.sh
sh install.sh --version 0.0.24
export PATH="$HOME/.blood/bin:$PATH"
```

If your Clang does not list `wasm32`, run `brew install llvm` and `export BLOOD_CC="$(brew --prefix llvm)/bin/clang"`.

On Ubuntu 24.04, which has [not been tried](#what-is-not-tested):

```sh
# Clang and wasm-ld
sudo apt-get update
sudo apt-get install -y clang-18 lld-18 git curl unzip
export BLOOD_CC=/usr/bin/clang-18 BLOOD_WASM_LD=/usr/bin/wasm-ld-18
# Bun
curl -fsSL https://bun.com/install | bash
# Blood
curl -fsSLO https://raw.githubusercontent.com/anomalyco/blood/HEAD/tools/install/install.sh
sh install.sh --version 0.0.24
export PATH="$HOME/.blood/bin:$PATH"
```

For Node on Ubuntu, follow [the download page of Node](https://nodejs.org/en/download).

If Blood does not find your Clang or your `wasm-ld`, set `BLOOD_CC` and `BLOOD_WASM_LD` to their paths.

### Build and install the package

1. Clone this repository and go to its folder:

   ```sh
   git clone <address of this repository> branchline-graph
   cd branchline-graph
   ```

2. Build the WebAssembly file:

   ```sh
   scripts/build-wasm.sh
   ```

3. Build and pack the package:

   ```sh
   cd loader
   bun install
   npm pack
   ```

4. Install the packed file. For the `branchline-graph` command, install it globally:

   ```sh
   npm install --global ./branchline-graph-0.1.0.tgz
   ```

   To use it in your own program, run this in the folder of your project instead:

   ```sh
   npm install <path to branchline-graph>/loader/branchline-graph-0.1.0.tgz
   ```

The built package runs on Node `^20.16.0 || >=22.3.0` and has no dependencies.

## Print a graph

Run these in a Git repository:

```sh
git for-each-ref --format='%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end) %(refname)' > refs.txt
git log --all --date-order --no-show-signature --format='%H %ct %P' | branchline-graph draw --refs refs.txt
```

An annotated tag is an object of its own, so the first command writes the commit that the tag points at. The graph knows only commits, and ignores a ref to anything else.

`--no-show-signature` keeps the text of signatures out of the output. Git adds it when `log.showSignature` is on in your settings.

If you made commits on a detached HEAD, the first command gives them no name and no colour. Add HEAD to the file with `echo "$(git rev-parse HEAD) HEAD" >> refs.txt`.

You can load part of a history. The last commit then draws no line to a parent outside the input, so `git log -n 60 --date-order --no-show-signature --format='%H %ct %P' | branchline-graph draw` ends as if its last commit were a root.

| Flag | What it does |
| --- | --- |
| `--refs <file>` | Shows branch and tag names, and uses them to order and colour the lanes |
| `--max-count <n>` | Prints only the first n commits. The whole input still loads |
| `--color auto\|always\|never` | `auto` is the default |
| `--help` | Shows the flags and the 2 Git commands |
| `--version` | Shows the version |

`--color auto` colours a terminal that has 256 colours or more, unless `NO_COLOR` is set. It ignores `FORCE_COLOR`, so use `--color always` to colour a pipe.

`draw` stops at a row that is more than 2,000 columns wide, because the text of such a row takes too much memory. It exits with code 1, and the message names the `--max-count` that draws the rows above it. The widest row of the Linux kernel has 536 columns. The library has no such limit.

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

This program prints the first 4 rows of the history above. Save it as `graph.mjs` in a project that has the package:

```js
import { spawn } from 'node:child_process'
import { colorOf, Graph, unpackRows } from 'branchline-graph'

const git = spawn('git', ['log', '--date-order', '--no-show-signature', '--format=%H %ct %P', 'v2.48.0'])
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

Run it in that project. `GIT_DIR` tells Git where your clone of git/git is:

```sh
GIT_DIR=<path to your clone of git/git>/.git node graph.mjs
```

It prints:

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
| `BadRecord` | A line of the input is not `<hash> <commit time> <parent hashes>`, repeats a commit, or lists a commit below its parent. `line` has its number | Start a new loader |
| `BadRef` | A line of the refs is not `<hash> <full ref name>`. `line` has its number | Start a new loader |
| `TooLarge` | The graph needs more than `maxBytes`, or the system has no more memory | After `push` or `finish`, start a new loader. After a call on a graph or a view, you can continue |
| `OutOfRange` | An argument has the wrong type or is outside its range | Call again with a valid argument |
| `EngineFailed` | `graph.wasm` cannot be read or started, the engine stopped, or you called something after `free` or `finish` | Read the message. If the engine stopped, load the graph again |

A commit with a broken date does not stop the load. If its commit time is missing or too large, it gets the time 0. Nothing in this version reads the time, so the graph looks the same.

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

Git and the Linux kernel show that the rows of a long real history match. With 1 tip each, they do not test the order of the tips. The shortened Git history tests that order and the colours that come from it. Its commits are real, but its branches are not: half of the tags were renamed to branches for the check. Its refs move a dot or a line to another column in 29,007 of the 78,404 rows. 26 of the 519 tips have no ref. The check numbered them by row, as this engine does, so it does not test their order.

The check has 2 more limits. It ran with long lines cut, as a new view has them. And the order of the refs did not come from compiled code: a few lines written for the check, after the JetBrains source, sorted the names and turned them into colour numbers.

These are the known differences:

**Branch tips with no ref.** JetBrains orders them by an internal number that is not in the input, and this engine orders them by row. If you pass no refs, or a commit with no child has no branch or tag, the lanes can be in another order than in the IDE, and in other colours, because a side lane gets its colour from its place in that order.

**Two parents that are both outside the input.** JetBrains can keep the 2 lines to them in another order. The lines look the same, so you see no difference.

**Ties in the JetBrains order.** JetBrains sorts the parts of a row with a comparison that sometimes has no defined order: two parts tie, or three parts form a cycle. This engine then uses one fixed order, so the columns of that row can differ from the IDE. With long lines cut, it happened in 3 of 10,000 rows (0.03%) of generated histories with many branches, in none of the 83,404 rows of Git's own history, and in none of the 1,531,081 rows of the Linux kernel.

## Random numbers

The core uses none. The loader gives each graph a random hash seed, to stop a prepared repository from making the load slow. No output depends on the seed.

## Benchmark

`node bench/run.ts` loads the history of the Linux kernel in 3 engines: the native build, the WebAssembly file under Node, and a TypeScript baseline that parses the records, builds the edges and orders the lanes, but does not sort the branch tips, pick colours or make rows. The first run downloads about 900 MB. `node bench/run.ts --commits 100000` measures a made-up history and downloads nothing. Run `scripts/check.sh` first, because the benchmark needs its builds.

The table is from commit `555405a`, on an Apple M2 Max with 12 cores. The command names the newest commit to load, so you can load the same history:

```sh
node bench/run.ts --head a79543c10b2022bbe6bc557a4c2f945f3b959e9e
```

The machine was not idle: the load average was 5.9 at the start. Read the CPU times, because the wall times include waiting for a core.

```
Streamed: the input comes in pieces of 1 MiB, and no engine knows its size

CPU time in milliseconds: the best of 5 loads, and the range
               Native Blood    WebAssembly     TypeScript
Parse          212 (to 304)    305 (to 417)    333 (to 432)
Build          29.4 (to 34.4)  39.4 (to 90.2)  41.6 (to 71.8)
Lane order     24.7 (to 27.2)  29.8 (to 54.4)  32.9 (to 193)
Whole load     266 (to 361)    376 (to 562)    427 (to 661)
First load     361             562             524
rows(0, 2000)  1.59 (to 1.65)  2.50 (to 4.79)  none
Too close to compare, because the ranges overlap:
  Parse: WebAssembly and TypeScript
  Build: WebAssembly and TypeScript
  Lane order: WebAssembly and TypeScript
  Whole load: WebAssembly and TypeScript
```

All 3 engines give the same lanes on the 1,531,081 commits. The package has the WebAssembly build, so that is the one your program loads. These are the CPU times of a whole load:

- **Streamed:** native Blood took 0.27 to 0.36 s, WebAssembly 0.38 to 0.56 s and TypeScript 0.43 to 0.66 s. WebAssembly and TypeScript are too close to compare. Native Blood was faster than both in every load.
- **In one piece:** native Blood took 0.25 to 0.31 s, WebAssembly 0.38 to 0.59 s and TypeScript 0.40 to 0.64 s. WebAssembly and TypeScript are again too close to compare, and native Blood was again faster than both in every load.

Packing 2,000 rows in WebAssembly took 2.5 ms of CPU time at best, and 5.0 ms at worst.

A second run right after this one had the same pairs too close to compare for the CPU time of a whole load. Its best streamed loads took 0.30 s in native Blood, 0.40 s in WebAssembly and 0.45 s in TypeScript. The CPU times of the two runs disagree only about the lane order of a streamed load: in the second one, all 3 engines were too close to compare.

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
Repository     555405a46f1308c9a7245331cc9f41ea71fa9827
Load average   5.9 over the last minute, at the start

Streamed: the input comes in pieces of 1 MiB, and no engine knows its size

CPU time in milliseconds: the best of 5 loads, and the range
               Native Blood    WebAssembly     TypeScript
Parse          212 (to 304)    305 (to 417)    333 (to 432)
Build          29.4 (to 34.4)  39.4 (to 90.2)  41.6 (to 71.8)
Lane order     24.7 (to 27.2)  29.8 (to 54.4)  32.9 (to 193)
Whole load     266 (to 361)    376 (to 562)    427 (to 661)
First load     361             562             524
rows(0, 2000)  1.59 (to 1.65)  2.50 (to 4.79)  none
Too close to compare, because the ranges overlap:
  Parse: WebAssembly and TypeScript
  Build: WebAssembly and TypeScript
  Lane order: WebAssembly and TypeScript
  Whole load: WebAssembly and TypeScript

Wall time in milliseconds: the best of 5 loads, and the range
               Native Blood    WebAssembly     TypeScript
Parse          212 (to 308)    305 (to 445)    316 (to 390)
Build          29.4 (to 35.3)  39.4 (to 84.4)  36.0 (to 63.1)
Lane order     24.7 (to 27.6)  29.8 (to 53.2)  28.2 (to 189)
Whole load     266 (to 365)    376 (to 583)    399 (to 625)
First load     365             583             463
rows(0, 2000)  1.58 (to 1.65)  2.50 (to 2.84)  none
Too close to compare, because the ranges overlap:
  Parse: Native Blood and WebAssembly, WebAssembly and TypeScript
  Build: WebAssembly and TypeScript
  Lane order: WebAssembly and TypeScript
  Whole load: WebAssembly and TypeScript

One piece: the whole input at once, so each engine makes its room first

CPU time in milliseconds: the best of 5 loads, and the range
               Native Blood    WebAssembly     TypeScript
Parse          194 (to 248)    301 (to 441)    336 (to 383)
Build          29.6 (to 33.3)  42.6 (to 97.7)  29.9 (to 79.3)
Lane order     24.8 (to 29.5)  30.2 (to 55.8)  27.9 (to 208)
Whole load     248 (to 307)    375 (to 594)    397 (to 641)
First load     307             594             463
rows(0, 2000)  1.55 (to 1.76)  2.51 (to 5.03)  none
Too close to compare, because the ranges overlap:
  Parse: WebAssembly and TypeScript
  Build: Native Blood and TypeScript, WebAssembly and TypeScript
  Lane order: Native Blood and TypeScript, WebAssembly and TypeScript
  Whole load: WebAssembly and TypeScript

Wall time in milliseconds: the best of 5 loads, and the range
               Native Blood    WebAssembly     TypeScript
Parse          194 (to 250)    301 (to 469)    335 (to 369)
Build          29.6 (to 33.4)  42.7 (to 94.8)  30.2 (to 66.4)
Lane order     24.8 (to 36.3)  30.3 (to 53.6)  27.5 (to 227)
Whole load     249 (to 316)    375 (to 618)    394 (to 638)
First load     310             618             423
rows(0, 2000)  1.55 (to 1.85)  2.51 (to 2.96)  none
Too close to compare, because the ranges overlap:
  Parse: WebAssembly and TypeScript
  Build: Native Blood and TypeScript, WebAssembly and TypeScript
  Lane order: all three
  Whole load: WebAssembly and TypeScript

Peak memory of one process, in MB
                     Native Blood  WebAssembly  TypeScript
One load, streamed   314           372          427
One load, one piece  281           477          361
The input alone      149           222          224
The memory of graph.wasm itself grew to: 167 MB streamed, 384 MB one piece.

Cold start of graph.wasm in milliseconds, the best of 5 new processes, and the range
CPU time   compile 4.80 (to 8.80), start 5.39 (to 11.4)
Wall time  compile 0.26 (to 0.50), start 4.80 (to 7.30)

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
  Order          Always Native Blood, then WebAssembly, then TypeScript. Each one makes all its loads of a mode in
                 one process before the next one starts, so other work on the machine can slow one of them more than
                 the others.
  Parse          From the bytes in memory to numbered commits and parents: the hex hashes, the hash table, the times.
                 All three also make the empty graph here. For WebAssembly that is a new instance and its memory, and
                 graph.wasm is already compiled.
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

Everything here ran on macOS on Apple silicon only. The tests, the benchmark and the comparison with JetBrains used a WebAssembly file built with Homebrew Clang 23.1.8. Apple clang 21.0.0 builds a file with other bytes from the same source. The loader tests pass on that file too, and it gives the same rows on the 5 histories in the table under [How close it is to JetBrains](#how-close-it-is-to-jetbrains). The command and a small program ran from the installed package on Node 22.21.1, 24.22.3, 26.13.0 and 26.15.1. The test suite ran on Node 26.15.1 and Bun 1.4.5.

These have not run:

- Linux, Windows and Intel Macs. A workflow for Linux x64 is in `.github/workflows/ci.yml`, and it has not run.
- The install commands under [Get the tools](#get-the-tools). They come from the documentation of each tool and from that workflow. The tools were on the test machine already.
- An Apple clang older than 21, and a Bun other than 1.4.5
- Node 20
- A browser, which includes Firefox, Safari and VS Code for the Web
- A graph that needs more than 2 GiB of memory
- A real terminal with 256 colours. The tests use a simulated one
- The benchmark on a quiet machine

## Licence and credit

Copyright 2026 Hla Htun. The licence is Apache 2.0, in `LICENSE`.

This is a port of the commit graph code of the [IntelliJ Platform](https://github.com/JetBrains/intellij-community), copyright JetBrains s.r.o. and contributors, also under Apache 2.0. The graph builder, the lane order, the row generator, the order of branch names and the colours come from it. So do the test histories in `fixtures/data` and some of the tests. Each ported file starts with the copyright notices of its original files, then their paths and the commit. `NOTICE` has the full credit.

This is not a JetBrains product, and JetBrains does not endorse it.
