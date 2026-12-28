import { expect, test } from 'bun:test'
import {
  ELEMENT_COLOR,
  ELEMENT_COLUMN,
  ELEMENT_DOWN,
  ELEMENT_INTS,
  ELEMENT_KIND,
  ELEMENT_TARGET,
  ELEMENT_UP,
  FLAG_LINE,
  NONE,
  ROW_COUNT,
  ROW_INTS,
  STYLE_DASHED,
} from '../src/core.js'
import { Graph, unpackRows, type Line, type Row, type View, type ViewOptions } from '../src/index.js'
import { Random, makeHistory } from './history.js'
import { bytesOf, wasm } from './support.js'

const HISTORIES = 200
const MOST_COMMITS = 3000
const FILTERED_HISTORIES = 60
const MOST_FILTERED_COMMITS = 400
const LIMIT_MS = 360_000

interface Packed {
  words: Int32Array
  /** The place of each row in `words`, and then the length of `words`. */
  starts: number[]
}

function readAll(view: View): Packed {
  const words = view.rows(0, view.rowCount)
  const starts = [0]
  for (let at = 0; at < words.length; ) {
    at += ROW_INTS + words[at + ROW_COUNT]! * ELEMENT_INTS
    starts.push(at)
  }
  expect(starts.length).toBe(view.rowCount + 1)
  return { words, starts }
}

/** The lines of a row that connect to the row on one side, as text that is the same from both ends. */
function joins(row: Row | undefined, direction: Line['direction']): string {
  const lines = row?.lines.filter((line) => line.direction === direction && !line.terminal) ?? []
  return lines
    .map(({ column, otherColumn, color, style }) => {
      const [above, below] = direction === 'down' ? [column, otherColumn] : [otherColumn, column]
      return `${above} to ${below} colour ${color} ${style}`
    })
    .sort()
    .join('\n')
}

function assertLinesArrive(rows: Row[]): void {
  expect(joins(rows[0], 'up')).toBe('')
  for (const [i, row] of rows.entries()) {
    const [leaving, arriving] = [joins(row, 'down'), joins(rows[i + 1], 'up')]
    if (leaving !== arriving) expect({ below: i, lines: arriving }).toEqual({ below: i, lines: leaving })
  }
}

function assertColumns({ words, starts }: Packed): void {
  for (let row = 0; row + 1 < starts.length; row++) {
    const owners = new Map<number, string>()
    let dots = 0
    for (let at = starts[row]! + ROW_INTS; at < starts[row + 1]!; at += ELEMENT_INTS) {
      const column = words[at + ELEMENT_COLUMN]!
      const [up, down] = [words[at + ELEMENT_UP], words[at + ELEMENT_DOWN]]
      const isDot = (words[at]! & FLAG_LINE) === 0
      if (isDot) dots++
      // A line that starts or ends in this row belongs to its dot.
      const isOfDot = isDot || up === row || down === row
      const owner = isOfDot ? 'dot' : `${up} ${down} ${words[at + ELEMENT_TARGET]} ${words[at + ELEMENT_KIND]}`
      const other = owners.get(column) ?? owner
      if (column < 0 || other !== owner) expect({ row, column, owner }).toEqual({ row, column, owner: other })
      owners.set(column, owner)
    }
    if (dots !== 1) expect({ row, dots }).toEqual({ row, dots: 1 })
    const names = [...owners.values()]
    if (new Set(names).size !== names.length) expect({ row, names }).toEqual({ row, names: [...new Set(names)] })
  }
}

// Rows carry no lane numbers, so infer from heads and dot colours which end is in the higher lane.
function lineColor(rows: Row[], up: number, down: number): number {
  if (up === NONE || down === NONE) return rows[up === NONE ? down : up]!.dot.color
  const [above, below] = [rows[up]!, rows[down]!]
  if (above.head !== below.head || below.dot.color === rows[below.head]!.dot.color) return above.dot.color
  if (above.dot.color === rows[above.head]!.dot.color) return below.dot.color
  return Math.max(above.dot.color, below.dot.color)
}

