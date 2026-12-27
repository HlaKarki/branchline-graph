import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { TimeLimit } from './child.ts'
import { cloneLinux, openCache } from './history.ts'

const LIMIT_MS = 60_000
const PATH = process.env['PATH'] ?? ''

let folder: string
let cache: string
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'branchline-graph-history-'))
  cache = join(folder, 'cache')
  await mkdir(cache)
})
afterEach(async () => {
  process.env['PATH'] = PATH
  await rm(folder, { recursive: true })
})

/** Puts a shell script in the place of git. Its last argument is the folder to clone into. */
async function fakeGit(...lines: string[]): Promise<void> {
  const bin = join(folder, 'bin')
  await mkdir(bin)
  await writeFile(join(bin, 'git'), ['#!/bin/sh', 'for target; do :; done', `echo try >> '${folder}/tries'`, ...lines, ''].join('\n'))
  await chmod(join(bin, 'git'), 0o755)
  process.env['PATH'] = bin + delimiter + PATH
}

const clone = (seconds: number): Promise<void> =>
  cloneLinux(join(cache, 'linux.git'), new TimeLimit(seconds, 'clone', '--clone-timeout'), 0)
const countTries = async (): Promise<number> => (await Bun.file(join(folder, 'tries')).text()).split('\n').length - 1

test('a clone that keeps failing says why, and leaves nothing', async () => {
  await fakeGit('mkdir "$target"', 'echo "fatal: the line is down" >&2', 'exit 128')
  await expect(clone(30)).rejects.toThrow(/^Cannot clone \S+ after 3 tries: fatal: the line is down\. Use --repo /)
  expect(await countTries()).toBe(3)
  expect(await readdir(cache)).toEqual([])
}, LIMIT_MS)

test('a clone that fails once and then works is kept', async () => {
  await fakeGit('mkdir "$target"', `[ "$(wc -l < '${folder}/tries')" -gt 1 ] || exit 1`, 'echo done > "$target/HEAD"')
  await clone(30)
  expect(await readdir(cache, { recursive: true })).toEqual(['linux.git', join('linux.git', 'HEAD')])
}, LIMIT_MS)

test('a missing git is named at once, with no second try', async () => {
  process.env['PATH'] = cache
  await expect(clone(30)).rejects.toThrow(/^Cannot clone \S+, because git was not found\. /)
  expect(await readdir(cache)).toEqual([])
}, LIMIT_MS)

test('a clone that runs out of time stops, even when git ignores the first signal, and leaves nothing', async () => {
  await fakeGit(`trap '' TERM`, 'mkdir "$target"', `echo $$ > '${folder}/pid'`, 'exec sleep 50')
  await expect(clone(1)).rejects.toThrow('The clone took more than 1 second. Give it longer with --clone-timeout <seconds>.')
  expect(await countTries()).toBe(1)
  expect(await readdir(cache)).toEqual([])
  const pid = Number(await Bun.file(join(folder, 'pid')).text())
  expect(() => process.kill(pid, 0)).toThrow('ESRCH')
}, LIMIT_MS)

test('a run removes what a stopped run left half written, and nothing else', async () => {
  const ended = Bun.spawnSync(['true'], { timeout: LIMIT_MS }).pid
  const hash = 'a'.repeat(40)
  const stale = [`linux-${hash}.log.${ended}.partial`, `repo-${hash}.log.${ended}.partial`, `made-up-5.log.${ended}.partial`]
  const kept = [
    `linux-${hash}.log`,
    `linux-${hash}.log.${process.pid}.partial`,
    `linux-${hash}.log.partial`,
    `notes.${ended}.partial`,
    `made-up-5.log.${ended}.partial.txt`,
  ]
  for (const name of [...stale, ...kept]) await writeFile(join(cache, name), '')
  await mkdir(join(cache, `linux.git.${ended}.partial`, 'objects'), { recursive: true })
  expect(openCache(cache)).toBe(cache)
  expect((await readdir(cache)).sort()).toEqual(kept.sort())
}, LIMIT_MS)

// Root can remove a file from a folder that nobody may write to.
test.skipIf(process.getuid?.() === 0)('a leftover that cannot be removed stays, and the rest is still removed', async () => {
  const ended = Bun.spawnSync(['true'], { timeout: LIMIT_MS }).pid
  const [first, locked, last] = ['linux.git', 'made-up-5.log', 'made-up-6.log'].map((name) => `${name}.${ended}.partial`) as [string, string, string]
  await mkdir(join(cache, locked))
  for (const name of [first, join(locked, 'file'), last]) await writeFile(join(cache, name), '')
  await chmod(join(cache, locked), 0o500)
  const said = spyOn(console, 'error').mockImplementation(() => {})
  try {
    expect(openCache(cache)).toBe(cache)
    expect(await readdir(cache)).toEqual([locked])
    expect(said.mock.calls).toEqual([[`Cannot remove ${join(cache, locked)}, which a stopped run left. The next run tries again.`]])
  } finally {
    said.mockRestore()
    await chmod(join(cache, locked), 0o700)
  }
}, LIMIT_MS)
