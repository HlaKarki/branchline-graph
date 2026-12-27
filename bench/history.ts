import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { makeHistory } from '../loader/test/history.ts'
import { BenchError, runChild, type TimeLimit } from './child.ts'

const LINUX = 'https://github.com/torvalds/linux.git'
const CLONE_TRIES = 3
const CLONE_PAUSE_MS = 10_000
// This seed gives hashes of 40 digits, no missing parents, and merges in 15% of the commits.
const MADE_UP_SEED = 2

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
export async function linuxRecords(revision: string, cache: string, limit: TimeLimit): Promise<Records> {
  const repo = join(cache, 'linux.git')
  if (!existsSync(repo)) {
    await cloneLinux(repo)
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

async function cloneLinux(repo: string): Promise<void> {
  const partial = `${repo}.partial`
  // Commits only: a filter for trees leaves out every folder and file.
  const args = ['clone', '--bare', '--filter=tree:0', '--single-branch', '--no-tags', LINUX, partial]
  // A stalled download stops after a minute, because a clone has no other time limit.
  const stall = ['-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=60']
  for (let tries = 1; ; tries++) {
    rmSync(partial, { recursive: true, force: true })
    console.error('Cloning the commits of the Linux kernel, about 900 MB.')
    try {
      git([...stall, ...args], { stdio: ['ignore', 'ignore', 'inherit'] })
      break
    } catch {
      if (tries === CLONE_TRIES) {
        rmSync(partial, { recursive: true, force: true })
        throw new BenchError(
          `Cannot clone ${LINUX} after ${CLONE_TRIES} tries. Use --repo <path> for a repository you have, or --commits <n>.`,
        )
      }
      console.error(`The clone failed. Trying again in ${CLONE_PAUSE_MS / 1000} seconds.`)
      await setTimeout(CLONE_PAUSE_MS)
    }
  }
  renameSync(partial, repo)
}

function findCommit(repo: string, revision: string, limit: TimeLimit): string {
  const args = ['-C', repo, 'rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`]
  try {
    return git(args, { limit }).trim()
  } catch (error) {
    if (!(error instanceof BenchError) || error.message === limit.error().message) throw error
    const reason = error.message.replace(/^git failed: /, '')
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

function git(args: string[], options: { limit?: TimeLimit; stdio?: ['ignore', 'pipe' | 'ignore' | number, 'pipe' | 'inherit'] }): string {
  // A variable such as GIT_DIR would send git to another repository.
  const kept = Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_') || name.startsWith('GIT_CONFIG_'))
  const readOnly = { GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' }
  return runChild('git', 'git', args, { ...options, env: { ...Object.fromEntries(kept), ...readOnly } })
}

/** A run that stops halfway leaves no file that looks complete. */
function writeWhole(path: string, write: (partial: string) => void): void {
  const partial = `${path}.${process.pid}.partial`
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

export function openCache(folder: string): string {
  const cache = resolve(folder)
  try {
    mkdirSync(cache, { recursive: true })
  } catch {
    throw new BenchError(`Cannot make the cache folder ${folder}`)
  }
  return cache
}
