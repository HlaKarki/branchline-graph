import { MATCHING_STEP, type FilterRun } from './filters.ts'
import type { Records } from './history.ts'
import type { Load, Time } from './loads.ts'
import type { Machine } from './machine.ts'
import {
  ENGINES,
  LABELS,
  MODES,
  MODE_LABELS,
  MODE_NAMES,
  ROWS,
  summarize,
  tooClose,
  type ByEngine,
  type ByMode,
  type Summary,
} from './results.ts'
import type { EngineRun, StartRun } from './worker.ts'

export interface Measured {
  /** The loads of one process per engine and mode, in order. */
  timed: ByMode<ByEngine<Load[]>>
  /** One new process each. */
  starts: StartRun[]
  /** A process that loads once. */
  once: ByMode<ByEngine<EngineRun>>
  /** A process that reads the records and stops. */
  idle: ByEngine<EngineRun>
  filters: FilterRun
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
}

const HEADINGS: ByMode<string> = {
  streamed: `${MODE_LABELS.streamed}: the input comes in pieces of ${MODES.streamed / 2 ** 20} MiB, and no engine knows its size`,
  whole: `${MODE_LABELS.whole}: the whole input at once, so each engine makes its room first`,
}

const notesOn = (rowsLabel: string, rows: number): string => `What the numbers include
Compare the engines inside one mode only. The two modes give them different work.
  ${MODE_LABELS.streamed}       As from a pipe. All three copy each piece into a buffer, and keep the start of a line there until the
                 rest comes. All three start with a small hash table and small arrays. They build a bigger table when it
                 gets too full, and move an array to a bigger one when it has no more room. Native Blood also writes
                 zeros to the new room in its arrays.
  ${MODE_LABELS.whole}      All three make each array once, with room for the most hashes that the bytes can hold, so no array
                 grows. Native Blood and WebAssembly size the hash table the same way. TypeScript sizes it for lines of
                 the usual length, and builds a bigger one when that was too small. WebAssembly copies the whole input
                 into its memory first, and the other two read it in place.
  Order          Always ${ENGINES.map((engine) => LABELS[engine]).join(', then ')}. Each one makes all its loads of a mode in
                 one process before the next one starts, so other work on the machine can slow one of them more than
                 the others.
  Parse          From the bytes in memory to numbered commits and parents: the hex hashes, the hash table, the times.
                 All three also make the empty graph here. For WebAssembly that is a new instance and its memory, and
                 graph.wasm is already compiled.
  Build          Repeated parents, missing parents and the sorted list of edges.
  Lane order     The branch tips and the lane number of each commit. The two engines also sort the tips and pick a
                 colour for each one, and TypeScript does neither. No engine gets branch names.
  Whole load     Parse, build and lane order together.
  ${rowsLabel.padEnd(13)}  The first ${rows} rows, packed for drawing, on a view that has drawn them once before.
                 WebAssembly also copies them out. TypeScript draws no rows.
  First load     The first whole load of each process. In Node it includes compiling the hot code.
  CPU time       The time that all threads of the process ran. Wall time also counts waiting for a free core.
  Peak memory    The most memory the system gave the process, as the system reports it. All three hold the whole input
                 in both modes. Node itself is in two of them, so compare each one with the row for its input alone.
  Cold start     Compile is new WebAssembly.Module with the bytes of graph.wasm in memory. Start makes the instance, its
                 memory and an empty graph. V8 compiles most functions at their first call, which is in the first load.
  Branches       The history has no refs, so the graph of this part gets a branch on the commits 10%, 20% and so on up
                 to 90% of the way down the log. view({ heads }) and reachableFrom(heads) take those commits as heads.
                 containingHeads asks which branches contain the last commit of the log.
  matching       Every ${MATCHING_STEP}th commit of the log, from the newest, as the output of git log --format=%H.
  Filtered       One new process makes and frees each view or answer, one call after another. The times do not
                 include loading the graph, and nothing is drawn.
`

export function report(records: Records, machine: Machine, measured: Measured): string {
  const answer = measured.timed.streamed.native[0]!
  const rows = Math.min(ROWS, answer.commits)
  const rowsLabel = `rows(0, ${rows})`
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
    ['Builds', machine.builds],
    ['Repository', machine.commit],
    ['Load average', `${machine.load.toFixed(1)} over the last minute, at the start`],
  ]
  return [
    align(facts),
    ...(machine.load < machine.cores ? [] : [busyNote(machine)]),
    ...MODE_NAMES.flatMap((mode) => [
      `${HEADINGS[mode]}\n`,
      timeTable('CPU time', 'cpuNs', measured.timed[mode], rowsLabel),
      timeTable('Wall time', 'wallNs', measured.timed[mode], rowsLabel),
    ]),
    memoryTable(measured),
    startLine(measured.starts),
    filterTable(measured.filters),
    notesOn(rowsLabel, rows),
  ].join('\n')
}

function timeTable(title: string, clock: Clock, timed: ByEngine<Load[]>, rowsLabel: string): string {
  const rows: Cells[] = [['', ...ENGINES.map((engine) => LABELS[engine])]]
  const close: string[] = []
  const stages: typeof STAGES = { ...STAGES, [rowsLabel]: (load) => [load.rows] }
  for (const [stage, pick] of Object.entries(stages)) {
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
  const peaks = (runs: ByEngine<EngineRun>): string[] =>
    ENGINES.map((engine) => {
      const { peakBytes } = runs[engine]
      return peakBytes === null ? 'unknown' : `${Math.round(peakBytes / MB)}`
    })
  const rows: Cells[] = [
    ['', ...ENGINES.map((engine) => LABELS[engine])],
    ...MODE_NAMES.map((mode): Cells => [`One load, ${MODE_LABELS[mode].toLowerCase()}`, ...peaks(once[mode])]),
    ['The input alone', ...peaks(idle)],
  ]
  const grown = MODE_NAMES.map((mode) => {
    const wasmBytes = once[mode].wasm.loads[0]?.wasmBytes ?? 0
    return `${Math.round(wasmBytes / MB)} MB ${MODE_LABELS[mode].toLowerCase()}`
  })
  return `Peak memory of one process, in MB\n${align(rows)}The memory of graph.wasm itself grew to: ${grown.join(', ')}.\n`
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

function filterTable({ stages }: FilterRun): string {
  const calls = stages[0]!.times.length
  const rows: Cells[] = [['', 'Answer', 'CPU time', 'Wall time']]
  for (const { call, unit, answer, times } of stages) {
    const text = (clock: Clock): string => rangeText(summarize(times.map((time) => time[clock])))
    rows.push([call, `${answer.toLocaleString('en-US')} ${unit}`, text('cpuNs'), text('wallNs')])
  }
  const heading = 'Filtered views and commit questions, in WebAssembly only'
  const warning =
    'The native command and the TypeScript baseline have neither, so these times have no comparison.\n' +
    `Times are in milliseconds: the best of ${calls} calls, and the range`
  return `${heading}\n${warning}\n${align(rows)}`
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
