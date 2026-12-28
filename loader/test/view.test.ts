import { describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test'
import { Engine } from '../src/engine.js'
import { Graph, unpackRows, type Row, type View, type ViewOptions } from '../src/index.js'
import { makeHistory } from './history.js'
import { TIME_LIMIT, bytesOf, errorOf, wasm, widen } from './support.js'

setDefaultTimeout(TIME_LIMIT)

// Commit 1 merges commit 3 into commit 2, and commit 0 is a second branch on top of commit 3.
const LOG = widen('9 7 c\na 6 b c\nb 5 d\nc 4 e\nd 3 f\ne 2 f\nf 1\n')
const REFS = widen('a refs/heads/main\n9 refs/heads/side\n')

function load(log = LOG, refs = REFS): Graph {
  const loader = Graph.begin(0, { wasm, hashSeed: 1n })
  loader.push(bytesOf(log))
  return loader.finish(bytesOf(refs))
}

function hashLines(...letters: string[]): Uint8Array {
  return bytesOf(letters.map((letter) => `${letter.repeat(40)}\n`).join(''))
}

function rowsOf(view: View): Row[] {
  return unpackRows(view.rows(0, view.rowCount))
}

function commitsOf(view: View): number[] {
  return rowsOf(view).map(({ commit }) => commit)
}

type Edge = [from: number, to: number, style: string]

/** Follows each line from a dot down to the next dot, so it takes lines that are short enough to have no gap. */
function edgesOf(rows: Row[]): Edge[] {
  const edges: Edge[] = []
  for (const [at, row] of rows.entries()) {
    for (const first of row.lines.filter((line) => line.direction === 'down' && line.column === row.dot.column)) {
      let column = first.otherColumn
      let below = at + 1
      while (rows[below]!.dot.column !== column) {
        column = rows[below]!.lines.find((line) => line.direction === 'down' && line.column === column)!.otherColumn
        below++
      }
      edges.push([row.commit, rows[below]!.commit, first.style])
    }
  }
  return edges.sort((a, b) => a[0] - b[0] || a[1] - b[1])
}

const solid = (from: number, to: number): Edge => [from, to, 'solid']
const dashed = (from: number, to: number): Edge => [from, to, 'dashed']

const CASES: [name: string, options: ViewOptions, commits: number[], edges: Edge[]][] = [
  [
    'heads shows what they contain',
    { heads: [1] },
    [1, 2, 3, 4, 5, 6],
    [solid(1, 2), solid(1, 3), solid(2, 4), solid(3, 5), solid(4, 6), solid(5, 6)],
  ],
  [
    'matching joins the commits it keeps with dashed lines',
    { matching: hashLines('a', 'd', 'f') },
    [1, 4, 6],
    [dashed(1, 4), solid(4, 6)],
  ],
  [
    'firstParent starts from every branch and drops the lines of a merge',
    { firstParent: true },
    [0, 1, 2, 3, 4, 5, 6],
    [solid(0, 3), solid(1, 2), solid(2, 4), solid(3, 5), solid(4, 6), solid(5, 6)],
  ],
  [
    'all three keep a commit only when each one does',
    { heads: [1], matching: hashLines('9', 'a', 'c', 'e', 'f'), firstParent: true },
    [1, 6],
    [dashed(1, 6)],
  ],
]

describe('a filtered view', () => {
  for (const [name, options, commits, edges] of CASES) {
    test(`with ${name}`, () => {
      const graph = load()
      const whole = rowsOf(graph.view())
      const view = graph.view(options)
      const rows = rowsOf(view)
      expect(view.rowCount).toBe(commits.length)
      expect(view.missingCount).toBe(0)
      expect(rows.map(({ commit }) => commit)).toEqual(commits)
      expect(rows.map(({ head }) => head)).toEqual(commits.map((commit) => whole[commit]!.head))
      expect(edgesOf(rows)).toEqual(edges)
      for (let commit = 0; commit <= graph.commitCount; commit++) {
        const row = commits.indexOf(commit)
        expect(view.rowOf(commit)).toBe(row === -1 ? undefined : row)
      }
      expect(view.rowOf(-1)).toBeUndefined()
      expect(view.rowOf(1.5)).toBeUndefined()
    })
  }

  test('of one row at a time holds commit numbers too', () => {
    const view = load().view({ matching: hashLines('a', 'd', 'f') })
    const rows = [0, 1, 2].flatMap((row) => unpackRows(view.rows(row, 1)))
    expect(rows).toEqual(rowsOf(view))
  })

  test('draws as text with the commit number of each row', () => {
    const view = load().view({ matching: hashLines('a', 'd', 'f') })
    const drawn = view.draw(0, view.rowCount)
    const commits: number[] = []
    for (let at = 0; at < drawn.length; at += 2 + 2 * drawn[at + 1]!) {
      if (drawn[at]! >= 0) commits.push(drawn[at]!)
    }
    expect(commits).toEqual([1, 4, 6])
  })

  test('takes a matching list with Windows line ends, empty lines and no last line end', () => {
    const [a, f] = ['a', 'f'].map((letter) => letter.repeat(40))
    expect(commitsOf(load().view({ matching: bytesOf(`\n${f}\r\n \r\n${a}  `) }))).toEqual([1, 6])
  })

  test('counts each line of matching that names no commit of the graph', () => {
    const view = load().view({ matching: hashLines('a', '1', 'f', '2', 'd') })
    expect(view.missingCount).toBe(2)
    expect(commitsOf(view)).toEqual([1, 4, 6])
    expect(load().view().missingCount).toBe(0)
    expect(load().view({ heads: [0] }).missingCount).toBe(0)
  })

  const nothing: [name: string, options: ViewOptions, missing: number][] = [
    ['no heads in the list', { heads: [] }, 0],
    ['an empty matching', { matching: new Uint8Array(0) }, 0],
    ['a matching of unknown commits', { matching: hashLines('1') }, 1],
    ['no heads and first parent', { heads: [], firstParent: true }, 0],
  ]
  for (const [name, options, missing] of nothing) {
    test(`with ${name} has no rows and no width`, () => {
      const view = load().view(options)
      expect(view.rowCount).toBe(0)
      expect(view.missingCount).toBe(missing)
      expect(view.recommendedWidth).toBe(0)
      expect(view.rows(0, 0)).toEqual(new Int32Array(0))
      expect(view.draw(0, 0)).toEqual(new Int32Array(0))
      expect(view.rowOf(0)).toBeUndefined()
      expect(view.setLongLinesHidden(false)).toEqual([])
      expect(errorOf(() => view.rows(0, 1))).toMatchObject({ code: 'OutOfRange' })
      view.free()
    })
  }

  test('of an empty graph has no rows', () => {
    const graph = load('', '')
    for (const options of [{ heads: [] }, { matching: hashLines('a') }, { firstParent: true }] satisfies ViewOptions[]) {
      expect(graph.view(options).rowCount).toBe(0)
    }
  })

  test('counts its rows in the ranges to draw again, and measures its own width', () => {
    const view = load().view({ matching: hashLines('a', 'd', 'f') })
    expect(view.recommendedWidth).toBe(1)
    expect(view.setLongLinesHidden(false)).toEqual([{ start: 0, end: 3 }])
  })

  test('that is freed throws EngineFailed, and so does a view of a freed graph', () => {
    const graph = load()
    const view = graph.view({ heads: [1] })
    view.free()
    view.free()
    expect(errorOf(() => view.rows(0, 1))).toMatchObject({ code: 'EngineFailed' })
    expect(errorOf(() => view.rowOf(1))).toMatchObject({ code: 'EngineFailed' })
    const other = graph.view({ heads: [1] })
    graph.free()
    other.free()
    expect(errorOf(() => graph.view({ heads: [1] }))).toMatchObject({ code: 'EngineFailed' })
    expect(errorOf(() => other.rowOf(1))).toMatchObject({ code: 'EngineFailed' })
  })
})

test('firstParent hides a merged branch with no ref, and follows first parents below a commit that a branch names', () => {
  // Commit a merges b and c. Commit d is on the first parent line of c, and no ref names c.
  const log = widen('a 4 b c\nb 3 e\nc 2 d\nd 1 e\ne 0\n')
  expect(commitsOf(load(log, widen('a refs/heads/main\n')).view({ firstParent: true }))).toEqual([0, 1, 4])
  const named = load(log, widen('a refs/heads/main\nc refs/heads/side\n'))
  const rows = rowsOf(named.view({ firstParent: true }))
  expect(rows.map(({ commit }) => commit)).toEqual([0, 1, 2, 3, 4])
  expect(edgesOf(rows)).toEqual([solid(0, 1), solid(1, 4), solid(2, 3), solid(3, 4)])
})

test('a view with no filter names no rows and allocates only what it did before filters', () => {
  const graph = load()
  const allocs = spyOn(Engine.prototype, 'alloc')
  const calls = spyOn(Engine.prototype, 'call')
  try {
    for (const options of [undefined, {}, { firstParent: false }] satisfies (ViewOptions | undefined)[]) {
      allocs.mockClear()
      calls.mockClear()
      const view = graph.view(options)
      expect(allocs.mock.calls).toEqual([[16]])
      expect(calls.mock.calls).toEqual([])
      view.rows(0, view.rowCount)
      expect(calls.mock.calls.map(([name]) => name)).not.toContain('bg_name_rows')
      view.free()
    }
    const filtered = graph.view({ heads: [1] })
    filtered.rows(0, 1)
    expect(calls.mock.calls.map(([name]) => name)).toContain('bg_name_rows')
  } finally {
    allocs.mockRestore()
    calls.mockRestore()
  }
})

test('each commit of a filtered view has the head and the dot colour that it has with no filter', () => {
  const { log, refs, hashes } = makeHistory(3, 20_000)
  const graph = load(log, refs)
  const whole = rowsOf(graph.view())
  const matching = bytesOf(hashes.filter((_, commit) => commit % 3 === 0).join('\n'))
  const filters: ViewOptions[] = [{ heads: [50, 7000, 12_000] }, { matching }, { firstParent: true }]
  for (const options of filters) {
    const view = graph.view(options)
    expect(view.rowCount).toBeGreaterThan(100)
    expect(view.rowCount).toBeLessThan(graph.commitCount)
    const rows = rowsOf(view)
    expect(rows.map(({ head, dot }) => [head, dot.color])).toEqual(
      rows.map(({ commit }) => [whole[commit]!.head, whole[commit]!.dot.color]),
    )
  }
})

test('a filter built in the memory that a larger view freed gives the rows that a new graph gives', () => {
  const { log, refs, hashes } = makeHistory(8, 3000)
  const everything: ViewOptions = { heads: hashes.map((_, commit) => commit), matching: bytesOf(hashes.join('\n')) }
  const some = bytesOf(hashes.filter((_, commit) => commit % 7 === 0).join('\n'))
  const filters: ViewOptions[] = [{ heads: [2000] }, { matching: some }, { heads: [100], matching: some, firstParent: true }]
  for (const options of filters) {
    const fresh = load(log, refs).view(options)
    const graph = load(log, refs)
    for (const firstParent of [false, true]) {
      const large = graph.view({ ...everything, firstParent })
      large.rows(0, large.rowCount)
      large.free()
    }
    const view = graph.view(options)
    expect(view.rowCount).toBeGreaterThan(0)
    expect(view.rows(0, view.rowCount)).toEqual(fresh.rows(0, fresh.rowCount))
  }
})
