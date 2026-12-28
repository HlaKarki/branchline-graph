import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { BenchError, TimeLimit, runChild } from './child.ts'
import type { FilterRun } from './filters.ts'
import { linuxRecords, madeUpRecords, openCache, repoRecords, type Records } from './history.ts'
import type { Load } from './loads.ts'
import { readMachine } from './machine.ts'
import {
  LABELS,
  MODES,
  MODE_LABELS,
  MODE_NAMES,
  ROWS,
  findDisagreement,
  forEachEngine,
  forEachMode,
  type EngineName,
  type ModeName,
} from './results.ts'
import { report, type Measured } from './report.ts'
import type { EngineRun, StartRun } from './worker.ts'

const HELP = `Usage: node bench/run.ts [options]

Measures the native engine, the WebAssembly engine and a TypeScript baseline on one git history,
first with the input in pieces and then with all of it at once.
Then it times the filtered views and commit questions of the WebAssembly engine, which have no comparison.
Without --repo or --commits it clones the commits of the Linux kernel once, about 900 MB.

  --repo <path>              Measure the history of a local repository, which stays as it is
  --head <commit>            Start from this commit, not from HEAD, to measure the same history again later
  --commits <n>              Measure a made-up history of n commits, and download nothing
  --cache <folder>           Keep the clone and the records here, not in bench/.cache
  --timeout <seconds>        Stop after this time, 3600 seconds by default. The clone does not count
  --clone-timeout <seconds>  Stop the clone after this time, 7200 seconds by default
  --help                     Show this text
`

const LOADS = 5
const HASH_SEED = 1
const root = join(import.meta.dirname, '..')
const native = join(root, 'build', 'branchline-graph')
const worker = join(import.meta.dirname, 'worker.ts')

interface Options {
  repo: string | undefined
  head: string
  commits: number | undefined
  cache: string
  seconds: number
  cloneSeconds: number
}

function readOptions(): Options | undefined {
  const text = { type: 'string' } as const
  const times = { timeout: text, 'clone-timeout': text }
  const { values } = parseFlags({ repo: text, head: text, commits: text, cache: text, ...times, help: { type: 'boolean' } } as const)
  if (values.help) return undefined
  if (values.repo !== undefined && values.commits !== undefined) {
    throw new BenchError('Use --repo or --commits, not both.', 2)
  }
  if (values.head !== undefined && values.commits !== undefined) {
    throw new BenchError('--head needs a real history, so leave out --commits.', 2)
  }
  return {
    repo: values.repo,
    head: values.head ?? 'HEAD',
    commits: values.commits === undefined ? undefined : readCount('--commits', values.commits),
    cache: values.cache ?? join(import.meta.dirname, '.cache'),
    seconds: readCount('--timeout', values.timeout ?? '3600'),
    cloneSeconds: readCount('--clone-timeout', values['clone-timeout'] ?? '7200'),
  }
}

function parseFlags<const T extends NonNullable<Parameters<typeof parseArgs>[0]>['options']>(options: T) {
  try {
    return parseArgs({ options })
  } catch (error) {
    throw new BenchError((error as Error).message.split('\n')[0]!, 2)
  }
}

function readCount(flag: string, value: string): number {
  const count = Number(value)
  if (!/^\d+$/.test(value) || count < 1 || !Number.isSafeInteger(count)) {
    throw new BenchError(`${flag} takes a whole number from 1, not "${value}".`, 2)
  }
  return count
}

function checkBuilds(): void {
  const builds = [native, join(root, 'loader', 'graph.wasm'), join(root, 'loader', 'dist', 'index.js')]
  if (builds.every((path) => existsSync(path))) return
  throw new BenchError('Build the engines first. Run: scripts/check.sh')
}

async function findRecords({ repo, head, commits, cache, cloneSeconds }: Options, limit: TimeLimit): Promise<Records> {
  const folder = openCache(cache)
  if (commits !== undefined) return madeUpRecords(commits, folder)
  if (repo !== undefined) return repoRecords(repo, head, folder, limit)
  return linuxRecords(head, folder, limit, cloneSeconds)
}

function measure({ path }: Records, limit: TimeLimit): Measured {
  const runNode = <T>(name: string, ...args: string[]): T =>
    JSON.parse(runChild(name, process.execPath, ['--expose-gc', worker, ...args], { limit }))
  const runEngine = (engine: EngineName, loads: number, mode: ModeName): EngineRun => {
    const args = [path, loads, HASH_SEED, MODES[mode]].map(String)
    if (engine !== 'native') return runNode(LABELS[engine], engine, ...args)
    return JSON.parse(runChild(LABELS.native, native, ['bench', ...args, String(ROWS)], { limit }))
  }

  const timed = forEachMode((mode) =>
    forEachEngine((engine) => {
      console.error(`Measuring ${LABELS[engine]}, ${MODE_LABELS[mode].toLowerCase()}.`)
      return runEngine(engine, LOADS, mode).loads
    }),
  )
  const starts = Array.from({ length: LOADS }, () => runNode<StartRun>('graph.wasm', 'start'))
  const once = forEachMode((mode) => forEachEngine((engine) => runEngine(engine, 1, mode)))
  // No load: what the program and its input take on their own.
  const idle = forEachEngine((engine) => runEngine(engine, 0, 'whole'))
  console.error('Measuring the filtered views and commit questions of WebAssembly.')
  const filters = runNode<FilterRun>('graph.wasm filters', 'filters', path, String(LOADS), String(HASH_SEED))
  return { timed, starts, once, idle, filters }
}

/** Every load of every mode, because the way the input arrives must change no answer. */
function answersOf({ timed, once }: Measured): Record<EngineName, Load[]> {
  return forEachEngine((engine) => MODE_NAMES.flatMap((mode) => [...timed[mode][engine], ...once[mode][engine].loads]))
}

async function main(): Promise<void> {
  const options = readOptions()
  if (!options) {
    process.stdout.write(HELP)
    return
  }
  checkBuilds()
  const limit = new TimeLimit(options.seconds)
  const records = await findRecords(options, limit)
  const machine = readMachine(root, limit)
  const measured = measure(records, limit)
  const disagreement = findDisagreement(answersOf(measured))
  if (disagreement) throw new BenchError(disagreement)
  process.stdout.write(report(records, machine, measured))
}

function stopWith(error: unknown): void {
  console.error(error instanceof Error ? error.message.split('\n')[0] : String(error))
  process.exitCode = error instanceof BenchError ? error.exitCode : 1
}

// A reader such as head can close the pipe early, and it has what it wants.
process.stdout.on('error', (error) => {
  if (!('code' in error) || error.code !== 'EPIPE') stopWith(error)
})

try {
  await main()
} catch (error) {
  stopWith(error)
}
