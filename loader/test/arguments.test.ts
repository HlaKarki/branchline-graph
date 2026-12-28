import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import { CommitSet, Graph, GraphLoader, View, colorOf, unpackRows } from '../src/index.js'
import { TIME_LIMIT, bytesOf, errorOf, wasm } from './support.js'

setDefaultTimeout(TIME_LIMIT)

const HASHES = ['a'.repeat(40), 'b'.repeat(40)] as const
const LOG = `${HASHES[0]} 2 ${HASHES[1]}\n${HASHES[1]} 1\n`
const REFS = `${HASHES[0]} refs/heads/main\n`

/** What each value looks like in a message. */
const VALUES: [value: unknown, text: string][] = [
  [undefined, 'undefined'],
  [null, 'null'],
  [true, 'true'],
  [5, '5'],
  [5n, '5n'],
  ['5', 'a string'],
  [Symbol('5'), 'Symbol(5)'],
  [[5], 'a value of type Array'],
  [{}, 'a value of type Object'],
  [Object.create(null), 'a value of type Object'],
  [() => 5, 'a value of type Function'],
  [Promise.resolve(5), 'a value of type Promise'],
  [new Blob([LOG]), 'a value of type Blob'],
  [bytesOf(LOG).buffer, 'a value of type ArrayBuffer'],
  [new DataView(new ArrayBuffer(4)), 'a value of type DataView'],
  [new Uint8Array(4), 'a value of type Uint8Array'],
  [new Uint16Array(4), 'a value of type Uint16Array'],
  [new Int32Array(4), 'a value of type Int32Array'],
]

const isNumber = (value: unknown) => typeof value === 'number'
const isUndefined = (value: unknown) => value === undefined

/** Calls `run` with every value but the ones that `takes` accepts. */
function expectRefusals(rule: string, takes: (value: unknown) => boolean, run: (value: never) => unknown): void {
  for (const [value, text] of VALUES) {
    if (takes(value)) continue
    const { code, message } = errorOf(() => run(value as never))
    expect({ code, message }).toEqual({ code: 'OutOfRange', message: `${rule}, not ${text}.` })
  }
}

function load(): Graph {
  const loader = Graph.begin(0, { wasm })
  loader.push(bytesOf(LOG))
  return loader.finish(bytesOf(REFS))
}

