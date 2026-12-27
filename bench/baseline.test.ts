// Copyright 2000-2022 JetBrains s.r.o. and contributors. Use of this source code is governed by the Apache 2.0 license.
// Copyright 2000-2016 JetBrains s.r.o.
// Copyright 2000-2014 JetBrains s.r.o.
// Ported from JetBrains intellij-community, platform/vcs-log/graph/test/com/intellij/vcs/log/graph/{GraphStrUtils.java,impl/permanent/{GraphBuilderTest.kt,GraphLayoutBuilderTest.java}} at e1b5653ac017b94f518479abd5c943349709fc6b. Translated to TypeScript and changed.
import { describe, expect, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import type { WasmArray } from '../loader/dist/array.js'
import { EDGE_NOT_LOADED } from '../loader/dist/core.js'
import { Engine } from '../loader/dist/engine.js'
import { EngineError, Graph } from '../loader/dist/index.js'
import { makeHistory } from '../loader/test/history.ts'
import { BadRecord, buildEdges, findHeads, orderLanes, parse, type Edges } from './baseline.ts'
import { loadBaseline, loadWasm, parsePieces } from './loads.ts'
import { MODES } from './results.ts'

const SEED = 1
const HISTORIES = 150
const LIMIT_MS = 360_000
const HASH_DIGITS = 40

const GRAPH_PAIRS = [
  'duplicateParents',
  'manyDownNodes',
  'manyNodes',
  'manyUpNodes',
  'notFullGraph',
  'oneNode',
  'oneNodeNotFullGraph',
  'parentsOrder',
  'simple',
]
const LAYOUT_PAIRS = ['headsOrder', 'manyNodes', 'notFullGraph', 'oneNode', 'oneNodeNotFullGraph']

interface Fixture {
  ids: string[]
  /** The names of the parents that no line of the file has, in order of first sight. */
  notLoaded: string[]
  edges: Edges
}

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text)
const fixtureText = (path: string): string =>
  readFileSync(new URL(`../fixtures/data/${path}.txt`, import.meta.url), 'utf8').trimEnd()

function readFixture(path: string): Fixture {
  const commits = fixtureText(path)
    .split('\n')
    .map((line) => {
      const [name = '', links = ''] = line.trimEnd().split('|-')
      return { name, parents: links.split(' ').filter((link) => link !== '') }
    })
  const ids = commits.map(({ name }) => name)
  const widen = (name: string): string => name.padStart(HASH_DIGITS, '0')
  const log = commits.map(({ name, parents }) => `${[widen(name), 1, ...parents.map(widen)].join(' ')}\n`).join('')
  const known = new Set(ids)
  const notLoaded = [...new Set(commits.flatMap(({ parents }) => parents))].filter((name) => !known.has(name))
  return { ids, notLoaded, edges: buildEdges(parse(bytesOf(log), SEED)) }
}

function graphText({ ids, notLoaded, edges: { start, node, kind } }: Fixture): string {
  return ids
    .map((_, row) => {
      const texts: string[] = []
      for (let i = start[row]!; i < start[row + 1]!; i++) {
        const other = node[i]!
        if (kind[i] === EDGE_NOT_LOADED) texts.push(`${row}:n:${-parseInt(notLoaded[-2 - other]!, 16)}_N`)
        else texts.push(`${Math.min(row, other)}:${Math.max(row, other)}:n_U`)
      }
      return `${row}_U|-${texts.join(' ')}`
    })
    .join('\n')
}

function layoutText({ ids, edges }: Fixture): string {
  const heads = [...findHeads(edges)].sort((a, b) => (ids[a]! < ids[b]! ? -1 : 1))
  const lanes = orderLanes(edges, Int32Array.from(heads))
  return Array.from(lanes, (lane) => `${lane}|-${heads.findLast((head) => lanes[head]! <= lane)}`).join('\n')
}

describe('graphBuilder', () => {
  test.each(GRAPH_PAIRS)('%s', (name) => {
    expect(graphText(readFixture(`graphBuilder/${name}_in`))).toBe(fixtureText(`graphBuilder/${name}_out`))
  })
})

