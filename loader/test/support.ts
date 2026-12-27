import { readFileSync } from 'node:fs'
import { WasmArray } from '../src/array.js'
import type { LineLimits } from '../src/core.js'
import { Engine } from '../src/engine.js'
import { EngineError } from '../src/errors.js'

// Starting a process takes seconds on a busy machine.
export const TIME_LIMIT = 60_000
// Only the direct child is stopped, so a shell line has to exec the command.
export const LIMIT = { timeout: TIME_LIMIT, killSignal: 'SIGKILL' } as const

export const wasm = new WebAssembly.Module(readFileSync(new URL('../graph.wasm', import.meta.url)))

export function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

/** Repeats every field but the second one 40 times, which turns a letter into a hash. */
export function widen(text: string): string {
  return text.replace(/^(\w+)( \S+)?(.*)$/gm, (_, first: string, second = '', rest: string) => {
    return first.repeat(40) + second + rest.replace(/\w+/g, (field) => field.repeat(40))
  })
}

export function errorOf(run: () => unknown): EngineError {
  try {
    run()
  } catch (error) {
    if (error instanceof EngineError) return error
    throw error
  }
  throw new Error('Expected an EngineError, and nothing was thrown.')
}

export function checksum(values: Int32Array): number {
  return values.reduce((sum, value) => (Math.imul(sum, 31) + value) | 0, 0)
}

export interface Edges {
  start: number[]
  node: number[]
  kind: number[]
}

/** Runs the core on an edge list, which can hold the edge kinds that no commit log makes. */
export class CoreDriver {
  readonly engine = Engine.create(wasm, 2 ** 30)
  readonly #n: bigint
  readonly #edges: WasmArray[]

  constructor(edges: Edges) {
    this.#n = BigInt(edges.start.length - 1)
    this.#edges = [
      this.#array(edges.start, Uint32Array),
      this.#array(edges.node, Int32Array),
      this.#array(edges.kind, Uint8Array),
    ]
  }

  widths(limits: LineLimits): Uint32Array {
    const widths = new WasmArray(this.engine, Uint32Array)
    const scratch = new WasmArray(this.engine, Int32Array)
    const need = new WasmArray(this.engine, BigUint64Array, 2)
    const sized = { output: widths, scratch, need }
    const args = [this.#n, ...this.#edges, ...limits, widths, scratch, need]
    const count = this.engine.callSized('bg_sample_widths', sized, ...args)
    return widths.values.slice(0, count)
  }

  rows(lanes: number[], limits: LineLimits): Int32Array {
    const layout = this.#array(lanes, Uint32Array)
    const packed = new WasmArray(this.engine, Int32Array)
    const scratch = new WasmArray(this.engine, Int32Array)
    const need = new WasmArray(this.engine, BigUint64Array, 2)
    const sized = { output: packed, scratch, need }
    const args = [this.#n, ...this.#edges, layout, 0n, this.#n, ...limits, scratch, packed, need]
    const count = this.engine.callSized('bg_gen_rows', sized, ...args)
    return packed.values.slice(0, count)
  }

  #array(values: number[], type: Uint32ArrayConstructor | Int32ArrayConstructor | Uint8ArrayConstructor): WasmArray {
    const array = new WasmArray<Uint32Array | Int32Array | Uint8Array>(this.engine, type, values.length)
    array.values.set(values)
    return array
  }
}
