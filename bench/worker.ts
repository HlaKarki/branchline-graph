import { readFileSync } from 'node:fs'
import { loadBaseline, loadWasm, now, between, type Load, type Time } from './loads.ts'
import { Graph } from '../loader/dist/index.js'

/** What an engine process prints. The native command prints the same fields. */
export interface EngineRun {
  loads: (Load & { wasmBytes?: number })[]
  /** The most memory the process ever held, or null where the system does not say. */
  peakBytes: number | null
}

export interface StartRun {
  compile: Time
  start: Time
}

const LOADERS: Record<string, typeof loadBaseline> = { wasm: loadWasm, baseline: loadBaseline }

function runLoads(engine: string, path: string, count: number, seed: number, pieceBytes: number): EngineRun {
  const load = LOADERS[engine]
  if (!load) throw new Error(`There is no engine ${engine}.`)
  const bytes = readFileSync(path)
  const loads: Load[] = []
  for (let i = 0; i < count; i++) {
    // The garbage of one load must not slow the next one down.
    globalThis.gc?.()
    loads.push(load(bytes, seed, pieceBytes))
  }
  return { loads, peakBytes: process.resourceUsage().maxRSS * 1024 }
}

/** V8 keeps the code of a module it compiled before in the same process, so each measurement needs a new process. */
function runStart(): StartRun {
  const bytes = readFileSync(new URL('../loader/graph.wasm', import.meta.url))
  const began = now()
  const wasm = new WebAssembly.Module(bytes)
  const compiled = now()
  Graph.begin(0, { wasm })
  return { compile: between(began, compiled), start: between(compiled, now()) }
}

const [task = '', path = '', ...numbers] = process.argv.slice(2)
const [count = 0, seed = 0, pieceBytes = 0] = numbers.map(Number)
try {
  console.log(JSON.stringify(task === 'start' ? runStart() : runLoads(task, path, count, seed, pieceBytes)))
} catch (error) {
  console.error(error instanceof Error ? error.message.split('\n')[0] : String(error))
  process.exitCode = 1
}
