import { ArrayGroup, type WasmArray } from './array.js'
import { assertNumber, assertOptions, isCount, isTypedArray, outOfRange } from './check.js'
import { BAD_INPUT, MARK_MATCHED, MARK_REACHED, ST_LINES } from './core.js'
import { assertMade, type ArrayPart, type Engine } from './engine.js'
import { EngineError } from './errors.js'
import type { GraphArrays } from './graph.js'
import type { ViewArrays } from './view.js'

export interface ViewOptions {
  /** Commit numbers. Shows only the commits that these commits contain. */
  heads?: readonly number[]
  /** The output of git log --no-show-signature --format=%H. Shows only these commits, joined by dashed lines. */
  matching?: Uint8Array
  /** Follows one parent of each commit, the first that is loaded. With no heads it starts from every branch and tip. */
  firstParent?: boolean
}

export interface Filter {
  readonly heads: Uint32Array | undefined
  readonly matching: Uint8Array | undefined
  readonly firstParent: boolean
}

/** The checked options, or undefined for options that show the whole graph. */
export function filterOf(options: ViewOptions, commitCount: number): Filter | undefined {
  assertOptions(options)
  const { heads, matching, firstParent = false } = options
  const checked = heads === undefined ? undefined : headsOf(heads, commitCount)
  if (matching !== undefined && !isTypedArray(matching, 'Uint8Array')) {
    throw outOfRange('matching takes the output of git log --format=%H as a Uint8Array', matching)
  }
  if (typeof firstParent !== 'boolean') throw outOfRange('firstParent takes true or false', firstParent)
  if (!checked && !matching && !firstParent) return undefined
  return { heads: checked, matching, firstParent }
}

export function headsOf(heads: readonly number[], commitCount: number): Uint32Array {
  if (!Array.isArray(heads)) throw outOfRange('heads takes an array of commit numbers', heads)
  return Uint32Array.from(heads, (head) => {
    if (isCount(head) && head < commitCount) return head
    throw outOfRange('A head must be a commit number of this graph', head)
  })
}

/** The rows and the edge list of a filtered view, in arrays that `kept` frees. */
export function buildFilter(engine: Engine, graph: GraphArrays, filter: Filter, kept: ArrayGroup): ViewArrays {
  const temporary = new ArrayGroup(engine)
  try {
    const commits = Number(graph.edges[0])
    const firstParent = temporary.make(Int32Array, filter.firstParent ? commits : 0)
    if (filter.firstParent) engine.callOrFail('bg_first_parents', ...graph.edges, firstParent)
    const marks = temporary.make(Uint8Array, commits)
    marks.values.fill(0)

    let mask = 0
    let heads: ArrayPart | undefined = filter.firstParent ? graph.walkedHeads : undefined
    if (filter.heads) heads = copied(temporary.make(Uint32Array, filter.heads.length), filter.heads)
    if (heads) {
      engine.callOrFail('bg_mark_reachable', ...graph.edges, firstParent, heads, marks)
      mask |= MARK_REACHED
    }
    let missingCount = 0
    if (filter.matching) {
      missingCount = markMatching(engine, graph, temporary, filter.matching, marks)
      mask |= MARK_MATCHED
    }

    const rowOfNode = kept.make(Int32Array, commits)
    const rows = engine.callOrFail('bg_number_rows', marks, mask, rowOfNode)
    const nodeOfRow = kept.make(Uint32Array, rows)
    const layoutOfRow = kept.make(Uint32Array, rows)
    engine.callOrFail('bg_fill_rows', rowOfNode, graph.layoutIndex, nodeOfRow, layoutOfRow)

    // Heads and first parent show every parent that they follow, so only `matching` needs dashed lines.
    const linkUp = temporary.make(Int32Array, filter.matching ? rows : 0)
    const linkDown = temporary.make(Int32Array, filter.matching ? rows : 0)
    if (filter.matching) {
      const numbers = temporary.make(Int32Array, commits)
      engine.callOrFail('bg_link_hidden', ...graph.edges, firstParent, rowOfNode, numbers, linkUp, linkDown)
    }
    const shown = [...graph.edges, firstParent, rowOfNode, nodeOfRow, linkUp, linkDown] as const
    const entries = engine.callOrFail('bg_count_view_edges', ...shown)
    const start = kept.make(Uint32Array, rows + 1)
    const node = kept.make(Int32Array, entries)
    const kind = kept.make(Uint8Array, entries)
    engine.callOrFail('bg_build_view', ...shown, start, node, kind)

    const edges = [BigInt(rows), start, node, kind] as const
    return { rowCount: rows, edges, layoutOfRow, nodeOfRow, rowOfNode, missingCount }
  } finally {
    temporary.free()
  }
}

/** A set of commits of one graph. Make one with `graph.reachableFrom()`. */
export class CommitSet {
  readonly size: number
  readonly #engine: Engine
  readonly #marks: WasmArray<Uint8Array>
  readonly #owned: ArrayGroup
  #freed = false

  private constructor(engine: Engine, size: number, marks: WasmArray<Uint8Array>, owned: ArrayGroup) {
    assertMade(engine, 'Make a CommitSet with graph.reachableFrom().')
    this.size = size
    this.#engine = engine
    this.#marks = marks
    this.#owned = owned
  }

  /** @internal */
  static reachableFrom(engine: Engine, graph: GraphArrays, heads: Uint32Array): CommitSet {
    const owned = new ArrayGroup(engine)
    const temporary = new ArrayGroup(engine)
    try {
      const marks = owned.make(Uint8Array, Number(graph.edges[0]))
      marks.values.fill(0)
      const everyParent = temporary.make(Int32Array)
      const copy = copied(temporary.make(Uint32Array, heads.length), heads)
      const size = engine.callOrFail('bg_mark_reachable', ...graph.edges, everyParent, copy, marks)
      return new CommitSet(engine, size, marks, owned)
    } catch (error) {
      owned.free()
      throw error
    } finally {
      temporary.free()
    }
  }

  /** Whether the set holds a commit number. It is false for a number that is not one. */
  has(index: number): boolean {
    this.#engine.assertLive()
    if (this.#freed) {
      throw new EngineError('EngineFailed', 'This set was freed. Call graph.reachableFrom() for a new one.')
    }
    assertNumber(index, 'A commit number')
    return isCount(index) && ((this.#marks.values[index] ?? 0) & MARK_REACHED) !== 0
  }

  /** Gives the memory back to the graph. A later `has` throws `EngineFailed`. */
  free(): void {
    if (this.#freed) return
    this.#freed = true
    this.#owned.free()
  }
}

function copied<T extends Uint8Array | Uint32Array>(array: WasmArray<T>, from: T): WasmArray<T> {
  array.values.set(from)
  return array
}

/** Marks the commits that `matching` names, and returns how many of its lines name none. */
function markMatching(
  engine: Engine,
  graph: GraphArrays,
  temporary: ArrayGroup,
  matching: Uint8Array,
  marks: ArrayPart,
): number {
  const hashes = copied(temporary.make(Uint8Array, matching.length), matching)
  const { st, keys, hashSeed, table, nodeOfHash } = graph
  const missing = engine.call('bg_mark_matching', hashes, st, keys, hashSeed, table, nodeOfHash, marks)
  if (missing !== BAD_INPUT) return engine.orFail('bg_mark_matching', missing)
  const line = Number(st.values[ST_LINES])
  const message =
    `Line ${line} of matching is not a commit hash. ` + 'Write it with: git log --no-show-signature --format=%H'
  throw new EngineError('OutOfRange', message, { line })
}
