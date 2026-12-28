import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LIMIT, TIME_LIMIT } from './support.js'

setDefaultTimeout(2 * TIME_LIMIT)

const script = fileURLToPath(new URL('../../bench/run.ts', import.meta.url))
// The benchmark stops its own children after this time, so none outlives the limit of a test.
const INNER_LIMIT = ['--timeout', String((TIME_LIMIT * 0.75) / 1000)]
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't',
}

const STAGES = ['Parse', 'Build', 'Lane order', 'Whole load', 'First load']

let folder: string
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'branchline-graph-bench-'))
})
afterAll(() => rm(folder, { recursive: true }))

async function run(cmd: string[], extra: Record<string, string> = {}) {
  const child = Bun.spawn(cmd, { ...LIMIT, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', env: { ...env, ...extra } })
  const [out, err] = await Promise.all([child.stdout, child.stderr].map((stream) => new Response(stream).text()))
  return { code: await child.exited, out: out!, err: err! }
}

/** A PATH where `name` is a program that sleeps for longer than the test waits. */
async function pathWithSlow(name: string): Promise<string> {
  const bin = join(folder, `slow-${name}`)
  await mkdir(bin)
  await writeFile(join(bin, name), '#!/bin/sh\nexec sleep 50\n')
  await chmod(join(bin, name), 0o755)
  return bin + delimiter + process.env['PATH']
}

const bench = (...args: string[]) => run(['node', script, '--cache', join(folder, 'cache'), ...INNER_LIMIT, ...args])

test('measures a made-up history, and the three engines agree', async () => {
  const { code, out, err } = await bench('--commits', '3000')
  expect({ code, err: code === 0 ? '' : err }).toEqual({ code: 0, err: '' })
  for (const text of ['Native Blood', 'WebAssembly', 'TypeScript', 'rows(0, 2000)', 'Load average', 'Peak memory']) {
    expect(out).toContain(text)
  }
  const [numbers = '', notes = ''] = out.split('What the numbers include\n')
  const shared = ['CPU time', 'Peak memory', 'Cold start', 'Streamed', 'One piece']
  for (const name of [...shared, ...STAGES, 'rows(0, 2000)']) {
    expect(numbers).toContain(name)
    expect(notes).toContain(`  ${name}  `)
  }
  expect(notes).toContain('  Order  ')
  expect(numbers).toContain('Filtered views and commit questions, in WebAssembly only')
  expect(numbers).toContain('so these times have no comparison')
  expect(numbers).toMatch(/^view\(\{ matching \}\) +150 rows +\d/m)
  for (const call of ['view({ heads })', 'view({ firstParent: true })', 'containingHeads(oldest)', 'reachableFrom(heads)']) {
    expect(numbers).toContain(`\n${call}  `)
  }
  for (const name of ['Branches', 'matching']) expect(notes).toContain(`  ${name}  `)
  const measuring = [...err.matchAll(/^Measuring (.+), (?:streamed|one piece)\.$/gm)].map(([, engine]) => engine)
  expect(measuring).toEqual([...measuring.slice(0, 3), ...measuring.slice(0, 3)])
  expect(notes).toContain(measuring.slice(0, 3).join(', then '))
  // Each stage has a CPU time and a wall time in each of the 2 modes.
  const [, streamed = '', whole = ''] = numbers.split(/^(?:Streamed|One piece): /m)
  for (const mode of [streamed, whole]) {
    const names = mode.split('\n').map((line) => /^(.+?) {2,}\d/.exec(line)?.[1])
    for (const name of [...STAGES, 'rows(0, 2000)']) expect(names.filter((each) => each === name)).toHaveLength(2)
  }
  expect(out).toMatch(/^Builds +Native Blood --release, WebAssembly --opt 2$/m)
  expect(out).toMatch(/^Commits +3,000$/m)
  expect(out).toMatch(/^Head commit +[0-9a-f]{40}$/m)
  expect(out).toMatch(/^Lane checksum +\d+$/m)
  expect(err).not.toContain('Warning')
})

test('measures the history of a local repository from the commit you name, and changes nothing in it', async () => {
  const repo = join(folder, 'repo')
  const git = async (...args: string[]): Promise<string> => {
    const { code, out, err } = await run(['git', ...args], { GIT_DIR: repo })
    expect({ code, err }).toEqual({ code: 0, err: '' })
    return out.trim()
  }
  await git('init', '-q', '--bare', '-b', 'main')
  const tree = await git('hash-object', '-t', 'tree', '-w', '--stdin')
  let head = await git('commit-tree', '-m', '1', tree)
  for (const name of ['2', '3']) head = await git('commit-tree', '-m', name, '-p', head, tree)
  await git('update-ref', 'refs/heads/main', head)
  const first = await git('rev-parse', 'main~1')
  const listFiles = async (): Promise<string[]> => (await readdir(repo, { recursive: true })).sort()
  const before = await listFiles()

  const all = await bench('--repo', repo)
  expect(all.out).toMatch(/^Commits +3$/m)
  expect(all.out).toMatch(new RegExp(`^Head commit +${head}$`, 'm'))
  expect(all.out).not.toContain(folder)
  expect(new Set([...all.out.matchAll(/rows\(0, \d+\)/g)].map(String))).toEqual(new Set(['rows(0, 3)']))
  expect(all.out).toContain('The first 3 rows')
  const some = await bench('--repo', repo, '--head', 'main~1')
  expect(some.out).toMatch(/^Commits +2$/m)
  expect(some.out).toMatch(new RegExp(`^Head commit +${first}$`, 'm'))
  expect(await listFiles()).toEqual(before)
})

test('a pipe that closes early is no mistake', async () => {
  const cache = ['--cache', join(folder, 'cache')]
  for (const args of [['--commits', '1000', ...INNER_LIMIT], ['--help']]) {
    const line = 'exec "$@" > >(exec true)'
    const { code, err } = await run(['bash', '-c', line, 'bash', 'node', script, ...cache, ...args])
    expect(code).toBe(0)
    expect(err.split('\n').filter((text) => text !== '' && !text.startsWith('Measuring '))).toEqual([])
  }
})

test('a clone that takes too long stops with one line and leaves nothing', async () => {
  const cache = join(folder, 'clone')
  const command = ['node', script, '--cache', cache, '--clone-timeout', '1', ...INNER_LIMIT]
  const { code, out, err } = await run(command, { PATH: await pathWithSlow('git') })
  expect({ code, out }).toEqual({ code: 1, out: '' })
  expect(err).toBe(
    'Cloning the commits of the Linux kernel, about 900 MB.\n' +
      'The clone took more than 1 second. Give it longer with --clone-timeout <seconds>.\n',
  )
  expect(await readdir(cache)).toEqual([])
})

test.each([
  [['--clone-timeout', '1.5'], 2, '--clone-timeout takes a whole number from 1, not "1.5".'],
  [['--repo', '/nowhere'], 1, 'Cannot read a git history in /nowhere: '],
  [['--commits', '0'], 2, '--commits takes a whole number from 1, not "0".'],
  [['--commits', 'x'], 2, '--commits takes a whole number from 1, not "x".'],
  [['--commits', '5', '--repo', '.'], 2, 'Use --repo or --commits, not both.'],
  [['--commits', '5', '--head', 'main'], 2, '--head needs a real history, so leave out --commits.'],
  [['--timeout', '0', '--commits', '5'], 2, '--timeout takes a whole number from 1, not "0".'],
  [['--paint'], 2, "Unknown option '--paint'"],
  [['paint'], 2, "Unexpected argument 'paint'"],
])('%p prints one line and no stack trace', async (args, exitCode, message) => {
  const { code, out, err } = await bench(...args)
  expect({ code, out }).toEqual({ code: exitCode, out: '' })
  expect(err).toStartWith(message)
  expect(err.trimEnd().split('\n')).toHaveLength(1)
})

test('a run that takes too long stops with one line', async () => {
  const cache = ['--cache', join(folder, 'cache')]
  // The benchmark asks for the version of Blood first, so the time is over before it measures on any machine.
  const slow = { PATH: await pathWithSlow('blood') }
  const { code, out, err } = await run(['node', script, ...cache, '--commits', '5', '--timeout', '1'], slow)
  expect({ code, out }).toEqual({ code: 1, out: '' })
  expect(err.trimEnd().split('\n').at(-1)).toBe('The benchmark took more than 1 second. Give it longer with --timeout <seconds>.')
})
