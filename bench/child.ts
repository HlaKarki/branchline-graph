import { spawnSync, type StdioOptions } from 'node:child_process'

/** A message for the person at the terminal. */
export class BenchError extends Error {
  readonly exitCode: number

  constructor(message: string, exitCode = 1) {
    super(message)
    this.exitCode = exitCode
  }
}

/** The time that is left for the whole run, so that no child process outlives it. */
export class TimeLimit {
  readonly #seconds: number
  #end = 0

  constructor(seconds: number) {
    this.#seconds = seconds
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

  error(): BenchError {
    const seconds = `${this.#seconds} second${this.#seconds === 1 ? '' : 's'}`
    return new BenchError(`The benchmark took more than ${seconds}. Give it longer with --timeout <seconds>.`)
  }
}

export interface ChildOptions {
  limit?: TimeLimit
  stdio?: StdioOptions
  env?: NodeJS.ProcessEnv
}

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
  if (error && 'code' in error && error.code === 'ETIMEDOUT' && limit) throw limit.error()
  if (error) throw new BenchError(`Cannot run ${name}: ${error.message}`)
  if (status === 0) return stdout ?? ''
  const reason = stderr?.trim().split('\n').at(-1) || (signal ? `it stopped with ${signal}` : `it ended with code ${status}`)
  throw new BenchError(`${name} failed: ${reason}`)
}
