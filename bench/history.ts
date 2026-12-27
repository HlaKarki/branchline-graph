import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { makeHistory } from '../loader/test/history.ts'
import { BenchError, ChildFailed, CommandNotFound, OutOfTime, TimeLimit, runChild, runDownload } from './child.ts'

const LINUX = 'https://github.com/torvalds/linux.git'
const CLONE_TRIES = 3
const CLONE_PAUSE_MS = 10_000
// This seed gives hashes of 40 digits, no missing parents, and merges in 15% of the commits.
const MADE_UP_SEED = 2
/** The unfinished files and clones of this tool, with the process that wrote them. */
const PARTIAL = /^(?:made-up-\d+\.log|(?:repo|linux)-(?:[0-9a-f]{40}|[0-9a-f]{64})\.log|linux\.git)\.([1-9]\d{0,9})\.partial$/

/** Commit records in a file, as `git log --date-order --format='%H %ct %P'` prints them. */
export interface Records {
  source: string
  path: string
  bytes: number
  sha256: string
  head: string
}

export function madeUpRecords(commits: number, cache: string): Records {
  const path = join(cache, `made-up-${commits}.log`)
  writeWhole(path, (partial) => writeFileSync(partial, makeHistory(MADE_UP_SEED, commits).log))
  return describe('a made-up history', path)
}

/** Reads the history of a local repository, which git only reads. */
export function repoRecords(repo: string, revision: string, cache: string, limit: TimeLimit): Records {
  const head = findCommit(repo, revision, limit)
  const path = join(cache, `repo-${head}.log`)
  writeLog(repo, head, path, limit)
  return describe('a local repository', path)
}

/** Clones the Linux kernel once, without its files, and writes its records once per head commit. */
export async function linuxRecords(revision: string, cache: string, limit: TimeLimit, cloneSeconds: number): Promise<Records> {
  const repo = join(cache, 'linux.git')
  if (!existsSync(repo)) {
    await cloneLinux(repo, new TimeLimit(cloneSeconds, 'clone', '--clone-timeout'))
    limit.restart()
  }
  const head = findCommit(repo, revision, limit)
  const path = join(cache, `linux-${head}.log`)
  if (!existsSync(path)) {
    console.error('Writing the commit records.')
    writeLog(repo, head, path, limit)
  }
  return describe(LINUX, path)
}

/** The limit is for all the tries together. */
export async function cloneLinux(repo: string, limit: TimeLimit, pauseMs = CLONE_PAUSE_MS): Promise<void> {
  const partial = partialOf(repo)
  // Commits only: a filter for trees leaves out every folder and file.
  const args = ['clone', '--bare', '--filter=tree:0', '--single-branch', '--no-tags', LINUX, partial]
  if (process.stderr.isTTY) args.splice(1, 0, '--progress')
  // A stalled download fails after a minute, so the next try can start.
  const stall = ['-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=60']
  try {
    for (let tries = 1; ; tries++) {
      console.error('Cloning the commits of the Linux kernel, about 900 MB.')
      const failure = await tryClone([...stall, ...args], limit)
      if (failure === undefined) break
      if (tries === CLONE_TRIES) throw cloneError(` after ${CLONE_TRIES} tries: ${failure}`)
      console.error(`The clone failed: ${failure}. Trying again in ${pauseMs / 1000} seconds.`)
      rmSync(partial, { recursive: true, force: true })
      await setTimeout(Math.min(pauseMs, limit.left()))
    }
    // Another run may have finished the same clone in the meantime, and either one will do.
    if (!existsSync(repo)) renameSync(partial, repo)
  } finally {
    rmSync(partial, { recursive: true, force: true })
  }
}

/** Returns why a clone failed when another try can help, or undefined when it worked. */
async function tryClone(args: string[], limit: TimeLimit): Promise<string | undefined> {
  try {
    await runDownload('git', 'git', args, limit, gitEnv())
  } catch (error) {
    if (error instanceof CommandNotFound) throw cloneError(`, because ${error.message}`)
    if (!(error instanceof ChildFailed)) throw error
    return error.reason.replace(/\.$/, '')
  }
  return undefined
}

function cloneError(why: string): BenchError {
  return new BenchError(`Cannot clone ${LINUX}${why}. Use --repo <path> for a repository you have, or --commits <n>.`)
}

function findCommit(repo: string, revision: string, limit: TimeLimit): string {
  const args = ['-C', repo, 'rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`]
  try {
    return git(args, { limit }).trim()
  } catch (error) {
    if (!(error instanceof BenchError) || error instanceof OutOfTime) throw error
    const reason = error instanceof ChildFailed ? error.reason : error.message
    const what = revision === 'HEAD' ? 'a git history' : `the commit ${revision}`
    throw new BenchError(`Cannot read ${what} in ${repo}: ${reason}`)
  }
}

function writeLog(repo: string, head: string, path: string, limit: TimeLimit): void {
  writeWhole(path, (partial) => {
    const file = openSync(partial, 'w')
    try {
      const settings = ['-C', repo, '-c', 'log.showSignature=false', '--no-replace-objects']
      git([...settings, 'log', '--date-order', '--format=%H %ct %P', head], { limit, stdio: ['ignore', file, 'pipe'] })
    } finally {
      closeSync(file)
    }
  })
}

function git(args: string[], options: { limit: TimeLimit; stdio?: ['ignore', 'pipe' | number, 'pipe'] }): string {
  return runChild('git', 'git', args, { ...options, env: gitEnv() })
}

function gitEnv(): NodeJS.ProcessEnv {
  // A variable such as GIT_DIR would send git to another repository.
  const kept = Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_') || name.startsWith('GIT_CONFIG_'))
  const readOnly = { GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' }
  return { ...Object.fromEntries(kept), ...readOnly }
}

/** The name holds the process, so a later run can tell if anything still writes it. */
function partialOf(path: string): string {
  return `${path}.${process.pid}.partial`
}

/** A run that stops halfway leaves no file that looks complete. */
function writeWhole(path: string, write: (partial: string) => void): void {
  const partial = partialOf(path)
  try {
    write(partial)
    renameSync(partial, path)
  } finally {
    rmSync(partial, { force: true })
  }
}

function describe(source: string, path: string): Records {
  const content = readFileSync(path)
  const head = content.subarray(0, content.indexOf(' ')).toString('latin1')
  return { source, path, bytes: content.length, sha256: createHash('sha256').update(content).digest('hex'), head }
}

/** Makes the cache folder, and removes what earlier runs left in it when they were stopped. */
export function openCache(folder: string): string {
  const cache = resolve(folder)
  try {
    mkdirSync(cache, { recursive: true })
  } catch {
    throw new BenchError(`Cannot make the cache folder ${folder}`)
  }
  for (const name of readdirSync(cache)) {
    const owner = PARTIAL.exec(name)?.[1]
    if (owner !== undefined && !isRunning(Number(owner))) removeLeftover(join(cache, name))
  }
  return cache
}

function removeLeftover(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true })
  } catch {
    // A git that outlived its run can still write here, so a failure must not stop this run.
    console.error(`Cannot remove ${path}, which a stopped run left. The next run tries again.`)
  }
}

function isRunning(pid: number): boolean {
  try {
    // Signal 0 only asks if the process is there.
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH')
  }
}
