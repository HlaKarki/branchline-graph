import { describe, expect, test } from 'bun:test'
import { Graph, unpackRows, type BeginOptions, type View } from '../src/index.js'
import { Random, makeHistory } from './history.js'
import { bytesOf, errorOf, wasm } from './support.js'

const LIMIT_MS = 20_000
const MIB = 1024 ** 2

function load(log: string, refs = '', options: BeginOptions = {}): Graph {
  const loader = Graph.begin(0, { wasm, hashSeed: 1n, ...options })
  loader.push(bytesOf(log))
  return loader.finish(bytesOf(refs))
}

function rowsOf(view: View): Int32Array {
  return view.rows(0, view.rowCount)
}

describe('an empty graph', () => {
  test('has no rows and no commits', () => {
    for (const log of ['', '\n', '\r\n \n']) {
      const graph = load(log)
      const view = graph.view()
      expect(graph.commitCount).toBe(0)
      expect(view.rowCount).toBe(0)
      expect(view.rows(0, 0)).toEqual(new Int32Array(0))
      expect(view.recommendedWidth).toBe(0)
      expect(view.setLongLinesHidden(false)).toEqual([])
      expect(graph.hashOf(0)).toBeUndefined()
      expect(graph.indexOf('a'.repeat(40))).toBeUndefined()
    }
  }, LIMIT_MS)

  test('throws OutOfRange for a row', () => {
    const view = load('').view()
    expect(errorOf(() => view.rows(0, 1))).toMatchObject({ code: 'OutOfRange' })
    expect(errorOf(() => view.rows(1, 0))).toMatchObject({ code: 'OutOfRange' })
  }, LIMIT_MS)

  test('accepts refs, because their commits are only not loaded', () => {
    expect(load('', `${'a'.repeat(40)} refs/heads/main\n`).commitCount).toBe(0)
  }, LIMIT_MS)
})

test('a log of 1 commit gives a row with only a dot', () => {
  const [row, ...others] = unpackRows(rowsOf(load(`${'a'.repeat(40)} 1\n`).view()))
  expect(others).toEqual([])
  expect(row).toEqual({ commit: 0, head: 0, dot: { column: 0, color: 0, highlighted: false }, lines: [] })
}, LIMIT_MS)

test('a log where every parent is missing gives each commit a line down with an arrow', () => {
  const random = new Random(1)
  const commits = Array.from({ length: 500 }, () => `${random.hash(40)} 1 ${random.hash(40)} ${random.hash(40)}\n`)
  const view = load(commits.join('')).view()
  for (const hidden of [true, false]) {
    view.setLongLinesHidden(hidden)
    for (const [i, row] of unpackRows(rowsOf(view)).entries()) {
      const own = row.lines.filter((line) => line.direction === 'down' && line.column === row.dot.column)
      const above = row.lines.filter((line) => line.terminal)
      // The last row has no row below it to hold the arrows.
      expect(own.length).toBe(i < 499 ? 2 : 0)
      expect(above.length).toBe(i > 0 ? 2 : 0)
      expect(above.every((line) => line.arrow && line.direction === 'down')).toBe(true)
    }
  }
}, LIMIT_MS)

test('rows with count 0 gives an empty array at every row and at the end', () => {
  const view = load(makeHistory(1, 50).log).view()
  for (let start = 0; start <= view.rowCount; start++) expect(view.rows(start, 0)).toEqual(new Int32Array(0))
  expect(errorOf(() => view.rows(view.rowCount + 1, 0))).toMatchObject({ code: 'OutOfRange' })
}, LIMIT_MS)

describe('maxBytes', () => {
  test('of 1 MiB with a log of 100000 commits throws TooLarge', () => {
    const { log } = makeHistory(2, 100_000)
    const loader = Graph.begin(0, { wasm, maxBytes: MIB })
    expect(errorOf(() => loader.push(bytesOf(log)))).toMatchObject({ code: 'TooLarge' })
    expect(errorOf(() => loader.finish())).toMatchObject({ code: 'EngineFailed' })
  }, LIMIT_MS)

  test('loads a small log at the exact size it needs, and throws TooLarge 1 byte below', () => {
    const { log, refs, hashes } = makeHistory(3, 200)
    const fits = (maxBytes: number): boolean => {
      try {
        load(log, refs, { maxBytes }).free()
        return true
      } catch (error) {
        expect(error).toMatchObject({ code: 'TooLarge' })
        return false
      }
    }
    let [tooSmall, enough] = [0, MIB]
    expect(fits(tooSmall)).toBe(false)
    expect(fits(enough)).toBe(true)
    for (let step = 0; step < 20 && enough - tooSmall > 1; step++) {
      const middle = Math.floor((tooSmall + enough) / 2)
      if (fits(middle)) enough = middle
      else tooSmall = middle
    }
    expect(enough - tooSmall).toBe(1)

    const graph = load(log, refs, { maxBytes: enough })
    expect(graph.commitCount).toBe(hashes.length)
    for (const [i, hash] of hashes.entries()) expect(graph.indexOf(hash)).toBe(i)
    expect(errorOf(() => load(log, refs, { maxBytes: enough - 1 }))).toMatchObject({ code: 'TooLarge' })
  }, LIMIT_MS)
})

test('two graphs that are alive at once do not disturb each other', () => {
  const histories = [makeHistory(4, 700), makeHistory(5, 900)] as const
  const alone = histories.map(({ log, refs }) => rowsOf(load(log, refs).view()))

  const loaders = histories.map(() => Graph.begin(0, { wasm, hashSeed: 1n }))
  const inputs = histories.map(({ log }) => bytesOf(log))
  for (let at = 0; at < Math.max(...inputs.map((bytes) => bytes.length)); at += 1000) {
    for (const [i, loader] of loaders.entries()) loader.push(inputs[i]!.subarray(at, at + 1000))
  }
  const graphs = loaders.map((loader, i) => loader.finish(bytesOf(histories[i]!.refs)))
  const views = graphs.map((graph) => graph.view())
  for (const [i, view] of views.entries()) expect(rowsOf(view)).toEqual(alone[i]!)
  for (const [i, graph] of graphs.entries()) {
    expect(graph.indexOf(histories[i]!.hashes[0]!)).toBe(0)
    expect(graph.indexOf(histories[1 - i]!.hashes[0]!)).toBeUndefined()
  }

  graphs[0]!.free()
  expect(errorOf(() => views[0]!.rows(0, 1))).toMatchObject({ code: 'EngineFailed' })
  expect(rowsOf(views[1]!)).toEqual(alone[1]!)
  expect(graphs[1]!.hashOf(899)).toBe(histories[1].hashes[899])
}, LIMIT_MS)

test('every call after free throws EngineFailed', () => {
  const { log, hashes } = makeHistory(6, 20)
  const graph = load(log)
  const view = graph.view()
  graph.free()
  const calls: (() => unknown)[] = [
    () => graph.view(),
    () => graph.indexOf(hashes[0]!),
    () => graph.hashOf(0),
    () => view.rows(0, 1),
    () => view.rows(0, 0),
    () => view.rowOf(0),
    () => view.recommendedWidth,
    () => view.setLongLinesHidden(false),
  ]
  for (const call of calls) expect(errorOf(call)).toMatchObject({ code: 'EngineFailed' })
}, LIMIT_MS)
