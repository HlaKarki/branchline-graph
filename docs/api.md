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
| `graph.view(options?)` | A view of the whole graph, or of the part that the options keep. It starts with long lines cut. See [Filtered views](#filtered-views) |
| `graph.children(index)` | The numbers of the commits that name a commit as a parent. See [Commit questions](#commit-questions) |
| `graph.containingHeads(index)` | The commit numbers of the branches that contain a commit |
| `graph.reachableFrom(heads)` | A `CommitSet` of the commits that the heads contain |
| `set.size` | The number of commits in a `CommitSet` |
| `set.has(index)` | Whether the set holds a commit number |
| `set.free()` | Gives the memory of the set back |
| `graph.free()` | Gives the memory of the graph, its views and its sets back |
| `view.rowCount` | The number of rows |
| `view.missingCount` | The number of lines in `matching` whose commit the graph does not hold, and 0 with no `matching` |
| `view.recommendedWidth` | A width in columns that suits the first 20,000 rows |
| `view.rows(start, count)` | An `Int32Array` of packed rows for `unpackRows`. It throws `OutOfRange` when `start + count` is more than `rowCount`, which happens sooner in a filtered view |
| `view.rowOf(index)` | The row of a commit number, or `undefined` for a number that is not one and for a commit that the view hides |
| `view.setLongLinesHidden(on)` | Cuts long lines or shows them whole, and returns the row ranges to draw again, each `{ start, end }` without `end` |
| `view.free()` | Gives the memory of the view back |
| `unpackRows(packed)` | An array of `Row`, described below |
| `colorOf(color)` | `[red, green, blue]` for a `color` of a dot or a line, or `null` for the default text colour |

A `Row` has these fields:

| Field | Meaning |
| --- | --- |
| `commit` | The [commit number](#two-numbers-for-one-commit), for `graph.hashOf` |
| `head` | The commit number of a [branch tip](jetbrains.md): the first one, in the order of the lanes, that this commit can be reached from. The commit can be in another lane than that tip, with another colour |
| `dot` | `column`, `color` and `highlighted` of the commit's dot |
| `lines` | An array of `Line`: the parts of lines in this row. A line from one row to the next has a part in both rows |

A `Line` has these fields:

| Field | Meaning |
| --- | --- |
| `column` | Its column in this row |
| `direction` | `'down'` for a part that goes to the next row, `'up'` for one that goes to the row above |
| `otherColumn` | Its column in that other row |
| `style` | `'solid'` or `'dashed'`. Only a view with `matching` has [dashed lines](#filtered-views). The type also allows `'dotted'`, which no view gives |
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
| `OutOfRange` | An argument has the wrong type or is outside its range, or a line of `matching` is not a commit hash, and then `line` has its number | Call again with a valid argument |
| `EngineFailed` | `graph.wasm` cannot be read or started, the engine stopped, or you called something after `free` or `finish` | Read the message. If the engine stopped, load the graph again |

The calls of a filtered view and the commit questions throw these:

| Call | `OutOfRange` when | Also |
| --- | --- | --- |
| `graph.view(options)` | The options or one of them has the wrong type, a head is not a commit number of this graph, or a line of `matching` is not a hash | `TooLarge` |
| `graph.children(index)` and `graph.containingHeads(index)` | `index` is not a commit number of this graph | `TooLarge` |
| `graph.reachableFrom(heads)` | `heads` is not an array of commit numbers of this graph | `TooLarge` |
| `set.has(index)` | `index` is not a number. A number that is no commit gives `false` | |

After `graph.free()`, or `set.free()` for a set, they throw `EngineFailed`. `set.size` stays readable.

A commit with a broken date does not stop the load. If its commit time is missing or too large, it gets the time 0. Nothing in this version reads the time, so the graph looks the same.

## Filtered views

A filtered view shows part of the history, as the filters of the WebStorm Git log do. Pass options to `view`:

| Option | What the view shows |
| --- | --- |
| `heads` | The commits that these commit numbers contain, the heads included |
| `matching` | The commits in a list, such as the result of a search. It takes the bytes of `git log --no-show-signature --format=%H` |
| `firstParent` | With `true`, only the first parent of each commit is followed, so the commits that merges brought in are hidden |

The options combine. With `heads` and `firstParent`, the walk along first parents starts at the heads. `matching` then keeps only the commits that it names. Leave an option out to get no filter from it. An empty `heads` or `matching` gives a view of 0 rows.

With `firstParent` and no `heads`, the walk starts at every branch and every commit with no child, so a merged branch that a ref still names keeps its commits. If the first parent of a commit is not in the input, `firstParent` follows the next parent that is.

The lines of `matching` can name commits that the graph does not hold, for example when the search ran after the log. The view shows the others, and `view.missingCount` says how many lines it left out.

A commit keeps its colour and its `head` when a filter turns on, because both come from the whole history. A dashed line joins a commit to an older one that it comes from through hidden commits. Only `matching` makes dashed lines, and not every such pair of commits gets one.

A filtered view takes memory of its own, so free it when you are done. Making one reads the whole graph, however few rows it keeps.

This program draws the commits of one author. `GIT_DIR` tells Git where your clone of git/git is, as above:

```js
import { spawn } from 'node:child_process'
import { buffer } from 'node:stream/consumers'
import { Graph, unpackRows } from 'branchline-graph'

const gitLog = (...flags) => spawn('git', ['log', '--no-show-signature', ...flags, 'v2.48.0']).stdout

const loader = Graph.begin()
for await (const bytes of gitLog('--date-order', '--format=%H %ct %P')) loader.push(bytes)
const graph = loader.finish()

const matching = await buffer(gitLog('--format=%H', '--author=brian m. carlson'))
const view = graph.view({ matching })
console.log(view.rowCount, 'of', graph.commitCount, 'commits are by this author')
for (const { commit, dot, lines } of unpackRows(view.rows(0, 4))) {
  const down = lines.filter((line) => line.direction === 'down')
  const moves = down.map((line) => `${line.style} ${line.column} to ${line.otherColumn}`)
  console.log('row', view.rowOf(commit), 'commit', commit, graph.hashOf(commit).slice(0, 7), 'column', dot.column, 'lines', moves)
}
view.free()
graph.free()
```

It prints:

```
866 of 75848 commits are by this author
row 0 commit 482 639cd8d column 0 lines [ 'solid 0 to 0' ]
row 1 commit 483 e8b3bcf column 0 lines [ 'dashed 0 to 0' ]
row 2 commit 486 0ffb5a6 column 1 lines [ 'dashed 0 to 0', 'dashed 1 to 2' ]
row 3 commit 568 ac112fd column 1 lines [ 'dashed 0 to 0', 'solid 1 to 1', 'dashed 2 to 2' ]
```

## Two numbers for one commit

A filtered view gives each commit two numbers.

The commit number is the position of the commit in the log. `row.commit`, `row.head`, `graph.indexOf`, `graph.hashOf`, the `heads` option, `children`, `containingHeads`, `reachableFrom` and `has` all use it.

The view row is the position of the commit on screen in one view. `view.rows(start, count)` and the ranges of `setLongLinesHidden` use it. `view.rowOf` takes a commit number and returns a view row.

In a view with no filter the two are equal.

A commit number belongs to one graph. After you load the history again, the same number can name another commit. So keep hashes across a reload, look up each one with `graph.indexOf`, and leave out those that give `undefined`.

## Commit questions

`graph.children(index)` gives the commits that name a commit as a parent, ascending.

`graph.containingHeads(index)` gives the commits of the branches that contain a commit, ascending, and a branch at that commit counts. A branch is a ref of HEAD, a local branch or a remote branch, and a tag does not count. A commit with several branches comes once. `origin/HEAD` does not count, and the `HEAD` of any other remote does. The branches come from the refs that you pass to `finish`.

`graph.reachableFrom(heads)` gives a `CommitSet` of the commits that the heads contain, the heads included. `set.size` is how many, and `set.has(index)` asks about one. A set takes a byte of memory per commit until you call `set.free()`.

`containingHeads` and `reachableFrom` read the whole graph on every call, so do not call them once per row. To mark the rows of a branch, make one set and ask it with `has`. The benchmark has [their times on the Linux kernel](benchmark.md#filtered-views-and-commit-questions). `children` reads only the commit's own parents and children, so you can call it for each row.

This program asks about one commit of Git:

```js
import { execFileSync, spawn } from 'node:child_process'
import { Graph } from 'branchline-graph'

const commitOf = (tag) => execFileSync('git', ['rev-parse', `${tag}^{commit}`], { encoding: 'utf8' }).trim()

const git = spawn('git', ['log', '--date-order', '--no-show-signature', '--format=%H %ct %P', 'v2.48.0'])
const loader = Graph.begin()
for await (const bytes of git.stdout) loader.push(bytes)

// Two made-up branches. For the branches of your clone, pass the output of git for-each-ref.
const branches = { next: 'v2.48.0', old: 'v2.47.0' }
const refs = Object.entries(branches).map(([name, tag]) => `${commitOf(tag)} refs/heads/${name}\n`)
const graph = loader.finish(new TextEncoder().encode(refs.join('')))

const names = new Map(Object.entries(branches).map(([name, tag]) => [graph.indexOf(commitOf(tag)), name]))
const fix = graph.indexOf(commitOf('v2.47.1'))
console.log('v2.47.1 is in the branches', graph.containingHeads(fix).map((head) => names.get(head)))
console.log('it has', graph.children(fix).length, 'children')

const released = graph.reachableFrom([graph.indexOf(commitOf('v2.47.0'))])
console.log(released.size, 'commits are in v2.47.0, and has(v2.47.1) is', released.has(fix))
released.free()
graph.free()
```

It prints:

```
v2.47.1 is in the branches [ 'next' ]
it has 9 children
75031 commits are in v2.47.0, and has(v2.47.1) is false
```

## Random numbers

The core uses none. The loader gives each graph a random hash seed, to stop a prepared repository from making the load slow. No output depends on the seed.
