import { ArrayGroup, WasmArray } from './array.js'
import { assertNumber, assertOptions, isCount, isTypedArray, isWasmSource, outOfRange, type WasmSource } from './check.js'
import {
  BAD_INPUT,
  MAX_HASH_BYTES,
  REF_INTS,
  SHORTEST_HASH_FIELD,
  SHORTEST_REF_LINE,
  ST_COMMITS,
  ST_HASHES,
  ST_HASH_BYTES,
  ST_LEN,
  ST_LINES,
  ST_LINKS,
} from './core.js'
import { assertMade, Engine, type ArrayPart } from './engine.js'
import { EngineError } from './errors.js'
import { buildFilter, CommitSet, filterOf, headsOf, type ViewOptions } from './filter.js'
import { View } from './view.js'
import { packagedWasm } from './wasm.js'

export interface BeginOptions {
  /** The bytes of graph.wasm or its compiled module. Node reads the file in the package when you leave this out. */
  wasm?: WasmSource
  /** The most memory the graph can take, 2 GiB by default. */
  maxBytes?: number
  /**
   * A number of 64 bits that places the hashes in a hash table. It changes no result.
   * Leave it out, because the random one it gets by default stops a made-up repository from making the load slow.
   */
  hashSeed?: bigint
  /**
   * The most bytes to parse at once. The benchmark raises it to measure a whole input in one piece.
   * @internal
   */
  pieceBytes?: number
}

export type EdgeList = readonly [rows: bigint, start: ArrayPart, node: ArrayPart, kind: ArrayPart]

/** What a graph and its views read. None of these arrays moves after `finish`. */
export interface GraphArrays {
  readonly st: WasmArray<BigUint64Array>
  readonly keys: ArrayPart
  readonly hashSeed: bigint
  readonly table: ArrayPart
  readonly nodeOfHash: WasmArray<Int32Array>
  readonly hashOfRow: WasmArray<Uint32Array>
  readonly edges: EdgeList
  readonly layoutIndex: ArrayPart
  readonly headNodes: ArrayPart
  readonly headLayout: ArrayPart
  readonly headColor: ArrayPart
  /** The commit of each branch ref. */
  readonly branchRows: ArrayPart
  /** The commits that a walk of the whole graph starts from: each one with a branch ref or with no child. */
  readonly walkedHeads: ArrayPart
}

const DEFAULT_MAX_BYTES = 2 * 1024 ** 3
const LARGEST_SEED = 2n ** 64n - 1n

const LINE_END = 10
// Arrays are sized for the worst case of the bytes parsed at once, so a big push goes in pieces.
const PIECE_BYTES = 1024 ** 2

const HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

/** The commit graph of one repository. Make one with `Graph.begin`. */
export class Graph {
  readonly commitCount: number
  readonly #engine: Engine
  readonly #arrays: GraphArrays
  readonly #hashText: WasmArray<Uint8Array>

  private constructor(engine: Engine, commitCount: number, arrays: GraphArrays) {
    assertMade(engine, 'Make a Graph with Graph.begin.')
    this.commitCount = commitCount
    this.#engine = engine
    this.#arrays = arrays
    this.#hashText = new WasmArray(engine, Uint8Array, 2 * MAX_HASH_BYTES)
  }

  /** @internal */
  static make(engine: Engine, commitCount: number, arrays: GraphArrays): Graph {
    return new Graph(engine, commitCount, arrays)
  }

