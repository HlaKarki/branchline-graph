import { Graph } from '../loader/dist/index.js'
import { between, now, type Time } from './loads.ts'

/** The matching commits are every commit whose number is a multiple of this. */
export const MATCHING_STEP = 20
const TENTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9]

export interface FilterStage {
  call: string
  /** What the number in `answer` counts. */
  unit: 'rows' | 'branches' | 'commits'
  answer: number
  times: Time[]
}

export interface FilterRun {
  branches: number
  stages: FilterStage[]
}

/** The commits 10%, 20% and so on up to 90% of the way down the log. */
export function branchCommits(commits: number): number[] {
  return [...new Set(TENTHS.map((tenth) => Math.floor((commits * tenth) / 10)))]
}

/** Times each filtered view and commit question `count` times on one graph. */
export function timeFilters(bytes: Uint8Array, seed: bigint, count: number): FilterRun {
  const load = (refs?: Uint8Array): Graph => {
    const loader = Graph.begin(0, { hashSeed: seed })
    loader.push(bytes)
    return loader.finish(refs)
  }
  // The history has no refs, and `containingHeads` needs branches, so a first load gives the hashes to name.
  const unnamed = load()
  const commits = unnamed.commitCount
  const heads = branchCommits(commits)
  const refs = heads.map((commit, i) => `${unnamed.hashOf(commit)!} refs/heads/bench-${i}\n`).join('')
  const found: string[] = []
  for (let commit = 0; commit < commits; commit += MATCHING_STEP) found.push(unnamed.hashOf(commit)!)
  unnamed.free()

  const matching = new TextEncoder().encode(found.join('\n'))
  const graph = load(new TextEncoder().encode(refs))
  const time = (call: string, unit: FilterStage['unit'], run: () => { answer: number; free?: () => void }): FilterStage => {
    const times: Time[] = []
    const answers = new Set<number>()
    for (let i = 0; i < count; i++) {
      globalThis.gc?.()
      const started = now()
      const { answer, free } = run()
      times.push(between(started, now()))
      answers.add(answer)
      free?.()
    }
    const [answer, ...others] = answers
    if (others.length > 0) throw new Error(`${call} gave different answers: ${[...answers].join(', ')}.`)
    return { call, unit, answer: answer!, times }
  }
  const view = (options: Parameters<Graph['view']>[0]) => () => {
    const made = graph.view(options)
    return { answer: made.rowCount, free: () => made.free() }
  }

  try {
    const stages = [
      time('view({ heads })', 'rows', view({ heads })),
      time('view({ matching })', 'rows', view({ matching })),
      time('view({ firstParent: true })', 'rows', view({ firstParent: true })),
      time('containingHeads(oldest)', 'branches', () => ({ answer: graph.containingHeads(commits - 1).length })),
      time('reachableFrom(heads)', 'commits', () => {
        const set = graph.reachableFrom(heads)
        return { answer: set.size, free: () => set.free() }
      }),
    ]
    return { branches: heads.length, stages }
  } finally {
    graph.free()
  }
}
