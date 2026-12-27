// Ported from JetBrains intellij-community, platform/vcs-log/graph/test/com/intellij/vcs/log/graph/{GraphStrUtils.java,impl/permanent/{GraphBuilderTest.kt,GraphLayoutBuilderTest.java}} at e1b5653ac017b94f518479abd5c943349709fc6b.
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { EngineError } from '../loader/dist/index.js'
import { EDGE_NOT_LOADED } from '../loader/dist/rows.js'
import { makeHistory } from '../loader/test/history.ts'
import { BadRecord, buildEdges, findHeads, orderLanes, parse, type Edges } from './baseline.ts'
import { loadBaseline, loadWasm, type Load } from './loads.ts'

const SEED = 1
const HISTORIES = 150
const LIMIT_MS = 60_000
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

const answerOf = ({ commits, edges, checksum }: Load): number[] => [commits, edges, checksum]

test('150 made-up histories give the same commits, edges and lanes as the engine', () => {
  for (let seed = 0; seed < HISTORIES; seed++) {
    const bytes = bytesOf(makeHistory(seed, seed * 20).log)
    expect({ seed, answer: answerOf(loadBaseline(bytes, SEED)) }).toEqual({ seed, answer: answerOf(loadWasm(bytes, SEED)) })
  }
}, LIMIT_MS)

const [A, B, C] = ['a', 'b', 'c'].map((digit) => digit.repeat(HASH_DIGITS))
const LONG = 'd'.repeat(64)

test.each([
  ['no line end', `${A} 1 ${B}\n${B} 1`],
  ['blank lines, spaces and carriage returns', `\n${A}  1  ${B} \r\n  \n${B} -5\r\n`],
  ['a parent given twice', `${A} 1 ${B} ${B}\n${B} 1\n`],
  ['64 digits', `${LONG} 1\n`],
  ['the largest time', `${A} 9223372036854775807\n`],
  ['no commits', ''],
])('takes what the engine takes: %s', (_, text) => {
  expect(answerOf(loadBaseline(bytesOf(text), SEED))).toEqual(answerOf(loadWasm(bytesOf(text), SEED)))
})

test.each([
  ['a short hash', `${A} 1\nabc 1\n`],
  ['a capital letter', `${A} 1\n${'B'.repeat(HASH_DIGITS)} 1\n`],
  ['a byte above 127', `${A} 1\n${'b'.repeat(HASH_DIGITS - 2)}é 1\n`],
  ['no time', `${A} 1\n${B}\n`],
  ['a time that is not a number', `${A} 1\n${B} 1x\n`],
  ['a time of only a minus', `${A} 1\n${B} -\n`],
  ['a time that is too long', `${A} 1\n${B} 99999999999999999999\n`],
  ['a commit given twice', `${A} 1\n\n${A} 1\n`],
  ['a parent above its child', `${A} 1\n${B} 1 ${A}\n`],
  ['a commit that is its own parent', `${A} 1\n${B} 1 ${B}\n`],
  ['a parent of another size', `${A} 1\n${B} 1 ${LONG}\n`],
  ['a commit of another size', `${A} 1\n${LONG} 1\n`],
  ['a bad second parent', `${A} 1\n${B} 1 ${C} x\n`],
])('refuses what the engine refuses, on the same line: %s', (_, text) => {
  const lineOf = (load: (bytes: Uint8Array, seed: number) => Load): unknown => {
    try {
      load(bytesOf(text), SEED)
    } catch (error) {
      if (error instanceof BadRecord || (error instanceof EngineError && error.code === 'BadRecord')) return error.line
      throw error
    }
    return 'no error'
  }
  expect(lineOf(loadBaseline)).toBe(lineOf(loadWasm))
  expect(lineOf(loadBaseline)).toBeNumber()
})
