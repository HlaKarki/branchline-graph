import { expect, test } from 'bun:test'
import { colorOf, Graph, unpackRows, type Line, type Row, type View } from '../src/index.js'
import { Random, makeHistory } from './history.js'
import { NONE, bytesOf, wasm } from './support.js'

const HISTORIES = 200
const MOST_COMMITS = 3000
const LIMIT_MS = 60_000

const ROW_INTS = 3
const ELEMENT_INTS = 8

/** The packed rows of a view in one array, with the start of each row and the end. */
interface Packed {
  words: Int32Array
  starts: number[]
}

function readAll(view: View): Packed {
  const words = view.rows(0, view.rowCount)
  const starts = [0]
  for (let at = 0; at < words.length; ) {
    at += ROW_INTS + words[at + 2]! * ELEMENT_INTS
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
      const column = words[at + 1]!
      const [a, b, target, kind] = [words[at + 4], words[at + 5], words[at + 6], words[at + 7]]
      const isDot = (words[at]! & 1) === 0
      if (isDot) dots++
      // A line that starts or ends in this row belongs to its dot.
      const owner = isDot || a === row || b === row ? 'dot' : `${a} ${b} ${target} ${kind}`
      const other = owners.get(column) ?? owner
      if (column < 0 || other !== owner) expect({ row, column, owner }).toEqual({ row, column, owner: other })
      owners.set(column, owner)
    }
    if (dots !== 1) expect({ row, dots }).toEqual({ row, dots: 1 })
    // One element in two columns is a clash too.
    const names = [...owners.values()]
    if (new Set(names).size !== names.length) expect({ row, names }).toEqual({ row, names: [...new Set(names)] })
  }
}

function assertColors(rows: Row[]): void {
  const colors = new Set(rows.flatMap(({ dot, lines }) => [dot.color, ...lines.map((line) => line.color)]))
  expect(colors.has(NONE)).toBe(false)
  for (const color of colors) {
    const channels = colorOf(color) ?? [0, 0, 0]
    expect(channels.every((value) => Number.isInteger(value) && value >= 0 && value <= 255)).toBe(true)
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
      const loader = Graph.begin(0, { wasm, hashSeed: BigInt(seed) })
      loader.push(bytesOf(log))
      const graph = loader.finish(bytesOf(refs))
      const view = graph.view()
      let step = 'commit numbers'
      try {
        assertNumbers(graph, view, hashes)
        for (const hidden of [true, false]) {
          step = `long lines ${hidden ? 'hidden' : 'shown'}`
          view.setLongLinesHidden(hidden)
          const packed = readAll(view)
          const rows = unpackRows(packed.words)
          expect(rows.map((row) => row.commit)).toEqual(hashes.map((_, i) => i))
          assertLinesArrive(rows)
          assertColumns(packed)
          assertColors(rows)
          assertWindows(view, packed, random)
        }
      } catch (cause) {
        throw new Error(`Seed ${seed}, ${size} commits, ${step}: ${(cause as Error).message}`, { cause })
      }
      graph.free()
    }
  },
  LIMIT_MS,
)
