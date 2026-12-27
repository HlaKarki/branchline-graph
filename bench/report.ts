import type { Records } from './history.ts'
import type { Load, Time } from './loads.ts'
import type { Machine } from './machine.ts'
import { ENGINES, LABELS, ROWS, summarize, tooClose, type EngineName, type Summary } from './results.ts'
import type { EngineRun, StartRun } from './worker.ts'

export interface Measured {
  /** The loads of one process per engine, in order. */
  timed: Record<EngineName, Load[]>
  /** One new process each. */
  starts: StartRun[]
  /** A process that loads once. */
  once: Record<EngineName, EngineRun>
  /** A process that reads the records and stops. */
  idle: Record<EngineName, EngineRun>
}

type Clock = keyof Time
type Cells = readonly [label: string, ...cells: string[]]

const MB = 1e6
const PAIRS = [[0, 1], [0, 2], [1, 2]] as const
const STAGES: Record<string, (load: Load) => (Time | undefined)[]> = {
  Parse: ({ parse }) => [parse],
  Build: ({ build }) => [build],
  'Lane order': ({ lanes }) => [lanes],
  'Whole load': ({ parse, build, lanes }) => [parse, build, lanes],
  [`rows(0, ${ROWS})`]: ({ rows }) => [rows],
}

const NOTES = `What the numbers include
  Parse          From the bytes in memory to numbered commits and parents: the hex hashes, the hash table, the times.
                 The two engines take the bytes in pieces of 1 MiB, and WebAssembly also copies each piece into its
                 memory. The baseline takes them all at once, so it can size its arrays first.
  Build          Repeated parents, missing parents and the sorted list of edges.
  Lane order     The branch tips and the lane number of each commit. No engine gets branch names.
  rows(0, ${ROWS})  The first ${ROWS} rows, packed for drawing, on a view that has drawn them once before.
                 WebAssembly also copies them out. The baseline draws no rows.
  First load     The first whole load of each process. In Node it includes compiling the hot code.
  CPU time       The time that all threads of the process ran. Wall time also counts waiting for a free core.
  Peak memory    The most memory the system gave the process, as the system reports it. All three hold the whole
                 input. Node itself is in two of them, so compare each one with the row for its input alone.
  Cold start     Compile is new WebAssembly.Module with the bytes of graph.wasm in memory. Start makes the instance, its
                 memory and an empty graph. V8 compiles most functions at their first call, which is in the first load.
`

export function report(records: Records, machine: Machine, measured: Measured): string {
  const answer = measured.timed.native[0]!
  const count = (value: number): string => value.toLocaleString('en-US')
  const facts: Cells[] = [
    ['History', records.source],
    ['Head commit', records.head],
    ['Commits', count(answer.commits)],
    ['Edges', count(answer.edges)],
    ['Lane checksum', String(answer.checksum)],
    ['Records', `${count(records.bytes)} bytes, SHA-256 ${records.sha256}`],
    ['Processor', `${machine.processor}, ${machine.cores} cores`],
    ['Memory', `${Math.round(machine.memoryBytes / 2 ** 30)} GiB`],
    ['System', machine.system],
    ['Versions', machine.versions],
    ['Repository', machine.commit],
    ['Load average', `${machine.load.toFixed(1)} over the last minute, at the start`],
  ]
  return [
    align(facts),
    timeTable('CPU time', 'cpuNs', measured.timed),
    timeTable('Wall time', 'wallNs', measured.timed),
    ...(machine.load < machine.cores ? [] : [busyNote(machine)]),
    memoryTable(measured),
    startLine(measured.starts),
    NOTES,
  ].join('\n')
}

function timeTable(title: string, clock: Clock, timed: Measured['timed']): string {
  const rows: Cells[] = [['', ...ENGINES.map((engine) => LABELS[engine])]]
  const close: string[] = []
  for (const [stage, pick] of Object.entries(STAGES)) {
    const summaries = ENGINES.map((engine) => summaryOf(timed[engine].map(pick), clock))
    rows.push([stage, ...summaries.map((summary) => (summary ? rangeText(summary) : 'none'))])
    if (stage === 'Whole load') rows.push(['First load', ...summaries.map((summary) => milliseconds(summary!.first))])
    const pairs = PAIRS.filter(([i, j]) => summaries[i] && summaries[j] && tooClose(summaries[i], summaries[j]))
    const names = pairs.map(([i, j]) => `${LABELS[ENGINES[i]!]} and ${LABELS[ENGINES[j]!]}`)
    if (names.length > 0) close.push(`  ${stage}: ${names.length === PAIRS.length ? 'all three' : names.join(', ')}`)
  }
  const loads = timed.native.length
  const heading = `${title} in milliseconds: the best of ${loads} loads, and the range`
  if (close.length === 0) return `${heading}\n${align(rows)}`
  return `${heading}\n${align(rows)}Too close to compare, because the ranges overlap:\n${close.join('\n')}\n`
}

function summaryOf(loads: (Time | undefined)[][], clock: Clock): Summary | undefined {
  const times = loads.map((stages) => stages.reduce((sum, time) => sum + (time?.[clock] ?? NaN), 0))
  return times.some(Number.isNaN) ? undefined : summarize(times)
}

function busyNote({ load, cores }: Machine): string {
  return `The load average was ${load.toFixed(1)} on ${cores} cores, so each process often waited for a core. Read the CPU times, not the wall times.\n`
}

function memoryTable({ once, idle }: Measured): string {
  const peaks = (runs: Record<EngineName, EngineRun>): string[] =>
    ENGINES.map((engine) => {
      const { peakBytes } = runs[engine]
      return peakBytes === null ? 'unknown' : `${Math.round(peakBytes / MB)}`
    })
  const wasmBytes = once.wasm.loads[0]?.wasmBytes ?? 0
  const rows: Cells[] = [
    ['', ...ENGINES.map((engine) => LABELS[engine])],
    ['One load', ...peaks(once)],
    ['The input alone', ...peaks(idle)],
  ]
  return `Peak memory of one process, in MB\n${align(rows)}The memory of graph.wasm itself grew to ${Math.round(wasmBytes / MB)} MB.\n`
}

function startLine(starts: StartRun[]): string {
  const text = (clock: Clock): string => {
    const compile = summarize(starts.map((run) => run.compile[clock]))
    const start = summarize(starts.map((run) => run.start[clock]))
    return `compile ${rangeText(compile)}, start ${rangeText(start)}`
  }
  const heading = `Cold start of graph.wasm in milliseconds, the best of ${starts.length} new processes, and the range`
  return `${heading}\n${align([['CPU time', text('cpuNs')], ['Wall time', text('wallNs')]])}`
}

function rangeText({ best, worst }: Summary): string {
  return `${milliseconds(best)} (to ${milliseconds(worst)})`
}

function milliseconds(ns: number): string {
  const value = ns / 1e6
  return value.toFixed(value < 10 ? 2 : value < 100 ? 1 : 0)
}

function align(rows: Cells[]): string {
  const widths: number[] = []
  for (const row of rows) for (const [i, cell] of row.entries()) widths[i] = Math.max(widths[i] ?? 0, cell.length)
  return rows.map((row) => `${row.map((cell, i) => cell.padEnd(widths[i]!)).join('  ').trimEnd()}\n`).join('')
}