  /** Starts a graph. `root` is a number for the repository, and this version accepts it but does not use it. */
  static begin(root = 0, options: BeginOptions = {}): GraphLoader {
    if (!isCount(root)) {
      throw outOfRange('The repository number must be 0 or a positive integer', root)
    }
    assertOptions(options)
    const { wasm, maxBytes = DEFAULT_MAX_BYTES, hashSeed = randomSeed(), pieceBytes = PIECE_BYTES } = options
    if (wasm !== undefined && !isWasmSource(wasm)) {
      throw outOfRange('The wasm option takes the bytes of graph.wasm or its compiled module', wasm)
    }
    if (typeof maxBytes !== 'number' || !(maxBytes >= 0)) {
      throw outOfRange('maxBytes must be a number from 0', maxBytes)
    }
    if (typeof hashSeed !== 'bigint' || hashSeed < 0n || hashSeed > LARGEST_SEED) {
      throw outOfRange(`hashSeed must be a bigint from 0 to ${LARGEST_SEED}`, hashSeed)
    }
    if (pieceBytes !== Infinity && (!isCount(pieceBytes) || pieceBytes === 0)) {
      throw outOfRange('pieceBytes must be a positive integer or Infinity', pieceBytes)
    }
    return GraphLoader.make(Engine.create(wasm ?? packagedWasm(), maxBytes), hashSeed, pieceBytes)
  }