describe('layoutBuilder', () => {
  test.each(LAYOUT_PAIRS)('%s', (name) => {
    expect(layoutText(readFixture(`layoutBuilder/${name}_in`))).toBe(fixtureText(`layoutBuilder/${name}_out`))
  })
})

// 0 gives the whole input at once. A piece of 7 bytes cuts every line, and the tables start small and grow.
const PIECE_SIZES = [0, 7, 5000]

interface Loaded {
  answer: number[]
  start: number[]
  node: number[]
  kind: number[]
}

function baselineResult(bytes: Uint8Array, pieceBytes: number): Loaded {
  const { commits, edges, checksum } = loadBaseline(bytes, SEED, pieceBytes)
  const { start, node, kind } = buildEdges(parsePieces(bytes, SEED, pieceBytes))
  return { answer: [commits, edges, checksum], start: [...start], node: [...node], kind: [...kind] }
}

function engineResult(bytes: Uint8Array, pieceBytes = 0): Loaded {
  let arrays: number[][] = []
  const call = Engine.prototype.call
  Engine.prototype.call = function (name, ...args) {
    const result = call.call(this, name, ...args)
    if (name === 'bg_build_graph') arrays = (args.slice(-3) as WasmArray<Int32Array>[]).map(({ values }) => [...values])
    return result
  }
  try {
    const { commits, edges, checksum } = loadWasm(bytes, SEED, pieceBytes)
    const [start = [], node = [], kind = []] = arrays
    return { answer: [commits, edges, checksum], start, node, kind }
  } finally {
    Engine.prototype.call = call
  }
}

test('150 made-up histories give the same commits, edges and lanes as the engine, whole and in pieces', () => {
  for (let seed = 0; seed < HISTORIES; seed++) {
    const bytes = bytesOf(makeHistory(seed, seed * 20).log)
    const wanted = engineResult(bytes)
    expect({ seed, ...engineResult(bytes, 5000) }).toEqual({ seed, ...wanted })
    for (const pieceBytes of PIECE_SIZES) {
      expect({ seed, pieceBytes, ...baselineResult(bytes, pieceBytes) }).toEqual({ seed, pieceBytes, ...wanted })
    }
  }
}, LIMIT_MS)

test('the engine parses a whole input in one call, and a streamed one piece by piece', () => {
  const bytes = bytesOf(makeHistory(2, 15_000).log)
  expect(bytes.length).toBeGreaterThan(MODES.streamed)
  const call = spyOn(Engine.prototype, 'call')
  try {
    const countParses = (pieceBytes: number): number => {
      call.mockClear()
      loadWasm(bytes, SEED, pieceBytes)
      return call.mock.calls.filter(([name]) => name === 'bg_parse_chunk').length
    }
    // The last call is for a line with no line end.
    expect(countParses(MODES.whole)).toBe(2)
    expect(countParses(MODES.streamed)).toBe(Math.ceil(bytes.length / MODES.streamed) + 1)
  } finally {
    call.mockRestore()
  }
}, LIMIT_MS)

test('the time of a load includes making the empty graph, as it does in the other two engines', () => {
  const pauseMs = 50
  const { begin } = Graph
  const slow = spyOn(Graph, 'begin').mockImplementation((...args) => {
    Bun.sleepSync(pauseMs)
    return begin.apply(Graph, args)
  })
  try {
    expect(loadWasm(bytesOf(`${'a'.repeat(HASH_DIGITS)} 1\n`), SEED, 0).parse.wallNs).toBeGreaterThanOrEqual(pauseMs * 1e6)
  } finally {
    slow.mockRestore()
  }
}, LIMIT_MS)

const [A, B, C, D, E] = ['a', 'b', 'c', 'd', 'e'].map((digit) => digit.repeat(HASH_DIGITS))
const LONG = 'd'.repeat(64)
const DIGITS = '1234567890'.repeat(HASH_DIGITS / 10)