function assertColors(rows: Row[], { words, starts }: Packed): void {
  expect(rows.filter(({ dot }) => dot.color === NONE)).toEqual([])
  for (let row = 0; row + 1 < starts.length; row++) {
    for (let at = starts[row]! + ROW_INTS; at < starts[row + 1]!; at += ELEMENT_INTS) {
      if ((words[at]! & FLAG_LINE) === 0) continue
      const [color, up, down] = [words[at + ELEMENT_COLOR]!, words[at + ELEMENT_UP]!, words[at + ELEMENT_DOWN]!]
      const expected = lineColor(rows, up, down)
      if (color !== expected) expect({ row, up, down, color }).toEqual({ row, up, down, color: expected })
    }
  }
}

function assertWindow(view: View, { words, starts }: Packed, start: number, count: number): void {
  const window = view.rows(start, count)
  const expected = words.subarray(starts[start], starts[start + count])
  if (window.length !== expected.length || window.some((value, i) => value !== expected[i])) {
    expect({ start, count, window }).toEqual({ start, count, window: expected })
  }
}

function assertWindows(view: View, packed: Packed, random: Random): void {
  const sizes: [size: number, first: number, windows: number][] = [
    [1, random.below(view.rowCount), 100],
    [2 + random.below(38), random.below(view.rowCount), 20],
    [40, random.below(view.rowCount), 20],
    [41 + random.below(400), 0, view.rowCount],
  ]
  for (const [size, first, windows] of sizes) {
    const end = Math.min(first + size * windows, view.rowCount)
    for (let start = first; start < end; start += size) assertWindow(view, packed, start, Math.min(size, end - start))
  }
}

function assertNumbers(graph: Graph, view: View, hashes: string[]): void {
  for (const [i, expected] of hashes.entries()) {
    const hash = graph.hashOf(i)!
    const row = view.rowOf(graph.indexOf(hash)!)
    if (hash !== expected || row !== i) expect({ hash, row }).toEqual({ hash: expected, row: i })
  }
}

test(
  `the rows of ${HISTORIES} histories connect, keep to their columns and do not depend on the window`,
  () => {
    for (let seed = 0; seed < HISTORIES; seed++) {
      const random = new Random(seed)
      const size = seed % 20 === 0 ? MOST_COMMITS : 1 + random.below(1 + random.below(MOST_COMMITS))
      const { log, refs, hashes } = makeHistory(seed, size)
      let step = 'load'
      try {
        const loader = Graph.begin(0, { wasm, hashSeed: BigInt(seed) })
        loader.push(bytesOf(log))
        const graph = loader.finish(bytesOf(refs))
        const view = graph.view()
        step = 'commit numbers'
        assertNumbers(graph, view, hashes)
        for (const hidden of [true, false]) {
          step = `long lines ${hidden ? 'hidden' : 'shown'}`
          view.setLongLinesHidden(hidden)
          const packed = readAll(view)
          const rows = unpackRows(packed.words)
          expect(rows.map((row) => row.commit)).toEqual(hashes.map((_, i) => i))
          assertLinesArrive(rows)
          assertColumns(packed)
          assertColors(rows, packed)
          assertWindows(view, packed, random)
        }
        graph.free()
      } catch (cause) {
        throw new Error(`Seed ${seed}, ${size} commits, ${step}: ${(cause as Error).message}`, { cause })
      }
    }
  },
  LIMIT_MS,
)

/** `start` and every commit that one of them contains. */
function ancestorsOf(parents: readonly (readonly number[])[], start: Iterable<number>): Set<number> {
  const found = new Set(start)
  // A set that is read in order also visits what is added to it.
  for (const commit of found) for (const parent of parents[commit]!) found.add(parent)
  return found
}

/** Whether a walk down from `from` reaches `to` through one hidden commit or more, and through no other. */
function joinsThroughHidden(
  parents: readonly (readonly number[])[],
  shown: Set<number>,
  from: number,
  to: number,
): boolean {
  const hidden = new Set(parents[from]!.filter((parent) => !shown.has(parent)))
  for (const commit of hidden) {
    for (const parent of parents[commit]!) {
      if (parent === to) return true
      if (!shown.has(parent)) hidden.add(parent)
    }
  }
  return false
}

/** The view rows that each dashed line of a view joins. */
function dashedLines({ words, starts }: Packed): [above: number, below: number][] {
  const lines = new Map<string, [number, number]>()
  for (let row = 0; row + 1 < starts.length; row++) {
    for (let at = starts[row]! + ROW_INTS; at < starts[row + 1]!; at += ELEMENT_INTS) {
      if ((words[at]! & FLAG_LINE) === 0 || (words[at]! & STYLE_DASHED) === 0) continue
      const [up, down] = [words[at + ELEMENT_UP]!, words[at + ELEMENT_DOWN]!]
      lines.set(`${up} ${down}`, [up, down])
    }
  }
  return [...lines.values()]
}