describe('a value of the wrong type throws OutOfRange with what the call takes, and changes nothing', () => {
  test('push', () => {
    const loader = Graph.begin(0, { wasm })
    const isBytes = (value: unknown) => value instanceof Uint8Array
    expectRefusals('push takes the bytes of the log as a Uint8Array', isBytes, (value) => loader.push(value))
    loader.push(bytesOf(LOG))
    expect(loader.finish().commitCount).toBe(2)
  })

  test('finish', () => {
    const loader = Graph.begin(0, { wasm })
    loader.push(bytesOf(LOG))
    const takes = (value: unknown) => isUndefined(value) || value instanceof Uint8Array
    expectRefusals('finish takes the bytes of the refs as a Uint8Array', takes, (value) => loader.finish(value))
    const [row] = unpackRows(loader.finish(bytesOf(REFS)).view().rows(0, 1))
    expect(row).toEqual(unpackRows(load().view().rows(0, 1))[0]!)
    expect(row?.dot.color).not.toBe(0)
  })

  test('Graph.begin', () => {
    const begin = (options: object) => Graph.begin(0, { wasm, ...options })
    const isRoot = (value: unknown) => isUndefined(value) || isNumber(value)
    expectRefusals('The repository number must be 0 or a positive integer', isRoot, (value) => Graph.begin(value, { wasm }))
    const isObject = (value: unknown) => isUndefined(value) || (typeof value === 'object' && value !== null)
    expectRefusals('The options must be an object', isObject, (value) => Graph.begin(0, value))
    expectRefusals('maxBytes must be a number from 0', isRoot, (maxBytes) => begin({ maxBytes }))
    expectRefusals('pieceBytes must be a positive integer or Infinity', isRoot, (pieceBytes) => begin({ pieceBytes }))
    const isSeed = (value: unknown) => isUndefined(value) || typeof value === 'bigint'
    expectRefusals(`hashSeed must be a bigint from 0 to ${2n ** 64n - 1n}`, isSeed, (hashSeed) => begin({ hashSeed }))
    const isWasm = (value: unknown) => isUndefined(value) || value instanceof ArrayBuffer || ArrayBuffer.isView(value)
    const rule = 'The wasm option takes the bytes of graph.wasm or its compiled module'
    expectRefusals(rule, isWasm, (value) => Graph.begin(0, { wasm: value }))
  })

  test('indexOf and hashOf', () => {
    const graph = load()
    const isString = (value: unknown) => typeof value === 'string'
    expectRefusals('indexOf takes a hash as a string', isString, (value) => graph.indexOf(value))
    expectRefusals('A commit number must be a number', isNumber, (value) => graph.hashOf(value))
    expect(graph.hashOf(graph.indexOf(HASHES[1])!)).toBe(HASHES[1])
  })

  test('the methods of a view', () => {
    const view = load().view()
    const isBoolean = (value: unknown) => typeof value === 'boolean'
    expectRefusals('The first row must be a number', isNumber, (value) => view.rows(value, 1))
    expectRefusals('The number of rows must be a number', isNumber, (value) => view.rows(0, value))
    expectRefusals('The first row must be a number', isNumber, (value) => view.draw(value, 1))
    expectRefusals('The number of rows must be a number', isNumber, (value) => view.draw(0, value))
    expectRefusals('A commit number must be a number', isNumber, (value) => view.rowOf(value))
    expectRefusals('setLongLinesHidden takes true or false', isBoolean, (value) => view.setLongLinesHidden(value))
    expect(view.setLongLinesHidden(true)).toEqual([])
    expect(unpackRows(view.rows(0, 2)).map(({ commit }) => commit)).toEqual([0, 1])
  })

  test('unpackRows and colorOf', () => {
    const isInts = (value: unknown) => value instanceof Int32Array
    expectRefusals('unpackRows takes the Int32Array that rows returns', isInts, unpackRows)
    expectRefusals('A colour number must be an integer of 32 bits', isNumber, colorOf)
  })

  test('view', () => {
    const graph = load()
    const isObject = (value: unknown) => isUndefined(value) || (typeof value === 'object' && value !== null)
    expectRefusals('The options must be an object', isObject, (value) => graph.view(value))
    const isArray = (value: unknown) => isUndefined(value) || Array.isArray(value)
    expectRefusals('heads takes an array of commit numbers', isArray, (heads) => graph.view({ heads }))
    const isBytes = (value: unknown) => isUndefined(value) || value instanceof Uint8Array
    const rule = 'matching takes the output of git log --format=%H as a Uint8Array'
    expectRefusals(rule, isBytes, (matching) => graph.view({ matching }))
    const isBoolean = (value: unknown) => isUndefined(value) || typeof value === 'boolean'
    expectRefusals('firstParent takes true or false', isBoolean, (firstParent) => graph.view({ firstParent }))
    expect(graph.view({ heads: [0], firstParent: true }).rowCount).toBe(2)
  })
})

test('the commit questions', () => {
  const graph = load()
  const set = graph.reachableFrom([0])
  expectRefusals('children takes a commit number of this graph', isNumber, (value) => graph.children(value))
  expectRefusals('containingHeads takes a commit number of this graph', isNumber, (value) => graph.containingHeads(value))
  expectRefusals('heads takes an array of commit numbers', Array.isArray, (value) => graph.reachableFrom(value))
  expectRefusals('A commit number must be a number', isNumber, (value) => set.has(value))
  for (const index of [-1, 2, 0.5, NaN, Infinity]) {
    for (const call of ['children', 'containingHeads'] as const) {
      const { code, message } = errorOf(() => graph[call](index))
      expect({ code, message }).toEqual({
        code: 'OutOfRange',
        message: `${call} takes a commit number of this graph, not ${index}.`,
      })
    }
  }
  expect(() => graph.reachableFrom([0, 2])).toThrow('A head must be a commit number of this graph, not 2.')
  const sparse = Object.assign(new Array<number>(2), { 1: 0 })
  expect(() => graph.reachableFrom(sparse)).toThrow('A head must be a commit number of this graph, not undefined.')
  expect(graph.children(1)).toEqual([0])
  expect(graph.containingHeads(1)).toEqual([0])
  expect(set.size).toBe(2)
})

test('Graph.begin and view refuse an array and a view of bytes as options', () => {
  const graph = load()
  const options: [value: unknown, type: string][] = [
    [null, 'null'],
    [[0], 'a value of type Array'],
    [[], 'a value of type Array'],
    [bytesOf(LOG), 'a value of type Uint8Array'],
    [new Int32Array(1), 'a value of type Int32Array'],
    [new DataView(new ArrayBuffer(4)), 'a value of type DataView'],
  ]
  const calls = [(value: never) => Graph.begin(0, value), (value: never) => graph.view(value)]
  for (const [value, type] of options) {
    for (const call of calls) {
      const { code, message } = errorOf(() => call(value as never))
      expect({ code, message }).toEqual({ code: 'OutOfRange', message: `The options must be an object, not ${type}.` })
    }
  }
})

