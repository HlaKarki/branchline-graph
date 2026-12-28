import { describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test'
import type { WasmArray } from '../src/array.js'
import {
  EDGE_NOT_LOADED,
  ELEMENT_COLOR,
  ELEMENT_DOWN,
  ELEMENT_INTS,
  ELEMENT_KIND,
  ELEMENT_TARGET,
  ELEMENT_UP,
  FLAG_ARROW,
  FLAG_LINE,
  HIDDEN_LIMITS,
  NONE,
  ROW_INTS,
  SHOWN_LIMITS,
} from '../src/core.js'
import { Engine } from '../src/engine.js'
import { Graph, unpackRows, type View } from '../src/index.js'
import { recommendedWidth } from '../src/width.js'
import { makeHistory } from './history.js'
import { CoreDriver, TIME_LIMIT, bytesOf, checksum, errorOf, wasm, widen } from './support.js'

setDefaultTimeout(TIME_LIMIT)

// Row 0 merges rows 1 and 2, and both of them start from row 3.
const MERGE = widen('a 6 b c\nb 5 d\nc 4 d\nd 3 e\ne 2 f\nf 1\n')
const MERGE_EDGES = {
  start: [0, 2, 4, 6, 9, 11, 12],
  node: [1, 2, 0, 3, 0, 3, 2, 1, 4, 3, 5, 4],
  kind: Array<number>(12).fill(0),
}

function load(log: string, refs = '', options = {}): Graph {
  const loader = Graph.begin(0, { wasm, ...options })
  loader.push(bytesOf(log))
  return loader.finish(bytesOf(refs))
}

function hash(letter: string): string {
  return letter.repeat(40)
}

function counterHash(value: number, digits = 40): string {
  return value.toString(16).padStart(digits, '0')
}

/** Each commit has the next one as its parent. */
function chain(commits: number, digits = 40): string[] {
  return Array.from({ length: commits }, (_, row) => {
    const parent = row + 1 < commits ? counterHash(row + 1, digits) : ''
    return `${counterHash(row, digits)} ${commits - row} ${parent}\n`
  })
}

/** Every commit but the last one has the last one as its parent, so all their lines pass the rows below. */
function star(commits: number): string {
  const lines = Array.from({ length: commits - 1 }, (_, row) => `${counterHash(row)} 9 ${counterHash(commits - 1)}\n`)
  return `${lines.join('')}${counterHash(commits - 1)} 1\n`
}

interface PackedElement {
  isLine: boolean
  isArrow: boolean
  color: number
  up: number
  down: number
  target: number
  kind: number
}

function elementsOf(packed: Int32Array): { commit: number; head: number; elements: PackedElement[] }[] {
  const rows = []
  for (let at = 0; at < packed.length; ) {
    const [commit = 0, head = 0, count = 0] = packed.subarray(at, at + ROW_INTS)
    const elements = Array.from({ length: count }, (_, i) => {
      const element = packed.subarray(at + ROW_INTS + i * ELEMENT_INTS)
      return {
        isLine: (element[0]! & FLAG_LINE) !== 0,
        isArrow: (element[0]! & FLAG_ARROW) !== 0,
        color: element[ELEMENT_COLOR]!,
        up: element[ELEMENT_UP]!,
        down: element[ELEMENT_DOWN]!,
        target: element[ELEMENT_TARGET]!,
        kind: element[ELEMENT_KIND]!,
      }
    })
    rows.push({ commit, head, elements })
    at += ROW_INTS + count * ELEMENT_INTS
  }
  return rows
}

describe('a history of 6 commits with one merge', () => {
  test('keeps its commits, and hashes and commit numbers agree', () => {
    const graph = load(MERGE)
    expect(graph.commitCount).toBe(6)
    for (const [row, letter] of [...'abcdef'].entries()) {
      expect(graph.indexOf(hash(letter))).toBe(row)
      expect(graph.hashOf(row)).toBe(hash(letter))
    }
  })

  test('gives packed rows that match the core on the same edges', () => {
    const packed = load(MERGE).view().rows(0, 6)
    const uncolored = new CoreDriver(MERGE_EDGES).rows([1, 1, 2, 1, 1, 1], HIDDEN_LIMITS)
    expect(packed.length).toBe(uncolored.length)
    const places = (rows: Int32Array) => elementsOf(rows).map(({ elements }) => elements.map(({ up, down }) => [up, down]))
    expect(places(packed)).toEqual(places(uncolored))
    const dots = elementsOf(packed).map(({ elements }) => elements.filter((element) => !element.isLine).length)
    expect(dots).toEqual([1, 1, 1, 1, 1, 1])
  })

  test('gives the same rows when it arrives one byte at a time', () => {
    const loader = Graph.begin(0, { wasm })
    const byte = new Uint8Array(1)
    for (const value of bytesOf(MERGE)) {
      byte[0] = value
      loader.push(byte)
    }
    expect(loader.finish().view().rows(0, 6)).toEqual(load(MERGE).view().rows(0, 6))
  })

  test('gives the same rows with no final line end', () => {
    expect(load(MERGE.trimEnd()).view().rows(0, 6)).toEqual(load(MERGE).view().rows(0, 6))
  })

  test('has the row of a commit at its commit number', () => {
    const view = load(MERGE).view()
    expect(view.rowCount).toBe(6)
    for (let index = 0; index < 6; index++) expect(view.rowOf(index)).toBe(index)
    for (const index of [-1, 6, 0.5, NaN, Infinity]) expect(view.rowOf(index)).toBeUndefined()
  })

  test('gives the dot on the row of main the colour number of its name', () => {
    const graph = load(MERGE, `${hash('a')} refs/heads/main\n${hash('c')} refs/heads/dev\n`)
    const [top] = elementsOf(graph.view().rows(0, 1))
    expect(top?.elements.at(-1)).toMatchObject({ isLine: false, color: 3343801, up: 0, down: NONE })
  })
})

test('a line to a commit that is not loaded has the number of that commit as its target', () => {
  const [row] = elementsOf(load(widen('a 9 1 2\nb 8\n')).view().rows(0, 2))
  expect(row?.elements.map(({ target, kind }) => [target, kind])).toEqual([
    [-2, EDGE_NOT_LOADED],
    [-3, EDGE_NOT_LOADED],
    [NONE, NONE],
  ])
})

test('a history with refs has the lanes, heads and colours that the core test worked out by hand', () => {
  const log = widen('a 9 c\nb 8 d\nc 7 d 1\nd 6 f\n1 5 e\ne 4 f\nf 3 9\n2 2\n')
  const refs = [
    'a HEAD',
    'a refs/heads/main',
    'b refs/heads/dev',
    'd refs/tags/v1',
    'e refs/remotes/origin/topic',
    '9 refs/heads/gone',
  ]
  const [topic, main, dev] = [714722566, 3343801, 99349]
  const calls = spyOn(Engine.prototype, 'call')
  let graph: Graph
  let layoutCall: Parameters<Engine['call']> | undefined
  try {
    graph = load(log, refs.map((ref) => ref.replace(/^./, (letter) => hash(letter))).join('\n'))
    layoutCall = calls.mock.calls.find(([name]) => name === 'bg_build_layout')
  } finally {
    calls.mockRestore()
  }
  const lanes = layoutCall?.[6] as WasmArray<Uint32Array>
  expect([...lanes.values]).toEqual([2, 4, 2, 2, 3, 1, 1, 5])

  const view = graph.view()
  view.setLongLinesHidden(false)
  const rows = elementsOf(view.rows(0, 8))

  expect(rows.map((row) => row.commit)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
  expect(rows.map((row) => row.head)).toEqual([0, 1, 0, 0, 0, 5, 5, 7])
  expect(rows.map((row) => row.elements.at(-1)?.color)).toEqual([main, dev, main, main, 3, topic, topic, 0])
  const lines = rows.flatMap((row) => row.elements.filter((element) => element.isLine))
  const colors = new Set(lines.map(({ up, down, color }) => `${up} to ${down === NONE ? 'none' : down}: ${color}`))
  expect([...colors].sort()).toEqual([
    `0 to 2: ${main}`,
    `1 to 3: ${dev}`,
    `2 to 3: ${main}`,
    '2 to 4: 3',
    `3 to 6: ${main}`,
    '4 to 5: 3',
    `5 to 6: ${topic}`,
    `6 to none: ${topic}`,
  ])
})

describe('a line of 35 rows gives the packed rows that the core test pins', () => {
  // Commit 0 has the parents 35 and 1, each other commit has the next one, and commit 36 has one that is not loaded.
  const log = Array.from({ length: 37 }, (_, row) => {
    const parents = row === 0 ? [35, 1] : [row + 1]
    return `${counterHash(row)} 1 ${parents.map((parent) => counterHash(parent)).join(' ')}\n`
  }).join('')

  test('hidden, as a view starts', () => {
    const view = load(log).view()
    const all = view.rows(0, 37)
    expect(all.length).toBe(1031)
    expect(checksum(all)).toBe(191867711)
    // prettier-ignore
    expect([...view.rows(1, 1)]).toEqual([
      1, 0, 5,
      15, 0, 0, 0, 0, 35, NONE, 0,
      1, 0, 0, 0, 0, 35, NONE, 0,
      1, 1, 0, 2, 0, 1, NONE, 0,
      3, 1, 0, 2, 1, 2, NONE, 0,
      0, 1, NONE, 2, 1, NONE, NONE, NONE,
    ])
    // prettier-ignore
    expect([...view.rows(34, 1)]).toEqual([
      34, 0, 5,
      3, 0, 0, 0, 0, 35, NONE, 0,
      13, 0, 0, 0, 0, 35, NONE, 0,
      1, 1, 0, 2, 33, 34, NONE, 0,
      3, 1, 0, 2, 34, 35, NONE, 0,
      0, 1, NONE, 2, 34, NONE, NONE, NONE,
    ])
  })

  test('shown', () => {
    const view = load(log).view()
    view.setLongLinesHidden(false)
    const all = view.rows(0, 37)
    expect(all.length).toBe(1543)
    expect(checksum(all)).toBe(1607390783)
    // prettier-ignore
    expect([...view.rows(1, 1)]).toEqual([
      1, 0, 5,
      7, 0, 0, 0, 0, 35, NONE, 0,
      1, 0, 0, 0, 0, 35, NONE, 0,
      1, 1, 0, 2, 0, 1, NONE, 0,
      3, 1, 1, 2, 1, 2, NONE, 0,
      0, 1, NONE, 2, 1, NONE, NONE, NONE,
    ])
    // prettier-ignore
    expect([...view.rows(34, 1)]).toEqual([
      34, 0, 5,
      3, 0, 0, 0, 0, 35, NONE, 0,
      5, 0, 0, 0, 0, 35, NONE, 0,
      1, 1, 1, 2, 33, 34, NONE, 0,
      3, 1, 0, 2, 34, 35, NONE, 0,
      0, 1, NONE, 2, 34, NONE, NONE, NONE,
    ])
  })
})

test.each([
  { rows: 29, visible: [1, 28], arrows: [] },
  { rows: 30, visible: [1, 29], arrows: [1, 29] },
  { rows: 999, visible: [1, 998], arrows: [1, 998] },
  { rows: 1000, visible: [1, 250, 750, 999], arrows: [1, 250, 750, 999] },
  { rows: 1500, visible: [1, 250, 1250, 1499], arrows: [1, 250, 1250, 1499] },
])('with long lines shown, the visible parts of a line of $rows rows end at $visible and its arrows are at $arrows', ({ rows, visible, arrows }) => {
  const log = chain(rows + 1)
  log[0] = `${counterHash(0)} 1 ${counterHash(rows)} ${counterHash(1)}\n`
  const view = load(log.join('')).view()
  view.setLongLinesHidden(false)
  const here = elementsOf(view.rows(0, rows + 1)).slice(1, rows).map(({ commit, elements }) => {
    const parts = elements.filter(({ isLine, up, down }) => isLine && up === 0 && down === rows)
    return { commit, isVisible: parts.length > 0, hasArrow: parts.some(({ isArrow }) => isArrow) }
  })
  const shown = here.filter(({ isVisible }) => isVisible).map(({ commit }) => commit)
  const isEnd = (row: number) => !shown.includes(row - 1) || !shown.includes(row + 1)
  expect(shown.filter(isEnd)).toEqual([...visible])
  expect(here.filter(({ hasArrow }) => hasArrow).map(({ commit }) => commit)).toEqual([...arrows])
})

test('branches with accents and mixed case take their lanes in the order that the core test pins', () => {
  // Branch i is on commit i, and its line runs down to commit 8 + i, so row 7 shows all 8 lines side by side.
  const names = ['Éb', 'z', 'b10', 'été', 'éa', 'B2', 'Été', 'b2']
  const heads = names.map((_, i) => `${counterHash(i)} 2 ${counterHash(8 + i)}\n`)
  const roots = names.map((_, i) => `${counterHash(8 + i)} 1\n`)
  const refs = names.map((name, i) => `${counterHash(i)} refs/heads/${name}\n`)
  const view = load([...heads, ...roots].join(''), refs.join('')).view()
  const [row] = elementsOf(view.rows(7, 1))
  const down = row?.elements.filter(({ isLine, up }, i, all) => isLine && all.findIndex((other) => other.up === up) === i)
  expect(down?.map(({ up }) => up)).toEqual([5, 7, 2, 1, 4, 0, 6, 3])
})

describe('bad input', () => {
  test('a bad record throws BadRecord with its line, and the loader stops', () => {
    const loader = Graph.begin(0, { wasm })
    const error = errorOf(() => loader.push(bytesOf(MERGE.replace(' 3 ', ' three '))))
    expect(error.code).toBe('BadRecord')
    expect(error.line).toBe(4)
    expect(error.message).toBe(
      'Line 4 is not a commit record, repeats a commit, or lists a commit below its parent. ' +
        'Expected: <hash> <commit time> <parent hashes>, in the order of git log --date-order',
    )
    expect(errorOf(() => loader.push(bytesOf('')))).toMatchObject({ code: 'EngineFailed' })
    expect(errorOf(() => loader.finish())).toMatchObject({ code: 'EngineFailed' })
  })

  test('the line of a bad record counts empty lines and earlier pushes', () => {
    const loader = Graph.begin(0, { wasm })
    loader.push(bytesOf(`${hash('a')} 1\n\n${hash('b')}`))
    loader.push(bytesOf(` 1\n\r\nbad`))
    expect(errorOf(() => loader.finish())).toMatchObject({ code: 'BadRecord', line: 5 })
  })

  test('a bad ref line throws BadRef with its line, and the loader stops', () => {
    const loader = Graph.begin(0, { wasm })
    loader.push(bytesOf(MERGE))
    const refs = bytesOf(`${hash('a')} refs/heads/main\n\n${hash('b')}\n`)
    const error = errorOf(() => loader.finish(refs))
    expect(error).toMatchObject({ code: 'BadRef', line: 3 })
    expect(error.message).toBe('Line 3 of the refs is not a ref. Expected: <hash> <full ref name>')
    expect(errorOf(() => loader.finish())).toMatchObject({ code: 'EngineFailed' })
  })

  test('a log past maxBytes throws TooLarge, and the loader stops', () => {
    const loader = Graph.begin(0, { wasm, maxBytes: 100_000 })
    expect(errorOf(() => loader.push(bytesOf(chain(5000).join(''))))).toMatchObject({ code: 'TooLarge' })
    expect(errorOf(() => loader.finish())).toMatchObject({ code: 'EngineFailed' })
  })

  test('begin refuses a maxBytes or a root that it cannot use', () => {
    for (const maxBytes of [-1, NaN]) {
      const error = errorOf(() => Graph.begin(0, { wasm, maxBytes }))
      expect(error.code).toBe('OutOfRange')
      expect(error.message).toBe(`maxBytes must be a number from 0, not ${maxBytes}.`)
    }
    for (const root of [-1, 0.5, NaN]) {
      const error = errorOf(() => Graph.begin(root, { wasm }))
      expect(error.code).toBe('OutOfRange')
      expect(error.message).toBe(`The repository number must be 0 or a positive integer, not ${root}.`)
    }
  })

  test('begin refuses bytes that are not a graph.wasm file', () => {
    for (const source of [bytesOf('<!doctype html>'), new Uint8Array(0), new ArrayBuffer(8)]) {
      const error = errorOf(() => Graph.begin(0, { wasm: source }))
      expect(error.code).toBe('EngineFailed')
      expect(error.message).toBe('Cannot start graph.wasm. The wasm option takes the bytes of the file or its compiled module.')
      expect(error.cause).toBeInstanceOf(Error)
    }
  })

  test('begin does not blame the wasm option when the file in the package cannot start', () => {
    const cause = new RangeError('Out of memory')
    const { Instance } = WebAssembly
    WebAssembly.Instance = class extends Instance {
      constructor(module: WebAssembly.Module) {
        super(module)
        throw cause
      }
    }
    try {
      const error = errorOf(() => Graph.begin())
      expect(error).toMatchObject({ code: 'EngineFailed', message: 'Cannot start graph.wasm: Out of memory' })
      expect(error.cause).toBe(cause)
    } finally {
      WebAssembly.Instance = Instance
    }
  })
})

test('push and finish after finish throw, and the graph still works', () => {
  const loader = Graph.begin(0, { wasm })
  loader.push(bytesOf(MERGE))
  const graph = loader.finish()
  const before = graph.view().rows(0, 6)
  const calls = spyOn(Engine.prototype, 'call')
  try {
    expect(errorOf(() => loader.push(bytesOf(`${hash('9')} 1\n`)))).toMatchObject({ code: 'EngineFailed' })
    expect(errorOf(() => loader.finish())).toMatchObject({ code: 'EngineFailed' })
    expect(calls).not.toHaveBeenCalled()
  } finally {
    calls.mockRestore()
  }
  expect(graph.indexOf(hash('f'))).toBe(5)
  expect(graph.view().rows(0, 6)).toEqual(before)
})

test('a log with no commits gives an empty graph', () => {
  for (const log of ['', '\n\r\n']) {
    const graph = load(log, `${hash('a')} refs/heads/main\n`)
    expect(graph.commitCount).toBe(0)
    expect(graph.indexOf(hash('a'))).toBeUndefined()
    expect(graph.hashOf(0)).toBeUndefined()
    const view = graph.view()
    expect(view.rows(0, 0)).toEqual(new Int32Array(0))
    expect(view.recommendedWidth).toBe(0)
    expect(view.setLongLinesHidden(false)).toEqual([])
  }
})

describe('input that fills the arrays the most', () => {
  test('one commit with 20000 parents loads with short and with long hashes', () => {
    for (const digits of [40, 64]) {
      const parents = Array.from({ length: 20_000 }, (_, i) => counterHash(i + 1, digits))
      const graph = load(`${counterHash(0, digits)} 1 ${parents.join(' ')}`)
      expect(graph.commitCount).toBe(1)
      expect(graph.hashOf(0)).toBe(counterHash(0, digits))
    }
  })

  test('a ref with a name of one letter and no line end loads', () => {
    expect(load(MERGE, `${hash('a')} x`).commitCount).toBe(6)
  })
})

describe('the seed of the hash table', () => {
  const LARGEST = 2n ** 64n - 1n

  function seedsIn(run: () => void): Map<string, Set<unknown>> {
    const seeds = new Map<string, Set<unknown>>()
    const place: Record<string, number> = { bg_parse_chunk: 3, bg_rehash: 2, bg_find_hash: 3, bg_parse_refs: 3 }
    const spy = spyOn(Engine.prototype, 'call')
    try {
      run()
      for (const [name, ...args] of spy.mock.calls) {
        if (name in place) seeds.set(name, (seeds.get(name) ?? new Set()).add(args[place[name]!]))
      }
    } finally {
      spy.mockRestore()
    }
    return seeds
  }

  const useAll = (options = {}) => () => {
    load(MERGE, `${hash('a')} refs/heads/main\n`, options).indexOf(hash('b'))
  }

  test('is one random number for all the calls of a graph', () => {
    const [first, second] = [seedsIn(useAll()), seedsIn(useAll())]
    expect(first.size).toBe(4)
    const drawn = [first, second].map((seeds) => new Set([...seeds.values()].flatMap((values) => [...values])))
    for (const seeds of drawn) expect(seeds.size).toBe(1)
    expect(drawn[0]).not.toEqual(drawn[1]!)
  })

  test('is hashSeed when the caller gives one', () => {
    for (const hashSeed of [0n, 5n, LARGEST]) {
      for (const seeds of seedsIn(useAll({ hashSeed })).values()) expect(seeds).toEqual(new Set([hashSeed]))
    }
  })

  test('changes nothing that a caller can see', () => {
    const log = MERGE + chain(3000).join('')
    const refs = `${hash('b')} refs/heads/side\n${counterHash(1)} refs/heads/main\n${counterHash(9)} refs/tags/v1\n`
    const seen = (hashSeed?: bigint) => {
      const graph = load(log, refs, { hashSeed })
      const view = graph.view()
      const hidden = view.rows(0, view.rowCount)
      const width = view.recommendedWidth
      view.setLongLinesHidden(false)
      const hashes = Array.from({ length: graph.commitCount }, (_, row) => graph.hashOf(row)!)
      const rows = hashes.map((text) => graph.indexOf(text))
      return { hidden, width, shown: view.rows(0, view.rowCount), hashes, rows, absent: graph.indexOf(hash('9')) }
    }
    const want = seen(0n)
    expect(want.hashes).toHaveLength(3006)
    expect(want.rows).toEqual([...want.rows.keys()])
    for (const seed of [1n, 2n ** 63n, LARGEST, undefined]) expect(seen(seed)).toEqual(want)
  })

  test('is random when hashSeed is undefined', () => {
    const [first, second] = [seedsIn(useAll({ hashSeed: undefined })), seedsIn(useAll({ hashSeed: undefined }))]
    expect(first.size).toBe(4)
    expect(first).not.toEqual(second)
  })

  test('is refused when it does not fit in 64 bits', () => {
    for (const hashSeed of [-1n, LARGEST + 1n]) {
      const error = errorOf(() => Graph.begin(0, { wasm, hashSeed }))
      expect(error.code).toBe('OutOfRange')
      expect(error.message).toBe(`hashSeed must be a bigint from 0 to ${LARGEST}, not ${hashSeed}n.`)
    }
  })
})

describe('indexOf and hashOf', () => {
  test('indexOf gives undefined for a hash that is not a loaded commit', () => {
    const graph = load(widen('a 2 b c\nb 1\n'))
    expect(graph.indexOf(hash('d'))).toBeUndefined()
    expect(graph.indexOf(hash('c'))).toBeUndefined()
  })

  test('indexOf gives undefined for a string that is not a whole lowercase hash', () => {
    const graph = load(MERGE)
    // The low byte of U+0161 is the letter a.
    const wrongLength = ['', 'a', hash('a').slice(1), `${hash('a')}a`, `${hash('a')}\n`, 'a'.repeat(64)]
    const wrongDigits = [hash('A'), hash('\u0161'), hash('g')]
    for (const text of [...wrongLength, ...wrongDigits]) expect(graph.indexOf(text)).toBeUndefined()
    expect(graph.indexOf(hash('a'))).toBe(0)
  })

  test('hashOf gives undefined for a number that is not a commit number', () => {
    const graph = load(MERGE)
    for (const index of [-1, 6, 0.5, NaN, Infinity, 2 ** 53]) expect(graph.hashOf(index)).toBeUndefined()
  })

  test('both take SHA-256 hashes', () => {
    const graph = load(chain(100, 64).join(''))
    for (let row = 0; row < 100; row++) {
      expect(graph.hashOf(row)).toBe(counterHash(row, 64))
      expect(graph.indexOf(counterHash(row, 64))).toBe(row)
    }
  })
})

describe('a view', () => {
  test('refuses a range that is not in the graph, and stays usable', () => {
    const view = load(MERGE).view()
    const ranges = [
      [0, 7],
      [6, 1],
      [7, 0],
      [-1, 1],
      [0, -1],
      [0.5, 1],
      [0, 1.5],
      [NaN, 1],
      [0, NaN],
      [0, Infinity],
      [2 ** 53, 1],
    ] as const
    for (const [start, count] of ranges) {
      expect(errorOf(() => view.rows(start, count))).toMatchObject({ code: 'OutOfRange' })
    }
    expect(view.rows(6, 0).length).toBe(0)
    expect(elementsOf(view.rows(5, 1))[0]?.commit).toBe(5)
  })

  test('gives rows that later calls do not change', () => {
    const view = load(star(300)).view()
    const first = view.rows(0, 1)
    const copy = first.slice()
    view.rows(0, 300)
    expect(first).toEqual(copy)
    expect(first.buffer.byteLength).toBe(first.byteLength)
  })

  test('recommends the width of the sampled rows', () => {
    const core = new CoreDriver(MERGE_EDGES)
    expect(load(MERGE).view().recommendedWidth).toBe(recommendedWidth(core.widths(HIDDEN_LIMITS)))
  })

  test('recommends another width when long lines show', () => {
    const commits = 100
    const last = commits - 1
    const edges = {
      start: [...Array(commits).keys(), 2 * last],
      node: [...Array<number>(last).fill(last), ...Array(last).keys()],
      kind: Array<number>(2 * last).fill(0),
    }
    const core = new CoreDriver(edges)
    const view = load(star(commits)).view()
    const hidden = view.recommendedWidth
    expect(hidden).toBe(recommendedWidth(core.widths(HIDDEN_LIMITS)))
    view.setLongLinesHidden(false)
    expect(view.recommendedWidth).toBe(recommendedWidth(core.widths(SHOWN_LIMITS)))
    expect(view.recommendedWidth).toBeGreaterThan(hidden)
  })

  test('names the rows to draw again when long lines change, and none when they do not', () => {
    const view = load(MERGE).view()
    expect(view.setLongLinesHidden(true)).toEqual([])
    expect(view.setLongLinesHidden(false)).toEqual([{ start: 0, end: 6 }])
    expect(view.setLongLinesHidden(false)).toEqual([])
    expect(view.setLongLinesHidden(true)).toEqual([{ start: 0, end: 6 }])
  })

  test('does not change another view of the same graph', () => {
    const graph = load(star(50))
    const [one, other] = [graph.view(), graph.view()]
    const before = other.rows(0, 50)
    one.setLongLinesHidden(false)
    expect(one.rows(0, 50)).not.toEqual(before)
    expect(other.rows(0, 50)).toEqual(before)
  })

  test('throws TooLarge for rows that do not fit in maxBytes, and stays usable', () => {
    const view = load(star(300), '', { maxBytes: 1_000_000 }).view()
    view.setLongLinesHidden(false)
    const top = view.rows(0, 1)
    expect(errorOf(() => view.rows(0, 300))).toMatchObject({ code: 'TooLarge' })
    expect(view.rows(0, 1)).toEqual(top)
  })

  test('and its width throw TooLarge when memory is full, and the graph stays usable', () => {
    const graph = load(star(300), '', { maxBytes: 200_000 })
    const view = graph.view()
    const others: View[] = []
    const fill = () => {
      for (;;) others.push(graph.view())
    }
    expect(errorOf(fill)).toMatchObject({ code: 'TooLarge' })
    expect(errorOf(() => view.recommendedWidth)).toMatchObject({ code: 'TooLarge' })
    expect(graph.hashOf(7)).toBe(counterHash(7))
    for (const other of others) other.free()
    expect(view.recommendedWidth).toBe(load(star(300)).view().recommendedWidth)
  })
})

describe('free', () => {
  const viewCalls: ((view: View) => unknown)[] = [
    (view) => view.rows(0, 0),
    (view) => view.rowOf(0),
    (view) => view.recommendedWidth,
    (view) => view.setLongLinesHidden(true),
  ]

  test('ends a graph and its views, and can be repeated', () => {
    const graph = load(MERGE)
    const view = graph.view()
    expect(view.recommendedWidth).toBeGreaterThan(0)
    graph.free()
    graph.free()
    expect(errorOf(() => graph.indexOf(hash('a')))).toMatchObject({ code: 'EngineFailed' })
    expect(errorOf(() => graph.indexOf('not a hash'))).toMatchObject({ code: 'EngineFailed' })
    expect(errorOf(() => graph.hashOf(0))).toMatchObject({ code: 'EngineFailed' })
    expect(errorOf(() => graph.hashOf(-1))).toMatchObject({ code: 'EngineFailed' })
    expect(errorOf(() => graph.view())).toMatchObject({ code: 'EngineFailed' })
    for (const call of viewCalls) expect(errorOf(() => call(view))).toMatchObject({ code: 'EngineFailed' })
    view.free()
    expect(graph.commitCount).toBe(6)
    expect(view.rowCount).toBe(6)
  })

  test('ends one view, can be repeated, and leaves the graph and its other views', () => {
    const graph = load(MERGE)
    const [view, other] = [graph.view(), graph.view()]
    view.rows(0, 6)
    view.free()
    view.free()
    for (const call of viewCalls) expect(errorOf(() => call(view))).toMatchObject({ code: 'EngineFailed' })
    expect(other.rows(0, 6).length).toBeGreaterThan(0)
    expect(graph.indexOf(hash('a'))).toBe(0)
  })

  test('gives the memory of a view back to the graph', () => {
    const graph = load(star(300), '', { maxBytes: 8_000_000 })
    for (let i = 0; i < 20; i++) {
      const view = graph.view()
      view.setLongLinesHidden(false)
      view.rows(0, 100)
      view.free()
    }
  })
})

describe('a history of 20000 commits', () => {
  const lines = chain(20_000)

  test('gives the same graph from one push and from one push per line', () => {
    const loader = Graph.begin(0, { wasm })
    for (const line of lines) loader.push(bytesOf(line))
    const graph = loader.finish()
    expect(graph.view().rows(0, 20_000)).toEqual(load(lines.join('')).view().rows(0, 20_000))
    for (let row = 0; row < 20_000; row += 7) expect(graph.indexOf(counterHash(row))).toBe(row)
  })

  test('grows its arrays a few times and not once per push', () => {
    const allocs = spyOn(Engine.prototype, 'alloc')
    try {
      const loader = Graph.begin(0, { wasm })
      for (const line of lines) loader.push(bytesOf(line))
      expect(allocs.mock.calls.length).toBeLessThan(200)
    } finally {
      allocs.mockRestore()
    }
  })
})

describe('commit questions', () => {
  // a is on a remote branch, b on main, d on a tag and e on HEAD, and no ref names c or f.
  const log = widen('a 6 c\nb 5 c\nc 4 e\nd 3 e\ne 2 f\nf 1\n')
  const refs = widen('e HEAD\nb refs/heads/main\na refs/remotes/origin/topic\nd refs/tags/v1\n')
  const COMMITS = [0, 1, 2, 3, 4, 5]

  test('children are the commits that name a commit as a parent, ascending', () => {
    const graph = load(log, refs)
    expect(COMMITS.map((commit) => graph.children(commit))).toEqual([[], [], [0, 1], [], [2, 3], [4]])
  })

  test('containingHeads names HEAD, local and remote branches, and no tag', () => {
    const graph = load(log, refs)
    const containing = COMMITS.map((commit) => graph.containingHeads(commit))
    expect(containing).toEqual([[0], [1], [0, 1], [], [0, 1, 4], [0, 1, 4]])
    const bare = load(log)
    expect(COMMITS.map((commit) => bare.containingHeads(commit))).toEqual(COMMITS.map(() => []))
  })

  test('reachableFrom holds the commits that a view of the same heads shows', () => {
    const graph = load(log, refs)
    for (const heads of [...COMMITS.map((commit) => [commit]), [], [3, 1], [2, 2]]) {
      const set = graph.reachableFrom(heads)
      const view = graph.view({ heads })
      const shown = COMMITS.map((commit) => view.rowOf(commit) !== undefined)
      expect(COMMITS.map((commit) => set.has(commit))).toEqual(shown)
      expect(set.size).toBe(view.rowCount)
    }
    const set = graph.reachableFrom([3])
    expect([set.size, COMMITS.filter((commit) => set.has(commit))]).toEqual([3, [3, 4, 5]])
    for (const index of [-1, 6, 1.5, NaN, Infinity, 2 ** 32 + 3]) expect(set.has(index)).toBe(false)
  })

  test('children takes a commit with thousands of children', () => {
    const graph = load(star(5000))
    expect(graph.children(4999)).toEqual(Array.from({ length: 4999 }, (_, commit) => commit))
    expect(graph.children(0)).toEqual([])
  })

  test('an empty graph has no commit to ask about', () => {
    const graph = load('')
    const set = graph.reachableFrom([])
    expect([set.size, set.has(0)]).toEqual([0, false])
    expect(errorOf(() => graph.children(0))).toMatchObject({ code: 'OutOfRange' })
    expect(errorOf(() => graph.containingHeads(0))).toMatchObject({ code: 'OutOfRange' })
    expect(errorOf(() => graph.reachableFrom([0]))).toMatchObject({ code: 'OutOfRange' })
  })

  test('a freed set, and every question of a freed graph, throw EngineFailed', () => {
    const graph = load(log, refs)
    const freed = graph.reachableFrom([0])
    freed.free()
    freed.free()
    expect(errorOf(() => freed.has(0))).toMatchObject({ code: 'EngineFailed' })
    expect(errorOf(() => freed.has(-1))).toMatchObject({ code: 'EngineFailed' })
    const set = graph.reachableFrom([0])
    expect(set.has(0)).toBe(true)
    graph.free()
    const calls: (() => unknown)[] = [
      () => graph.children(0),
      () => graph.children(-1),
      () => graph.containingHeads(0),
      () => graph.reachableFrom([0]),
      () => set.has(0),
    ]
    for (const call of calls) expect(errorOf(call)).toMatchObject({ code: 'EngineFailed' })
    set.free()
    expect(set.size).toBe(4)
  })

  test('containingHeads in memory that earlier calls used gives what a new graph gives', () => {
    // This history has 29 branches, so the answers differ from commit to commit.
    const history = makeHistory(16, 400)
    const commits = history.hashes.length
    const used = load(history.log, history.refs)
    const { alloc } = Engine.prototype
    /** Whether each block of one byte per commit held old values when the engine handed it out. */
    const old: boolean[] = []
    const answers = new Set<string>()
    for (let commit = 0; commit < commits; commit += 7) {
      const expected = load(history.log, history.refs).containingHeads(commit)
      answers.add(String(expected))
      // The walk from the last commit leaves its marks behind for the next call to find.
      used.containingHeads(commits - 1)
      const spy = spyOn(Engine.prototype, 'alloc').mockImplementation(function (this: Engine, bytes: number) {
        const ptr = alloc.call(this, bytes)
        if (bytes === commits) old.push(new Uint8Array(this.buffer, ptr, bytes).some((value) => value !== 0))
        return ptr
      })
      try {
        expect(used.containingHeads(commit)).toEqual(expected)
      } finally {
        spy.mockRestore()
      }
    }
    expect(old.length).toBeGreaterThan(0)
    expect(old).not.toContain(false)
    expect(answers.size).toBeGreaterThan(10)
  })
})
