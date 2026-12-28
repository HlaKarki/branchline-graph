# Benchmark

`node bench/run.ts` loads the history of the Linux kernel in 3 engines: the native build, the WebAssembly file under Node, and a TypeScript baseline that parses the records, builds the edges and orders the lanes, but does not sort the branch tips, pick colours or make rows. The first run downloads about 900 MB. `node bench/run.ts --commits 100000` measures a made-up history and downloads nothing. Run `scripts/check.sh` first, because the benchmark needs its builds. After the loads, it times the [filtered views and commit questions](#filtered-views-and-commit-questions) of the WebAssembly engine.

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

## Filtered views and commit questions

The TypeScript baseline and the native command have no filters and answer no questions about commits, so these times have no comparison. They say how long a call takes in WebAssembly, and nothing about how fast another engine would be.

They come from a later run than the table above, on the same history and the same Mac, at commit `2f92986`. The load average was 8.5 at its start. That run was busier: its best streamed loads took 0.30 s in native Blood, 0.41 s in WebAssembly and 0.44 s in TypeScript. So the load times on this page are still those of the earlier run.

| Call | Answer | Best CPU time | Worst CPU time |
| --- | --- | --- | --- |
| `view({ heads })` | 1,355,523 rows | 66.9 ms | 116 ms |
| `view({ matching })` | 76,555 rows | 71.0 ms | 98.9 ms |
| `view({ firstParent: true })` | 78,548 rows | 47.8 ms | 58.5 ms |
| `containingHeads` | 9 branches | 14.5 ms | 25.2 ms |
| `reachableFrom` | 1,355,523 commits | 13.7 ms | 14.1 ms |

Each call ran 5 times on one loaded graph, one after another in one process. The times do not include loading the graph, and nothing is drawn.

The history comes with no refs, so this part chooses its own heads, the same ones in every run:

- A branch points at each of the commits 10%, 20% and so on up to 90% of the way down the log. `view({ heads })` and `reachableFrom` take those 9 commits as heads.
- `matching` holds every 20th commit of the log, from the newest, 76,555 in all.
- `firstParent` has no `heads`, so it starts from the 9 branches and from every commit with no child.
- `containingHeads` asks which of the 9 branches contain the last commit of the log.