  /** The commit number of a full lowercase hash, or undefined for any other string and for a commit that is not loaded. */
  indexOf(hash: string): number | undefined {
    this.#engine.assertLive()
    if (typeof hash !== 'string') throw outOfRange('indexOf takes a hash as a string', hash)
    if (!HASH.test(hash)) return undefined
    this.#hashText.values.set(Uint8Array.from(hash, (char) => char.charCodeAt(0)))
    const { st, keys, hashSeed, table, nodeOfHash } = this.#arrays
    const id = this.#engine.call('bg_find_hash', this.#hashText.first(hash.length), st, keys, hashSeed, table)
    if (id === BAD_INPUT) return undefined
    const row = nodeOfHash.values[this.#engine.orFail('bg_find_hash', id)]
    return row !== undefined && row >= 0 ? row : undefined
  }

  /** The hash of a commit number, or undefined for a number that is not one. */
  hashOf(index: number): string | undefined {
    this.#engine.assertLive()
    assertNumber(index, 'A commit number')
    if (!isCount(index) || index >= this.commitCount) return undefined
    const { st, keys, hashOfRow } = this.#arrays
    const id = BigInt(hashOfRow.values[index]!)
    const length = this.#engine.callOrFail('bg_write_hash', id, st, keys, this.#hashText)
    return String.fromCharCode(...this.#hashText.values.subarray(0, length))
  }

  /**
   * A new view with long lines hidden, as in JetBrains. It shows the whole graph, or the part that the options
   * keep. With `heads` and `firstParent`, the walk along first parents starts at the heads. `matching` then keeps
   * only the commits that it names. If it throws `TooLarge` or `OutOfRange`, the graph still works.
   */
  view(options: ViewOptions = {}): View {
    this.#engine.assertLive()
    const filter = filterOf(options, this.commitCount)
    const owned = new ArrayGroup(this.#engine)
    try {
      const { edges, layoutIndex } = this.#arrays
      const arrays = filter
        ? buildFilter(this.#engine, this.#arrays, filter, owned)
        : { rowCount: this.commitCount, edges, layoutOfRow: layoutIndex, missingCount: 0 }
      return View.make(this.#engine, this.#arrays, arrays, owned)
    } catch (error) {
      owned.free()
      throw error
    }
  }

  /** The commit numbers of the commits that name this commit as a parent, ascending. */
  children(index: number): number[] {
    this.#assertCommit('children', index)
    const temporary = new ArrayGroup(this.#engine)
    try {
      const sized = {
        output: temporary.make(Uint32Array),
        scratch: temporary.make(Uint32Array),
        need: temporary.make(BigUint64Array, 1),
      }
      const { edges } = this.#arrays
      const count = this.#engine.callSized('bg_children', sized, ...edges, BigInt(index), sized.output, sized.need)
      return Array.from(sized.output.values.subarray(0, count))
    } finally {
      temporary.free()
    }
  }

  /**
   * The commit numbers of the branches that contain this commit, ascending. A branch counts when it is HEAD,
   * local or remote, and a tag does not count.
   */
  containingHeads(index: number): number[] {
    this.#assertCommit('containingHeads', index)
    const temporary = new ArrayGroup(this.#engine)
    try {
      const { edges, branchRows } = this.#arrays
      const seen = temporary.make(Uint8Array, this.commitCount)
      const out = temporary.make(Uint32Array, branchRows.length)
      const count = this.#engine.callOrFail('bg_containing_heads', ...edges, branchRows, BigInt(index), seen, out)
      return Array.from(out.values.subarray(0, count))
    } finally {
      temporary.free()
    }
  }

  /** The commits that the heads contain, the heads included. It takes a byte of memory per commit until you free it. */
  reachableFrom(heads: readonly number[]): CommitSet {
    this.#engine.assertLive()
    return CommitSet.reachableFrom(this.#engine, this.#arrays, headsOf(heads, this.commitCount))
  }

  /**
   * Gives the memory back. Later calls on the graph, its views or its sets throw `EngineFailed`, except another
   * `free`.
   */
  free(): void {
    this.#engine.drop()
  }

  #assertCommit(call: string, index: number): void {
    this.#engine.assertLive()
    if (!isCount(index) || index >= this.commitCount) {
      throw outOfRange(`${call} takes a commit number of this graph`, index)
    }
  }
}

/**
 * Takes the output of `git log` and builds a graph from it. Make one with `Graph.begin`.
 * Any error it throws ends the loader, except the `OutOfRange` for an argument of the wrong type.
 */
export class GraphLoader {
  readonly #engine: Engine
  readonly #hashSeed: bigint
  readonly #pieceBytes: number
  readonly #st: WasmArray<BigUint64Array>
  readonly #keys: WasmArray<Uint8Array>
  readonly #table: WasmArray<Uint32Array>
  readonly #nodeOfHash: WasmArray<Int32Array>
  readonly #hashOfRow: WasmArray<Uint32Array>
  readonly #time: WasmArray<BigInt64Array>
  readonly #parentStart: WasmArray<Uint32Array>
  readonly #parents: WasmArray<Int32Array>
  readonly #input: WasmArray<Uint8Array>
  #waiting = 0
  #finished = false

  private constructor(engine: Engine, hashSeed: bigint, pieceBytes: number) {
    assertMade(engine, 'Make a GraphLoader with Graph.begin.')
    this.#engine = engine
    this.#hashSeed = hashSeed
    this.#pieceBytes = pieceBytes
    this.#st = new WasmArray(engine, BigUint64Array, ST_LEN)
    this.#st.values.fill(0n)
    this.#keys = new WasmArray(engine, Uint8Array)
    this.#table = new WasmArray(engine, Uint32Array)
    this.#nodeOfHash = new WasmArray(engine, Int32Array)
    this.#hashOfRow = new WasmArray(engine, Uint32Array)
    this.#time = new WasmArray(engine, BigInt64Array)
    this.#parentStart = new WasmArray(engine, Uint32Array)
    this.#parents = new WasmArray(engine, Int32Array)
    this.#input = new WasmArray(engine, Uint8Array)
  }

  /** @internal */
  static make(engine: Engine, hashSeed: bigint, pieceBytes: number): GraphLoader {
    return new GraphLoader(engine, hashSeed, pieceBytes)
  }

  /**
   * Adds the next bytes of `git log --date-order --no-show-signature --format='%H %ct %P'`, cut anywhere.
   * A line that it cannot use throws `BadRecord`.
   */
  push(bytes: Uint8Array): void {
    this.#assertOpen()
    if (!isTypedArray(bytes, 'Uint8Array')) throw outOfRange('push takes the bytes of the log as a Uint8Array', bytes)
    this.#stopOnError(() => {
      const size = this.#pieceBytes
      for (let at = 0; at < bytes.length; at += size) this.#take(bytes.subarray(at, at + size))
    })
  }

  /**
   * Builds the graph and ends the loader. `refs` holds one `<hash> <full ref name>` per line.
   * For a tag, give the hash of the commit it points at. A ref with the hash of a tag object is ignored.
   */
  finish(refs: Uint8Array = new Uint8Array(0)): Graph {
    this.#assertOpen()
    if (!isTypedArray(refs, 'Uint8Array')) throw outOfRange('finish takes the bytes of the refs as a Uint8Array', refs)
    return this.#stopOnError(() => {
      this.#parse(this.#waiting)
      this.#input.free()
      const graph = this.#build(refs)
      this.#finished = true
      return graph
    })
  }

  #assertOpen(): void {
    if (this.#finished) {
      throw new EngineError('EngineFailed', 'This loader has made its graph. Call Graph.begin to load another one.')
    }
    this.#engine.assertLive()
  }

  #stopOnError<T>(run: () => T): T {
    try {
      return run()
    } catch (error) {
      this.#engine.drop()
      throw error
    }
  }

  #take(piece: Uint8Array): void {
    const start = this.#waiting
    const end = start + piece.length
    this.#input.reserve(end, start)
    this.#input.values.set(piece, start)
    this.#waiting = end
    const lastLineEnd = piece.lastIndexOf(LINE_END)
    if (lastLineEnd === -1) return
    const whole = start + lastLineEnd + 1
    this.#parse(whole)
    this.#input.values.copyWithin(0, whole, end)
    this.#waiting = end - whole
  }

