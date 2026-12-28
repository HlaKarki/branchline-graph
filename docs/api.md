# The library

This program prints the first 4 rows of the history of Git 2.48.0. Save it as `graph.mjs` in a project that has the package:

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
| `head` | The row of a [branch tip](jetbrains.md): the first one, in the order of the lanes, that this commit can be reached from. The commit can be in another lane than that tip, with another colour |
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

## Random numbers

The core uses none. The loader gives each graph a random hash seed, to stop a prepared repository from making the load slow. No output depends on the seed.