test(
  `filtered views of ${FILTERED_HISTORIES} histories connect, and hold what a walk over the parents finds`,
  () => {
    let dashed = 0
    for (let seed = 0; seed < FILTERED_HISTORIES; seed++) {
      const random = new Random(seed)
      const { log, refs, hashes } = makeHistory(seed, 1 + random.below(MOST_FILTERED_COMMITS))
      const commits = [...hashes.keys()]
      const commitOf = new Map(hashes.map((hash, commit) => [hash, commit]))
      const parents = log
        .trimEnd()
        .split('\n')
        .map((line) => [...new Set(line.split(' ').slice(2).flatMap((parent) => commitOf.get(parent) ?? []))])
      const firstParents = parents.map((own) => own.slice(0, 1))
      const allRefs = `${refs}${hashes[random.below(hashes.length)]} HEAD\n`
      const branches = allRefs.split('\n').flatMap((line) => {
        const [hash = '', name = ''] = line.split(' ')
        return /^(?:HEAD$|refs\/(?:heads|remotes)\/)/.test(name) ? [commitOf.get(hash)!] : []
      })
      const childless = new Set(commits)
      for (const own of parents) for (const parent of own) childless.delete(parent)

      let step = 'load'
      try {
        const loader = Graph.begin(0, { wasm, hashSeed: BigInt(seed) })
        loader.push(bytesOf(log))
        const graph = loader.finish(bytesOf(allRefs))

        step = 'commit questions'
        const contained = [...new Set(branches)].sort((a, b) => a - b)
        const reach = contained.map((branch) => ancestorsOf(parents, [branch]))
        expect(commits.map((commit) => graph.children(commit))).toEqual(
          commits.map((commit) => commits.filter((child) => parents[child]!.includes(commit))),
        )
        expect(commits.map((commit) => graph.containingHeads(commit))).toEqual(
          commits.map((commit) => contained.filter((_, i) => reach[i]!.has(commit))),
        )

        const heads = Array.from({ length: 1 + random.below(3) }, () => random.below(hashes.length))
        const rate = 1 + random.below(8)
        const matched = new Set(commits.filter(() => random.below(rate) === 0))
        const matching = bytesOf([...matched].map((commit) => hashes[commit]).join('\n'))
        const set = graph.reachableFrom(heads)
        const reached = ancestorsOf(parents, heads)
        expect(commits.filter((commit) => set.has(commit))).toEqual(commits.filter((commit) => reached.has(commit)))
        expect(set.size).toBe(reached.size)

        const filters: ViewOptions[] = [
          { heads },
          { matching },
          { firstParent: true },
          { heads, firstParent: true },
          { matching, firstParent: true },
          { heads, matching },
          { heads, matching, firstParent: true },
        ]
        for (const [i, options] of filters.entries()) {
          step = `filter ${i}`
          const followed = options.firstParent ? firstParents : parents
          const tips = options.firstParent ? [...branches, ...childless] : commits
          const under = ancestorsOf(followed, options.heads ?? tips)
          const expected = commits.filter((commit) => under.has(commit) && (!options.matching || matched.has(commit)))
          const shown = new Set(expected)
          const view = graph.view(options)
          for (const hidden of [true, false]) {
            view.setLongLinesHidden(hidden)
            const packed = readAll(view)
            const rows = unpackRows(packed.words)
            expect(rows.map(({ commit }) => commit)).toEqual(expected)
            assertLinesArrive(rows)
            assertColumns(packed)
            for (const [above, below] of dashedLines(packed)) {
              const [from, to] = [expected[above]!, expected[below]!]
              if (!joinsThroughHidden(followed, shown, from, to)) {
                throw new Error(`No path through hidden commits from ${from} to ${to}`)
              }
              dashed++
            }
          }
          view.free()
        }
        graph.free()
      } catch (cause) {
        throw new Error(`Seed ${seed}, ${hashes.length} commits, ${step}: ${(cause as Error).message}`, { cause })
      }
    }
    // Without dashed lines the path check above would check nothing.
    expect(dashed).toBeGreaterThan(1000)
  },
  LIMIT_MS,
)
