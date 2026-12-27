import { spawn, spawnSync, type StdioOptions } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'

/** A message for the person at the terminal. */
export class BenchError extends Error {
  readonly exitCode: number

  constructor(message: string, exitCode = 1) {
    super(message)
    this.exitCode = exitCode
  }
}

export class OutOfTime extends BenchError {}

export class CommandNotFound extends BenchError {}

export class ChildFailed extends BenchError {
  readonly reason: string

  constructor(name: string, reason: string) {
    super(`${name} failed: ${reason}`)
    this.reason = reason
  }
}

/** The time that is left for a part of the run, so that no child process outlives it. */
export class TimeLimit {
  readonly #seconds: number
  readonly #what: string
  readonly #flag: string
  #end = 0

  constructor(seconds: number, what = 'benchmark', flag = '--timeout') {
    this.#seconds = seconds
    this.#what = what
    this.#flag = flag
    this.restart()
  }

  restart(): void {
    this.#end = performance.now() + this.#seconds * 1000
  }

  left(): number {
    const left = Math.floor(this.#end - performance.now())
    if (left < 1) throw this.error()
    return left
  }

  error(): OutOfTime {
    const seconds = `${this.#seconds} second${this.#seconds === 1 ? '' : 's'}`
    return new OutOfTime(`The ${this.#what} took more than ${seconds}. Give it longer with ${this.#flag} <seconds>.`)
  }
}

export interface ChildOptions {
  limit?: TimeLimit
  stdio?: StdioOptions
  env?: NodeJS.ProcessEnv
}

const STOP_GRACE_MS = 5000
const LONGEST_REASON = 4096
// Node counts a timer in 32 bits, and a longer one would end at once.
const LONGEST_TIMER_MS = 2 ** 31 - 1

/** Runs a command and returns what it prints. `name` is what an error message calls it. */
export function runChild(name: string, command: string, args: string[], options: ChildOptions = {}): string {
  const { limit, stdio = ['ignore', 'pipe', 'pipe'], env = process.env } = options
  const { error, signal, status, stdout, stderr } = spawnSync(command, args, {
    stdio,
    env,
    encoding: 'utf8',
    maxBuffer: 2 ** 26,
    killSignal: 'SIGKILL',
    ...(limit && { timeout: limit.left() }),
  })
  if (hasCode(error, 'ETIMEDOUT') && limit) throw limit.error()
  if (error) throw startError(name, error)
  if (status !== 0) throw new ChildFailed(name, reasonOf(stderr ?? '', status, signal))
  return stdout ?? ''
}

/** Runs a download. At the end of its time it can first stop its own children and remove its files. */
export async function runDownload(name: string, command: string, args: string[], limit: TimeLimit, env: NodeJS.ProcessEnv): Promise<void> {
  const time = Math.min(limit.left(), LONGEST_TIMER_MS)
  const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'], env })
  let text = ''
  child.stderr.setEncoding('utf8').on('data', (part: string) => {
    if (process.stderr.isTTY) process.stderr.write(part)
    text = (text + part).slice(-LONGEST_REASON)
  })
  const closed = once(child.stderr, 'close')

  let isLate = false
  const stop = setTimeout(() => {
    isLate = true
    child.kill('SIGTERM')
  }, time)
  const kill = setTimeout(() => child.kill('SIGKILL'), Math.min(time + STOP_GRACE_MS, LONGEST_TIMER_MS))
  try {
    const [status, signal] = (await once(child, 'exit')) as [number | null, NodeJS.Signals | null]
    if (isLate) throw limit.error()
    // A process that the child left behind can hold its error output open.
    await Promise.race([closed, sleep(STOP_GRACE_MS, undefined, { ref: false })])
    if (status !== 0) throw new ChildFailed(name, reasonOf(text, status, signal))
  } catch (error) {
    throw error instanceof BenchError ? error : startError(name, error as Error)
  } finally {
    clearTimeout(stop)
    clearTimeout(kill)
    child.stderr.destroy()
  }
}

function hasCode(error: Error | undefined, code: string): boolean {
  return error !== undefined && 'code' in error && error.code === code
}

function startError(name: string, error: Error): BenchError {
  return hasCode(error, 'ENOENT') ? new CommandNotFound(`${name} was not found`) : new BenchError(`Cannot run ${name}: ${error.message}`)
}

/** The last line of the error output, or how the process ended when there is none. */
function reasonOf(text: string, status: number | null, signal: NodeJS.Signals | null): string {
  const line = text.split(/[\r\n]/).findLast((each) => each.trim() !== '')
  return line?.trim() ?? (signal ? `it stopped with ${signal}` : `it ended with code ${status}`)
}
