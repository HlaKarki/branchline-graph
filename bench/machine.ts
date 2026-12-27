import { arch, cpus, loadavg, release, totalmem, type } from 'node:os'
import { runChild, type TimeLimit } from './child.ts'

/** Facts that a reader needs to compare two runs. Nothing here names the machine or its user. */
export interface Machine {
  processor: string
  cores: number
  memoryBytes: number
  system: string
  versions: string
  commit: string
  /** The 1 minute load average. */
  load: number
}

export function readMachine(root: string, limit: TimeLimit): Machine {
  const ask = (command: string, ...args: string[]): string | undefined => {
    try {
      return runChild(command, command, args, { limit }).trim()
    } catch {
      return undefined
    }
  }
  const commit = ask('git', '-C', root, 'rev-parse', 'HEAD') ?? 'unknown'
  const isChanged = ask('git', '-C', root, '--no-optional-locks', 'status', '--porcelain') !== ''
  const blood = ask('blood', '--version')?.match(/\d+\.\d+\.\d+/)?.[0] ?? 'not found'
  return {
    processor: cpus()[0]?.model ?? 'unknown',
    cores: cpus().length,
    memoryBytes: totalmem(),
    system: `${type()} ${release()} ${arch()}`,
    versions: `Node ${process.versions.node}, Bun ${ask('bun', '--version') ?? 'not found'}, Blood ${blood}`,
    commit: isChanged ? `${commit} with local changes` : commit,
    load: loadavg()[0]!,
  }
}