test.each([
  ['missing parents in another order than the one they were first seen in', `${A} 1 ${C}\n${B} 1 ${E} ${D} ${C}\n`],
  ['missing parents around one that is loaded', `${A} 1 ${E} ${C}\n${B} 1 ${C} ${D} ${E}\n${D} 1\n`],
  ['no line end', `${A} 1 ${B}\n${B} 1`],
  ['blank lines, spaces and carriage returns', `\n${A}  1  ${B} \r\n  \n${B} -5\r\n`],
  ['a parent given twice', `${A} 1 ${B} ${B}\n${B} 1\n`],
  ['64 digits', `${LONG} 1\n`],
  ['the largest time', `${A} 9223372036854775807\n`],
  ['no commits', ''],
  ['no time', `${A} 1\n${B}\n${C} \r\n`],
  ['two parents and no time', `${A}  ${C} ${B}\n${C} ${B}\n${B}\n`],
  ['a parent of only digits and no time', `${A}  ${DIGITS} ${B}\n${DIGITS}\n`],
  ['a parent that starts with digits and no time', `${A}  12${'c'.repeat(HASH_DIGITS - 2)}\n`],
  ['a time that is too long', `${A} 1\n${B} 99999999999999999999 ${C}\n${C} -9223372036854775809\n`],
])('takes what the engine takes: %s', (_, text) => {
  const wanted = engineResult(bytesOf(text))
  for (const pieceBytes of PIECE_SIZES) expect(baselineResult(bytesOf(text), pieceBytes)).toEqual(wanted)
})

test('reads a time that is missing or too long as 0', () => {
  const times = ['1700000000', '-5', '', '99999999999999999999', '-9223372036854775809', '9223372036854775807', DIGITS]
  const log = times.map((time, row) => `${row}${'e'.repeat(HASH_DIGITS - 1)} ${time}\n`).join('')
  const { count, time } = parse(bytesOf(log), SEED)
  expect([...time.subarray(0, count)]).toEqual([1700000000, -5, 0, 0, 0, 2 ** 63, 0])
})

test.each([
  ['a short hash', `${A} 1\nabc 1\n`],
  ['a capital letter', `${A} 1\n${'B'.repeat(HASH_DIGITS)} 1\n`],
  ['a byte above 127', `${A} 1\n${'b'.repeat(HASH_DIGITS - 2)}é 1\n`],
  ['a time that is not a number', `${A} 1\n${B} 1x\n`],
  ['a time of only a minus', `${A} 1\n${B} -\n`],
  ['a time as long as a hash with a minus', `${A} 1\n${B} -${DIGITS.slice(1)}\n`],
  ['a time as long as a hash of the other size', `${A} 1\n${B} ${'1'.repeat(64)}\n${C} 1\n`],
  ['a commit given twice', `${A} 1\n\n${A} 1\n`],
  ['a parent above its child', `${A} 1\n${B} 1 ${A}\n`],
  ['a commit that is its own parent', `${A} 1\n${B} 1 ${B}\n`],
  ['a parent of another size', `${A} 1\n${B} 1 ${LONG}\n`],
  ['a commit of another size', `${A} 1\n${LONG} 1\n`],
  ['a bad second parent', `${A} 1\n${B} 1 ${C} x\n`],
])('refuses what the engine refuses, on the same line and in the same words: %s', (_, text) => {
  const errorOf = (load: typeof loadBaseline, pieceBytes: number): unknown => {
    try {
      load(bytesOf(text), SEED, pieceBytes)
    } catch (error) {
      if (error instanceof BadRecord || (error instanceof EngineError && error.code === 'BadRecord')) {
        return { line: error.line, message: error.message }
      }
      throw error
    }
    return 'no error'
  }
  const wanted = errorOf(loadWasm, 0)
  expect(wanted).toEqual({ line: expect.any(Number), message: expect.any(String) })
  for (const pieceBytes of PIECE_SIZES) expect(errorOf(loadBaseline, pieceBytes)).toEqual(wanted)
})
