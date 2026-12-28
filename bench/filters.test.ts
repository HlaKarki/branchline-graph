import { expect, test } from 'bun:test'
import { makeHistory } from '../loader/test/history.ts'
import { branchCommits, timeFilters } from './filters.ts'

const CALLS = 3
const SEED = 1n

/** What each call should answer, worked out from the log without the engine. */
function expected(log: string): number[] {
  const lines = log.trimEnd().split('\n').map((line) => line.split(' '))
  const numbers = new Map(lines.map(([hash], commit) => [hash, commit]))
  const parents = lines.map((line) => line.slice(2).flatMap((hash) => numbers.get(hash) ?? []))
  const walk = (from: readonly number[], next: (commit: number) => number[]): Set<number> => {
    const seen = new Set(from)
    for (const commit of seen) for (const parent of next(commit)) seen.add(parent)
    return seen
  }
  const all = (commit: number): number[] => parents[commit]!
  const branches = branchCommits(lines.length)
  const withChild = new Set(parents.flat())
  const tips = lines.map((_, commit) => commit).filter((commit) => !withChild.has(commit))
  const reached = walk(branches, all).size
  return [
    reached,
    Math.ceil(lines.length / 20),
    walk([...branches, ...tips], (commit) => all(commit).slice(0, 1)).size,
    branches.filter((branch) => walk([branch], all).has(lines.length - 1)).length,
    reached,
  ]
}

test('the branches sit on each tenth of the log, each commit once', () => {
  expect(branchCommits(1000)).toEqual([100, 200, 300, 400, 500, 600, 700, 800, 900])
  expect(branchCommits(3)).toEqual([0, 1, 2])
})

test('times each filter and commit question, and gives their answers', () => {
  const { log } = makeHistory(2, 500)
  const { branches, stages } = timeFilters(new TextEncoder().encode(log), SEED, CALLS)
  expect(branches).toBe(9)
  expect(stages.map(({ call }) => call)).toEqual([
    'view({ heads })',
    'view({ matching })',
    'view({ firstParent: true })',
    'containingHeads(oldest)',
    'reachableFrom(heads)',
  ])
  expect(stages.map(({ answer }) => answer)).toEqual(expected(log))
  for (const { times } of stages) expect(times).toHaveLength(CALLS)
})