test('view refuses a head that is not a commit number of the graph, and the graph still works', () => {
  const graph = load()
  const heads: [value: unknown, text: string][] = [
    [-1, '-1'],
    [1.5, '1.5'],
    [NaN, 'NaN'],
    [graph.commitCount, '2'],
    ['0', 'a string'],
    [0n, '0n'],
    [undefined, 'undefined'],
  ]
  for (const [head, text] of heads) {
    const { code, message } = errorOf(() => graph.view({ heads: [0, head as number] }))
    expect({ code, message }).toEqual({
      code: 'OutOfRange',
      message: `A head must be a commit number of this graph, not ${text}.`,
    })
  }
  const sparse = Object.assign(new Array<number>(2), { 1: 0 })
  expect(() => graph.view({ heads: sparse })).toThrow('A head must be a commit number of this graph, not undefined.')
  expect(graph.view({ heads: [1, 1] }).rowCount).toBe(1)
})

test('view names the first line of matching that is not a hash, and the graph still works', () => {
  const graph = load()
  const [first] = HASHES
  const lines: [text: string, line: number][] = [
    ['nope', 1],
    [`${first}\n\n${first.toUpperCase()}\n`, 3],
    [`${first}\n${'a'.repeat(64)}\n`, 2],
    [`${first} ${first}`, 1],
    [` ${first}`, 1],
    [`${first}\n${first}\0`, 2],
    ['\0\0\0\0', 1],
  ]
  for (const [text, line] of lines) {
    const error = errorOf(() => graph.view({ matching: bytesOf(text) }))
    expect({ code: error.code, line: error.line, message: error.message }).toEqual({
      code: 'OutOfRange',
      line,
      message: `Line ${line} of matching is not a commit hash. Write it with: git log --no-show-signature --format=%H`,
    })
  }
  expect(graph.view({ matching: Buffer.from(`${first}\n`) }).rowCount).toBe(1)
})

test('colorOf refuses a number that is not an integer of 32 bits', () => {
  for (const value of [NaN, Infinity, 1.5, 2 ** 31, -(2 ** 31) - 1]) {
    const { code, message } = errorOf(() => colorOf(value))
    expect({ code, message }).toEqual({ code: 'OutOfRange', message: `A colour number must be an integer of 32 bits, not ${value}.` })
  }
  for (const value of [2 ** 31 - 1, -(2 ** 31)]) expect(colorOf(value)).toHaveLength(3)
})

test('begin refuses a pieceBytes that would drop the input or never end', () => {
  for (const pieceBytes of [NaN, 0, -1, 0.5, -Infinity]) {
    const { code, message } = errorOf(() => Graph.begin(0, { wasm, pieceBytes }))
    expect({ code, message }).toEqual({
      code: 'OutOfRange',
      message: `pieceBytes must be a positive integer or Infinity, not ${pieceBytes}.`,
    })
  }
  for (const pieceBytes of [1, Infinity]) {
    const loader = Graph.begin(0, { wasm, pieceBytes })
    loader.push(bytesOf(LOG))
    expect(loader.finish().commitCount).toBe(2)
  }
})

test('arrays from another realm work, as test runners and frames make them', () => {
  const bytes = runInNewContext(`new Uint8Array([${bytesOf(LOG)}])`) as Uint8Array
  expect(bytes instanceof Uint8Array).toBe(false)
  const loader = Graph.begin(0, { wasm })
  loader.push(bytes)
  expect(loader.finish().commitCount).toBe(2)
  const packed = runInNewContext(`new Int32Array([${load().view().rows(0, 2)}])`) as Int32Array
  expect(unpackRows(packed)).toEqual(unpackRows(load().view().rows(0, 2)))
})

test('new says which call makes the object', () => {
  const made: [type: unknown, message: string][] = [
    [Graph, 'Make a Graph with Graph.begin.'],
    [GraphLoader, 'Make a GraphLoader with Graph.begin.'],
    [View, 'Make a View with graph.view().'],
    [CommitSet, 'Make a CommitSet with graph.reachableFrom().'],
  ]
  for (const [type, message] of made) {
    const Type = type as new () => unknown
    expect(errorOf(() => new Type())).toMatchObject({ code: 'OutOfRange', message })
  }
})