  #parse(length: number): void {
    this.#makeRoom(Math.floor(length / SHORTEST_HASH_FIELD) + 1)
    const added = this.#engine.call(
      'bg_parse_chunk',
      this.#input.first(length),
      this.#st,
      this.#keys,
      this.#hashSeed,
      this.#table,
      this.#nodeOfHash,
      this.#hashOfRow,
      this.#time,
      this.#parentStart,
      this.#parents,
    )
    if (added === BAD_INPUT) {
      const line = this.#count(ST_LINES)
      const message =
        `Line ${line} is not a commit record, repeats a commit, or lists a commit below its parent. ` +
        'Expected: <hash> <commit time> <parent hashes>, in the order of git log --date-order'
      throw new EngineError('BadRecord', message, { line })
    }
    this.#engine.orFail('bg_parse_chunk', added)
  }

  /** `parse_chunk` cannot run twice on the same bytes, so this makes room for the most hashes that they can hold. */
  #makeRoom(added: number): void {
    const commits = this.#count(ST_COMMITS)
    const hashes = this.#count(ST_HASHES)
    const links = this.#count(ST_LINKS)
    const hashBytes = this.#count(ST_HASH_BYTES)
    this.#keys.reserve((hashes + added) * (hashBytes || MAX_HASH_BYTES), hashes * hashBytes)
    this.#nodeOfHash.reserve(hashes + added, hashes)
    this.#hashOfRow.reserve(commits + added, commits)
    this.#time.reserve(commits + added, commits)
    this.#parentStart.reserve(commits + added + 1, commits && commits + 1)
    this.#parents.reserve(links + added, links)

    let slots = Math.max(this.#table.length, 1)
    while (slots < 2 * (hashes + added)) slots *= 2
    if (slots === this.#table.length) return
    this.#table.reserve(slots)
    this.#engine.callOrFail('bg_rehash', this.#keys, this.#st, this.#hashSeed, this.#table)
  }

  #build(refs: Uint8Array): Graph {
    const commits = this.#count(ST_COMMITS)
    const edges = this.#buildEdges(commits)
    const lanes = this.#buildLanes(commits, edges, refs)
    return Graph.make(this.#engine, commits, {
      st: this.#st,
      keys: this.#keys,
      hashSeed: this.#hashSeed,
      table: this.#table,
      nodeOfHash: this.#nodeOfHash,
      hashOfRow: this.#hashOfRow,
      edges,
      ...lanes,
    })
  }

  #buildEdges(commits: number): EdgeList {
    const engine = this.#engine
    const parents = [this.#parentStart, this.#parents] as const
    const notLoaded = new WasmArray(engine, Uint32Array, this.#count(ST_HASHES) - commits)
    engine.callOrFail('bg_resolve_parents', this.#st, this.#nodeOfHash, ...parents, notLoaded)
    const entries = engine.callOrFail('bg_count_edges', this.#st, ...parents)
    const start = new WasmArray(engine, Uint32Array, commits + 1)
    const node = new WasmArray(engine, Int32Array, entries)
    const kind = new WasmArray(engine, Uint8Array, entries)
    engine.callOrFail('bg_build_graph', this.#st, ...parents, start, node, kind)
    for (const array of [notLoaded, this.#time, ...parents]) array.free()
    return [BigInt(commits), start, node, kind]
  }

  #buildLanes(commits: number, edges: EdgeList, refs: Uint8Array) {
    const engine = this.#engine
    const heads = new WasmArray(engine, Uint32Array, commits)
    const headCount = engine.callOrFail('bg_find_heads', ...edges, heads)

    const names = new WasmArray(engine, Uint8Array, refs.length)
    names.values.set(refs)
    const refEntries = new WasmArray(engine, Uint32Array, Math.floor((refs.length + 1) / SHORTEST_REF_LINE) * REF_INTS)
    const refCount = this.#parseRefs(names, refEntries)
    const sorted = {
      output: new WasmArray(engine, Uint32Array),
      scratch: new WasmArray(engine, Uint32Array),
      need: new WasmArray(engine, BigUint64Array, 2),
    }
    const walked = engine.callSized(
      'bg_order_heads',
      sorted,
      names,
      refEntries,
      BigInt(refCount),
      heads.first(headCount),
      sorted.output,
      sorted.scratch,
      sorted.need,
    )

    const branches = new WasmArray(engine, Uint32Array, refCount)
    const branchCount = engine.callOrFail('bg_list_branches', refEntries, BigInt(refCount), branches)

    const layoutIndex = new WasmArray(engine, Uint32Array, commits)
    const headNodes = new WasmArray(engine, Uint32Array, walked)
    const headLayout = new WasmArray(engine, Uint32Array, walked)
    const stack = new WasmArray(engine, Uint32Array, commits)
    const important = engine.callOrFail(
      'bg_build_layout',
      ...edges,
      sorted.output.first(walked),
      layoutIndex,
      headNodes,
      headLayout,
      stack,
    )
    const headColor = new WasmArray(engine, Int32Array, important)
    engine.callOrFail('bg_color_heads', names, refEntries, BigInt(refCount), headNodes.first(important), headColor)
    for (const array of [heads, names, refEntries, sorted.scratch, sorted.need, stack]) array.free()
    return {
      branchRows: branches.first(branchCount),
      walkedHeads: sorted.output.first(walked),
      layoutIndex,
      headNodes: headNodes.first(important),
      headLayout: headLayout.first(important),
      headColor,
    }
  }

  #parseRefs(names: ArrayPart, refEntries: ArrayPart): number {
    const kept = this.#engine.call(
      'bg_parse_refs',
      names,
      this.#st,
      this.#keys,
      this.#hashSeed,
      this.#table,
      this.#nodeOfHash,
      refEntries,
    )
    if (kept === BAD_INPUT) {
      const line = this.#count(ST_LINES)
      throw new EngineError('BadRef', `Line ${line} of the refs is not a ref. Expected: <hash> <full ref name>`, { line })
    }
    return this.#engine.orFail('bg_parse_refs', kept)
  }

  #count(slot: number): number {
    return Number(this.#st.values[slot])
  }
}

function randomSeed(): bigint {
  return crypto.getRandomValues(new BigUint64Array(1))[0]!
}
