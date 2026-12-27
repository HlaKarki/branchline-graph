import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { BenchError, TimeLimit, runChild } from './child.ts'
import { linuxRecords, madeUpRecords, openCache, repoRecords, type Records } from './history.ts'
import { readMachine } from './machine.ts'
import { ENGINES, LABELS, ROWS, findDisagreement, type EngineName } from './results.ts'
import { report, type Measured } from './report.ts'
import type { EngineRun, StartRun } from './worker.ts'

const HELP = `Usage: node bench/run.ts [options]

Measures the native engine, the WebAssembly engine and a TypeScript baseline on one git history.
Without --repo or --commits it clones the commits of the Linux kernel once, about 900 MB.

  --repo <path>        Measure the history of a local repository, which stays as it is
  --head <commit>      Start from this commit, not from HEAD, to measure the same history again later
  --commits <n>        Measure a made-up history of n commits, and download nothing
  --cache <folder>     Keep the clone and the records here, not in bench/.cache
  --timeout <seconds>  Stop after this time, 3600 seconds by default. The clone does not count
  --help               Show this text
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
}

function readOptions(): Options | undefined {
  const text = { type: 'string' } as const
  const { values } = parseFlags({ repo: text, head: text, commits: text, cache: text, timeout: text, help: { type: 'boolean' } } as const)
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

async function findRecords({ repo, head, commits, cache }: Options, limit: TimeLimit): Promise<Records> {
  const folder = openCache(cache)
  if (commits !== undefined) return madeUpRecords(commits, folder)
  if (repo !== undefined) return repoRecords(repo, head, folder, limit)
  return linuxRecords(head, folder, limit)
}

function measure({ path }: Records, limit: TimeLimit): Measured {
  const runNode = <T>(name: string, ...args: string[]): T =>
    JSON.parse(runChild(name, process.execPath, ['--expose-gc', worker, ...args], { limit }))
  const runEngine = (engine: EngineName, loads: number): EngineRun => {
    const args = [path, String(loads), String(HASH_SEED)]
    if (engine !== 'native') return runNode(LABELS[engine], engine, ...args)
    return JSON.parse(runChild(LABELS.native, native, ['bench', ...args, String(ROWS)], { limit }))
  }
  const forEach = <T>(run: (engine: EngineName) => T) =>
    Object.fromEntries(ENGINES.map((engine) => [engine, run(engine)])) as Record<EngineName, T>

  const timed = forEach((engine) => {
    console.error(`Measuring ${LABELS[engine]}.`)
    return runEngine(engine, LOADS).loads
  })
  const starts = Array.from({ length: LOADS }, () => runNode<StartRun>('graph.wasm', 'start'))
  return {
    timed,
    starts,
    once: forEach((engine) => runEngine(engine, 1)),
    // No load: what the program and its input take on their own.
    idle: forEach((engine) => runEngine(engine, 0)),
  }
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
  const answers = Object.fromEntries(ENGINES.map((engine) => [engine, [...measured.timed[engine], ...measured.once[engine].loads]]))
  const disagreement = findDisagreement(answers as Record<EngineName, EngineRun['loads']>)
  if (disagreement) throw new BenchError(disagreement)
  process.stdout.write(report(records, machine, measured))
}

try {
  await main()
} catch (error) {
  console.error(error instanceof Error ? error.message.split('\n')[0] : String(error))
  process.exitCode = error instanceof BenchError ? error.exitCode : 1
}
