import { WasmArray } from './array.js'
import { isTypedArray, isWasmSource, outOfRange, type WasmSource } from './check.js'
import {
  BAD_INPUT,
  HIDDEN_LIMITS,
  MAX_HASH_BYTES,
  REF_INTS,
  SHORTEST_HASH_FIELD,
  SHORTEST_REF_LINE,
  SHOWN_LIMITS,
  ST_COMMITS,
  ST_HASHES,
  ST_HASH_BYTES,
  ST_LEN,
  ST_LINES,
  ST_LINKS,
  type LineLimits,
} from './core.js'
import { Engine, type ArrayPart } from './engine.js'
import { EngineError } from './errors.js'
import { textLines } from './text.js'
import { packagedWasm } from './wasm.js'
import { recommendedWidth } from './width.js'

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

/** Rows `start` up to `end`, without `end`. */
export interface RowRange {
  start: number
  end: number
}

type EdgeList = readonly [rows: bigint, start: ArrayPart, node: ArrayPart, kind: ArrayPart]

/** What a graph and its views read. None of these arrays moves after `finish`. */
interface GraphArrays {
  readonly st: ArrayPart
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
    if (typeof options !== 'object' || options === null) {
      throw outOfRange('The options must be an object', options)
    }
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

  /** A new view with long lines hidden, as in JetBrains. If it throws `TooLarge`, the graph still works. */
  view(): View {
    this.#engine.assertLive()
    return View.make(this.#engine, this.commitCount, this.#arrays)
  }

  /** Gives the memory back. Later calls on the graph or its views throw `EngineFailed`, except another `free`. */
  free(): void {
    this.#engine.drop()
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
    for (const array of [heads, names, refEntries, sorted.output, sorted.scratch, sorted.need, stack]) array.free()
    return {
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

/** The rows of a graph, ready to draw. Make one with `graph.view()`. */
export class View {
  readonly rowCount: number
  readonly #engine: Engine
  readonly #arrays: GraphArrays
  readonly #packed: WasmArray<Int32Array>
  readonly #cells: WasmArray<Int32Array>
  readonly #scratch: WasmArray<Int32Array>
  readonly #need: WasmArray<BigUint64Array>
  #longLinesHidden = true
  #width: number | undefined
  #freed = false

  private constructor(engine: Engine, rowCount: number, arrays: GraphArrays) {
    assertMade(engine, 'Make a View with graph.view().')
    this.rowCount = rowCount
    this.#engine = engine
    this.#arrays = arrays
    this.#packed = new WasmArray(engine, Int32Array)
    this.#cells = new WasmArray(engine, Int32Array)
    this.#scratch = new WasmArray(engine, Int32Array)
    this.#need = new WasmArray(engine, BigUint64Array, 2)
  }

  /** @internal */
  static make(engine: Engine, rowCount: number, arrays: GraphArrays): View {
    return new View(engine, rowCount, arrays)
  }

  /**
   * A width in columns that suits the first 20,000 rows. If it throws `TooLarge`, the view still works.
   * It can be 0 for a graph that is not empty, so draw at least as wide as the rows on screen.
   */
  get recommendedWidth(): number {
    this.#assertOpen()
    this.#width ??= this.#measureWidth()
    return this.#width
  }

  /**
   * A copy of `count` packed rows from row `start`, for `unpackRows`. Rows past the end throw `OutOfRange`.
   * If it throws `TooLarge`, the view still works, so you can ask for fewer rows.
   */
  rows(start: number, count: number): Int32Array {
    return this.pack(start, count).slice()
  }

  /**
   * The packed rows in the engine's memory, where the next call on the view can overwrite or detach them.
   * @internal
   */
  pack(start: number, count: number): Int32Array {
    this.#assertRows(start, count)
    const words = this.#packRows(start, count)
    return this.#packed.values.subarray(0, words)
  }

  /**
   * The text drawing of `count` rows from row `start`, for `textLines`. It starts with the connector lines above row
   * `start`, so the drawings of rows in sequence join.
   * @internal
   */
  draw(start: number, count: number): Int32Array {
    this.#assertRows(start, count)
    const above = start > 0 && count > 0 ? 1 : 0
    return this.drawPacked(this.pack(start - above, count + above), above)
  }

  /**
   * The text drawing of rows that `pack` just returned. With `above` at 1 it leaves out the line of the first row.
   * @internal
   */
  drawPacked(packed: Int32Array, above: 0 | 1): Int32Array {
    if (packed.buffer !== this.#engine.buffer) {
      throw new EngineError('EngineFailed', 'These rows are not in the memory of the engine. Draw what pack returned.')
    }
    const length = this.#engine.callSized(
      'bg_draw_cells',
      { output: this.#cells, scratch: this.#scratch, need: this.#need },
      { ptr: packed.byteOffset, length: packed.length },
      BigInt(packed.length),
      this.#scratch,
      this.#cells,
      this.#need,
    )
    const drawn = this.#cells.values.slice(0, length)
    if (above === 0) return drawn
    const { value: rowAbove } = textLines(drawn).next()
    return drawn.subarray(rowAbove && rowAbove.cells.byteOffset / drawn.BYTES_PER_ELEMENT + rowAbove.cells.length)
  }

  #assertRows(start: number, count: number): void {
    this.#assertOpen()
    assertNumber(start, 'The first row')
    assertNumber(count, 'The number of rows')
    if (!isCount(start) || !isCount(count) || start + count > this.rowCount) {
      const message = `Cannot read ${count} rows from row ${start}. The view has ${this.rowCount} rows.`
      throw new EngineError('OutOfRange', message)
    }
  }

  #packRows(start: number, count: number): number {
    const { edges, layoutIndex, headNodes, headLayout, headColor } = this.#arrays
    const words = this.#engine.callSized(
      'bg_gen_rows',
      { output: this.#packed, scratch: this.#scratch, need: this.#need },
      ...edges,
      layoutIndex,
      BigInt(start),
      BigInt(count),
      ...this.#limits,
      this.#scratch,
      this.#packed,
      this.#need,
    )
    this.#engine.callOrFail('bg_color_rows', this.#packed, BigInt(words), layoutIndex, headNodes, headLayout, headColor)
    return words
  }

  /** The row of a commit number, or undefined for a number that is not one. */
  rowOf(index: number): number | undefined {
    this.#assertOpen()
    assertNumber(index, 'A commit number')
    return isCount(index) && index < this.rowCount ? index : undefined
  }

  /** Hides or shows the middle of long lines, and returns the rows to draw again. */
  setLongLinesHidden(on: boolean): RowRange[] {
    this.#assertOpen()
    if (typeof on !== 'boolean') throw outOfRange('setLongLinesHidden takes true or false', on)
    if (on === this.#longLinesHidden) return []
    this.#longLinesHidden = on
    this.#width = undefined
    return this.rowCount === 0 ? [] : [{ start: 0, end: this.rowCount }]
  }

  /** Gives the memory back to the graph. Later calls on the view throw `EngineFailed`, except another `free`. */
  free(): void {
    if (this.#freed) return
    this.#freed = true
    if (!this.#engine.isLive) return
    for (const array of [this.#packed, this.#cells, this.#scratch, this.#need]) array.free()
  }

  get #limits(): LineLimits {
    return this.#longLinesHidden ? HIDDEN_LIMITS : SHOWN_LIMITS
  }

  #assertOpen(): void {
    this.#engine.assertLive()
    if (this.#freed) throw new EngineError('EngineFailed', 'This view was freed. Call graph.view() for a new one.')
  }

  #measureWidth(): number {
    const widths = new WasmArray(this.#engine, Uint32Array)
    const scratch = new WasmArray(this.#engine, Int32Array)
    try {
      const count = this.#engine.callSized(
        'bg_sample_widths',
        { output: widths, scratch, need: this.#need },
        ...this.#arrays.edges,
        ...this.#limits,
        widths,
        scratch,
        this.#need,
      )
      return recommendedWidth(widths.values.subarray(0, count))
    } finally {
      if (this.#engine.isLive) for (const array of [widths, scratch]) array.free()
    }
  }
}

function randomSeed(): bigint {
  return crypto.getRandomValues(new BigUint64Array(1))[0]!
}

function isCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0
}

function assertNumber(value: number, name: string): void {
  if (typeof value !== 'number') throw outOfRange(`${name} must be a number`, value)
}

/** TypeScript refuses `new` on the classes here, and JavaScript gets this message. */
function assertMade(engine: Engine, advice: string): void {
  if (!(engine instanceof Engine)) throw new EngineError('OutOfRange', advice)
}
