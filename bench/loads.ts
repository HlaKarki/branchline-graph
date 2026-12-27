import { Engine, type ArrayPart } from '../loader/dist/engine.js'
import { Graph } from '../loader/dist/index.js'
import { packagedWasm } from '../loader/dist/wasm.js'
import { buildEdges, findHeads, orderLanes, parse } from './baseline.ts'
import { ROWS } from './results.ts'

/** What every engine must agree on. */
export interface Answer {
  commits: number
  /** A line between two commits counts at both ends, and a line to a commit that is not loaded counts once. */
  edges: number
  /** The sum of lane number times row number, counted from 1, modulo 2^32. */
  checksum: number
}

export interface Time {
  wallNs: number
  /** All threads of the process, so the garbage collector and the compilers of Node are in it. */
  cpuNs: number
}

export interface Load extends Answer {
  parse: Time
  build: Time
  lanes: Time
  /** The second `rows(0, ROWS)` on a new view. The baseline draws no rows. */
  rows?: Time
}

// `bg_build_layout` takes the lanes after 4 edge arguments and the sorted heads.
const LANES_ARGUMENT = 5

export function loadBaseline(bytes: Uint8Array, seed: number): Load {
  const started = now()
  const commits = parse(bytes, seed)
  const parsed = now()
  const edges = buildEdges(commits)
  const built = now()
  const lanes = orderLanes(edges, findHeads(edges))
  const ended = now()
  return {
    parse: between(started, parsed),
    build: between(parsed, built),
    lanes: between(built, ended),
    commits: commits.count,
    edges: edges.node.length,
    checksum: checksumOf(lanes),
  }
}

/** Loads through the package, and reads the clocks between the calls it makes to graph.wasm. */
export function loadWasm(bytes: Uint8Array, seed: number): Load & { wasmBytes: number } {
  const wasm = packagedWasm()
  let built = now()
  let edges = 0
  let wasmBytes = 0
  let readLanes = (): Uint32Array => {
    throw new Error('The loader never called bg_build_layout.')
  }
  const call = Engine.prototype.call
  Engine.prototype.call = function (name, ...args) {
    if (name === 'bg_find_heads') built = now()
    const result = call.call(this, name, ...args)
    if (name === 'bg_count_edges') edges = result
    if (name === 'bg_build_layout') {
      const lanes = args[LANES_ARGUMENT] as ArrayPart
      readLanes = () => new Uint32Array(this.buffer, lanes.ptr, lanes.length)
      wasmBytes = this.buffer.byteLength
    }
    return result
  }
  try {
    const loader = Graph.begin(0, { wasm, hashSeed: BigInt(seed) })
    const started = now()
    loader.push(bytes)
    const parsed = now()
    const graph = loader.finish()
    const ended = now()
    const checksum = checksumOf(readLanes())

    const view = graph.view()
    const count = Math.min(ROWS, view.rowCount)
    view.rows(0, count)
    const rowsStarted = now()
    view.rows(0, count)
    const rowsEnded = now()
    return {
      parse: between(started, parsed),
      build: between(parsed, built),
      lanes: between(built, ended),
      rows: between(rowsStarted, rowsEnded),
      commits: graph.commitCount,
      edges,
      checksum,
      wasmBytes,
    }
  } finally {
    Engine.prototype.call = call
  }
}

export function now(): Time {
  const { user, system } = process.cpuUsage()
  return { wallNs: performance.now() * 1e6, cpuNs: (user + system) * 1e3 }
}

export function between(start: Time, end: Time): Time {
  return { wallNs: Math.round(end.wallNs - start.wallNs), cpuNs: end.cpuNs - start.cpuNs }
}

function checksumOf(lanes: Int32Array | Uint32Array): number {
  let sum = 0
  for (let row = 0; row < lanes.length; row++) sum = (sum + Math.imul(lanes[row]!, row + 1)) >>> 0
  return sum
}
