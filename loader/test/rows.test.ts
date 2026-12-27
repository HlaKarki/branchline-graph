import { expect, test } from 'bun:test'
import { Graph, unpackRows } from '../src/index.js'
import { NONE, CoreDriver, bytesOf, wasm, widen } from './support.js'

const NO_ARROWS = [30, 1, 2 ** 31 - 1]

test('unpackRows gives each commit of a history its dot and its lines', () => {
  const loader = Graph.begin(0, { wasm })
  loader.push(bytesOf(widen('a 6 b c\nb 5 d\nc 4 d\nd 3 e\ne 2 f\nf 1\n')))
  const rows = unpackRows(loader.finish().view().rows(0, 6))
  expect(rows.map((row) => row.commit)).toEqual([0, 1, 2, 3, 4, 5])
  expect(rows.map((row) => row.head)).toEqual([0, 0, 0, 0, 0, 0])
  const line = { style: 'solid', arrow: false, terminal: false, highlighted: false } as const
  expect(rows[0]).toEqual({
    commit: 0,
    head: 0,
    dot: { column: 0, color: 0, highlighted: false },
    lines: [
      { ...line, column: 0, otherColumn: 0, direction: 'down', color: 0 },
      { ...line, column: 0, otherColumn: 1, direction: 'down', color: 2 },
    ],
  })
  expect(rows[2]?.dot).toEqual({ column: 1, color: 2, highlighted: false })
  expect(rows[5]?.lines).toEqual([{ ...line, column: 0, otherColumn: 0, direction: 'up', color: 0 }])
})

// The core writes these rows, so a layout constant that changes there and not in rows.ts fails here.
test('unpackRows reads every flag that the core writes', () => {
  // The commits 800, 900 and 700 are not in the graph, so their lines end in an arrow.
  const core = new CoreDriver({
    start: [0, 2, 5, 7],
    node: [1, 800, 0, 2, 900, 1, 700],
    kind: [1, 2, 1, 0, 4, 0, 3],
  })
  const line = { arrow: false, terminal: false, color: NONE, highlighted: false } as const
  const end = { ...line, arrow: true, terminal: true } as const
  const row = { head: NONE, dot: { column: 0, color: NONE, highlighted: false } }
  expect(unpackRows(core.rows([1, 1, 1], NO_ARROWS))).toEqual([
    {
      ...row,
      commit: 0,
      lines: [
        { ...line, column: 0, otherColumn: 0, direction: 'down', style: 'dashed' },
        { ...line, column: 0, otherColumn: 1, direction: 'down', style: 'solid' },
      ],
    },
    {
      ...row,
      commit: 1,
      lines: [
        { ...line, column: 0, otherColumn: 0, direction: 'up', style: 'dashed' },
        { ...line, column: 0, otherColumn: 0, direction: 'down', style: 'solid' },
        { ...line, column: 0, otherColumn: 1, direction: 'down', style: 'dashed' },
        { ...end, column: 1, otherColumn: 1, direction: 'down', style: 'solid' },
        { ...line, column: 1, otherColumn: 0, direction: 'up', style: 'solid' },
        { ...line, column: 2, otherColumn: 0, direction: 'down', style: 'dashed' },
        { ...end, column: 2, otherColumn: 2, direction: 'up', style: 'dashed' },
      ],
    },
    {
      ...row,
      commit: 2,
      lines: [
        { ...line, column: 0, otherColumn: 0, direction: 'up', style: 'solid' },
        { ...line, column: 0, otherColumn: 2, direction: 'up', style: 'dashed' },
        { ...end, column: 1, otherColumn: 1, direction: 'down', style: 'dashed' },
        { ...line, column: 1, otherColumn: 0, direction: 'up', style: 'dashed' },
      ],
    },
  ])
})

test('unpackRows reads the style and highlight bits that the core does not write yet', () => {
  const flags = [1 | 32, 1 | 2 | 64, 64]
  const packed = Int32Array.of(4, 2, 3, ...flags.flatMap((flag, i) => [flag, i, i + 5, 9, NONE, NONE, NONE, NONE]))
  expect(unpackRows(packed)).toEqual([
    {
      commit: 4,
      head: 2,
      dot: { column: 2, color: 9, highlighted: true },
      lines: [
        { column: 0, otherColumn: 5, direction: 'up', style: 'dotted', arrow: false, terminal: false, color: 9, highlighted: false },
        { column: 1, otherColumn: 6, direction: 'down', style: 'solid', arrow: false, terminal: false, color: 9, highlighted: true },
      ],
    },
  ])
})

test('unpackRows gives no rows for an empty array', () => {
  expect(unpackRows(new Int32Array(0))).toEqual([])
})
