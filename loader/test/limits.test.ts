import { describe, expect, spyOn, test } from 'bun:test'
import { Engine } from '../src/engine.js'
import { EngineError, Graph, unpackRows, type BeginOptions, type View, type ViewOptions } from '../src/index.js'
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

/** Counts the bytes that the engine holds, and notes what each allocation would take that number to. */
function trackMemory() {
  const { alloc, free } = Engine.prototype
  const memory = { used: 0, peak: 0, asked: [] as number[], failAt: 0, stop: () => {} }
  const allocs = spyOn(Engine.prototype, 'alloc').mockImplementation(function (this: Engine, bytes: number) {
    memory.asked.push(memory.used + bytes)
    if (memory.asked.length === memory.failAt) throw new EngineError('TooLarge', 'No room.')
    const ptr = alloc.call(this, bytes)
    memory.used += bytes
    memory.peak = Math.max(memory.peak, memory.used)
    return ptr
  })
  const frees = spyOn(Engine.prototype, 'free').mockImplementation(function (this: Engine, ptr: number, bytes: number) {
    free.call(this, ptr, bytes)
    memory.used -= bytes
  })
  memory.stop = () => {
    allocs.mockRestore()
    frees.mockRestore()
  }
  return memory
}

test('a view that runs out of memory gives back what it took, and the graph and an older view still work', () => {
  const { log, refs, hashes } = makeHistory(7, 300)
  const options: ViewOptions = {
    heads: hashes.map((_, commit) => commit).filter((commit) => commit % 10 === 0),
    matching: bytesOf(hashes.filter((_, commit) => commit % 3 > 0).join('\n')),
    firstParent: true,
  }
  const memory = trackMemory()
  const prepare = (maxBytes: number) => {
    Object.assign(memory, { used: 0, peak: 0, failAt: 0 })
    const graph = load(log, refs, { maxBytes })
    const older = graph.view()
    older.rows(0, older.rowCount)
    memory.asked = []
    return { graph, older, held: memory.used }
  }

  try {
    const whole = prepare(2 ** 30)
    const peakBefore = memory.peak
    const rows = rowsOf(whole.older)
    expect(whole.graph.view(options).rowCount).toBeGreaterThan(0)
    const asked = memory.asked
    // A budget can only stop an allocation that takes the total higher than all before it.
    const peaks = asked.flatMap((total, i) => (total > Math.max(0, ...asked.slice(0, i)) ? [{ call: i + 1, total }] : []))
    expect(peaks[0]!.total).toBeGreaterThan(peakBefore)
    // The last allocation is the 16 bytes of the view, made after the scratch arrays are gone.
    expect(peaks.map(({ call }) => call)).toEqual(asked.slice(1).map((_, i) => i + 1))

    const failures = [
      ...peaks.map(({ call, total }) => ({ call, maxBytes: total - 1, failAt: 0 })),
      { call: asked.length, maxBytes: 2 ** 30, failAt: asked.length },
    ]
    for (const { call, maxBytes, failAt } of failures) {
      const { graph, older, held } = prepare(maxBytes)
      memory.failAt = failAt
      expect(errorOf(() => graph.view(options))).toMatchObject({ code: 'TooLarge' })
      expect(memory.asked.length).toBe(call)
      expect(memory.used).toBe(held)
      memory.failAt = 0
      expect(rowsOf(older)).toEqual(rows)
      expect(graph.indexOf(hashes[5]!)).toBe(5)
      graph.view().free()
    }
  } finally {
    memory.stop()
  }
}, LIMIT_MS)

test('a commit question that runs out of memory gives back what it took, and the graph still answers', () => {
  const { log, refs, hashes } = makeHistory(7, 300)
  const graph = load(log, refs)
  const heads = hashes.map((_, commit) => commit).filter((commit) => commit % 10 === 0)
  const questions: (() => unknown)[] = [
    () => {
      const set = graph.reachableFrom(heads)
      const has = hashes.map((_, commit) => set.has(commit))
      set.free()
      return has
    },
    () => graph.children(200),
    () => graph.containingHeads(200),
  ]
  const memory = trackMemory()
  try {
    for (const ask of questions) {
      Object.assign(memory, { used: 0, asked: [], failAt: 0 })
      const answer = ask()
      const allocations = memory.asked.length
      expect(allocations).toBeGreaterThan(1)
      for (let call = 1; call <= allocations; call++) {
        Object.assign(memory, { used: 0, asked: [], failAt: call })
        expect(errorOf(ask)).toMatchObject({ code: 'TooLarge' })
        expect(memory.asked.length).toBe(call)
        expect(memory.used).toBe(0)
      }
      memory.failAt = 0
      expect(ask()).toEqual(answer)
    }
  } finally {
    memory.stop()
  }
}, LIMIT_MS)

describe('a view takes less than 8 times as long for 4 times as many', () => {
  const hashOf = (commit: number) => commit.toString(16).padStart(40, '0')

  /** The log of a graph, and the commits to match so that a hidden commit sits on each line. */
  interface Shape {
    log: string
    matching: Uint8Array
  }

  function shapeOf(parents: readonly number[][], isMatched: (commit: number) => boolean): Shape {
    const log = parents.map((own, commit) => `${[hashOf(commit), 1, ...own.map(hashOf)].join(' ')}\n`)
    const matching = parents.flatMap((_, commit) => (isMatched(commit) ? [hashOf(commit)] : []))
    return { log: log.join(''), matching: bytesOf(matching.join('\n')) }
  }

  const merge = (size: number): Shape => {
    const middle = Array.from({ length: size }, (_, i) => 1 + i)
    const parents = [middle, ...middle.map((commit) => [commit + size]), ...middle.map(() => [])]
    return shapeOf(parents, (commit) => commit === 0 || commit > size)
  }

  const fan = (size: number): Shape => {
    const children = Array.from({ length: size }, (_, i) => i)
    const parents = [...children.map((commit) => [commit + size]), ...children.map(() => [2 * size]), []]
    return shapeOf(parents, (commit) => commit < size || commit === 2 * size)
  }

  function timeOf(graph: Graph, options: ViewOptions): number {
    const from = performance.now()
    const view = graph.view(options)
    const time = performance.now() - from
    view.free()
    return time
  }

  for (const [name, shapeFor] of [['parents of a merge', merge], ['children of a commit', fan]] as const) {
    test(name, () => {
      const sides = [20_000, 80_000].map((size) => {
        const { log, matching } = shapeFor(size)
        return { graph: load(log), matching }
      })
      const filters = [() => ({ firstParent: true }), (matching: Uint8Array) => ({ matching })]
      for (const filter of filters) {
        const quickest = [Infinity, Infinity]
        for (let run = 0; run < 7; run++) {
          for (const [i, { graph, matching }] of sides.entries()) {
            quickest[i] = Math.min(quickest[i]!, timeOf(graph, filter(matching)))
          }
        }
        expect(quickest[1]! / quickest[0]!).toBeLessThan(8)
      }
      for (const { graph } of sides) graph.free()
    }, LIMIT_MS)
  }
})
