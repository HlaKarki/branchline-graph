export interface History {
  /** The input for `push`, newest commit first. */
  log: string
  /** The input for `finish`, with a branch on each tip and some tags. */
  refs: string
  /** The hash of each row. */
  hashes: string[]
}

/** The same seed gives the same numbers, so a failing case needs only its seed. */
export class Random {
  #state: number

  constructor(seed: number) {
    this.#state = seed | 0
  }

  /** 32 random bits (mulberry32). */
  next(): number {
    this.#state = (this.#state + 0x6d2b79f5) | 0
    let mixed = Math.imul(this.#state ^ (this.#state >>> 15), this.#state | 1)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)) ^ mixed
    return (mixed ^ (mixed >>> 14)) >>> 0
  }

  /** An integer from 0 up to `end`, without `end`. */
  below(end: number): number {
    return this.next() % end
  }

  pick<T>(items: readonly T[]): T {
    return items[this.below(items.length)]!
  }

  hash(digits: number): string {
    let text = ''
    while (text.length < digits) text += this.next().toString(16).padStart(8, '0')
    return text
  }
}

interface Commit {
  hash: string
  parents: string[]
}

const MOST_BRANCHES = 40

/** A log of `size` commits with long-lived and short branches, merges, octopus merges, new roots and parents that are not loaded. */
export function makeHistory(seed: number, size: number): History {
  const random = new Random(seed)
  const digits = random.below(4) === 0 ? 64 : 40
  const mostBranches = 1 + random.below(1 + random.below(MOST_BRANCHES))
  const missing = random.below(2) === 0 ? 0 : 5 + random.below(40)
  const commits: Commit[] = []
  const tips: string[] = []

  while (commits.length < size) {
    const hash = random.hash(digits)
    const roll = random.below(100)
    const at = random.below(Math.max(tips.length, 1))
    const parents: string[] = []
    if (tips.length === 0 || roll === 0) {
      tips.push(hash)
    } else if (roll < 15 && tips.length < mostBranches) {
      const back = random.below(8) === 0 ? random.below(commits.length) : random.below(Math.min(commits.length, 20))
      parents.push(commits[commits.length - 1 - back]!.hash)
      tips.push(hash)
    } else {
      parents.push(tips[at]!)
      tips[at] = hash
      const merged = roll < 30 ? 1 : roll === 30 ? 2 + random.below(10) : 0
      for (let i = 0; i < merged && tips.length > 1; i++) {
        const other = random.below(tips.length)
        if (tips[other] === hash) continue
        parents.push(tips[other]!)
        if (random.below(4) > 0) tips.splice(other, 1)
      }
    }
    if (missing > 0 && random.below(missing) === 0) parents.push(random.hash(digits))
    commits.push({ hash, parents })
  }

  commits.reverse()
  const log = commits.map(({ hash, parents }, row) => `${[hash, size - row, ...parents].join(' ')}\n`)
  const names = tips.map((hash, i) => `${hash} refs/${i % 3 === 2 ? 'remotes/origin' : 'heads'}/${i === 0 ? 'main' : `b${i}`}\n`)
  const tags = commits.filter(() => random.below(100) === 0).map(({ hash }, i) => `${hash} refs/tags/v${i}\n`)
  return { log: log.join(''), refs: [...names, ...tags].join(''), hashes: commits.map(({ hash }) => hash) }
}
