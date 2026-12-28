import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { EDGE_NOT_LOADED, ELEMENT_COLUMN, ELEMENT_INTS, ELEMENT_KIND, ROW_COUNT, ROW_INTS } from '../src/core.js'
import { Graph, unpackRows, type Row, type View } from '../src/index.js'
import { textLines } from '../src/text.js'
import { makeHistory } from './history.js'
import { TIME_LIMIT, bytesOf, errorOf, wasm } from './support.js'

setDefaultTimeout(TIME_LIMIT)

const SEEDS = 100
const [UP, DOWN, LEFT, RIGHT] = [1, 2, 4, 8]
const STROKES: Record<string, number> = {
  '│': UP | DOWN,
  '╯': UP | LEFT,
  '╮': DOWN | LEFT,
  '┤': UP | DOWN | LEFT,
  '╰': UP | RIGHT,
  '╭': DOWN | RIGHT,
  '├': UP | DOWN | RIGHT,
  '┴': UP | LEFT | RIGHT,
  '┬': DOWN | LEFT | RIGHT,
}

interface DrawnRow {
  commit: number
  text: string
  /** The colour number of each character of `text`. */
  colors: number[]
  /** The connector lines between the row and the next one. */
  connectors: string[]
}

function load(log: string, refs = ''): Graph {
  const loader = Graph.begin(0, { wasm })
  loader.push(bytesOf(log))
  return loader.finish(bytesOf(refs))
}

function drawnRows(drawn: Int32Array): DrawnRow[] {
  const rows: DrawnRow[] = []
  for (const { commit, cells } of textLines(drawn)) {
    const text = String.fromCodePoint(...cells.filter((_, i) => i % 2 === 0))
    if (commit === undefined) rows.at(-1)!.connectors.push(text)
    else rows.push({ commit, text, colors: [...cells.filter((_, i) => i % 2 === 1)], connectors: [] })
  }
  return rows
}

const columnOf = (text: string, glyph: string): number => text.indexOf(glyph) / 2

/** Reads one connector line as pairs of a column above it and a column below it. */
function readConnector(text: string, isFromDot: (column: number) => boolean, isToDot: (column: number) => boolean): number[][] {
  const pairs: number[][] = []
  const cells = [...text]
  for (let at = 0; at < cells.length; at++) {
    const column = at >> 1
    if (at % 2 === 1) {
      if (cells[at] === '╲') pairs.push([column, column + 1])
      if (cells[at] === '╱') pairs.push([column + 1, column])
      continue
    }
    if (cells[at] === '│') pairs.push([column, column])
    if (cells[at] === ' ' || cells[at] === '│') continue

    const crosses: number[] = []
    const [tops, bottoms]: [number[], number[]] = [[], []]
    for (let end = false; !end; at += 2) {
      const [cell = '', after] = cells.slice(at, at + 2)
      const strokes = STROKES[cell] ?? 0
      if (cell === '┼') crosses.push(at >> 1)
      if (strokes & UP) tops.push(at >> 1)
      if (strokes & DOWN) bottoms.push(at >> 1)
      end = after !== '─'
      expect(cell === '─' || cell === '┼' || (strokes & RIGHT) !== 0).toBe(!end)
    }
    at -= 2
    // Every other cross is a line that passes, so only the one on the dot's own line can be where the lines meet.
    const hub = tops.length === 0 ? crosses.find(isFromDot) : bottoms.length === 0 ? crosses.find(isToDot) : undefined
    if (hub !== undefined) {
      tops.push(hub)
      bottoms.push(hub)
    }
    expect(Math.min(tops.length, bottoms.length)).toBe(1)
    for (const top of tops) for (const bottom of bottoms) pairs.push([top, bottom])
    for (const cross of crosses) if (cross !== hub) pairs.push([cross, cross])
  }
  return pairs
}

/** The pairs of a column in a row and a column in the next row that the picture joins, as sorted text. */
function readLinks(row: DrawnRow, next: DrawnRow): string[] {
  const from = columnOf(row.text, '●')
  const to = columnOf(next.text, '●')
  if (row.connectors.length === 0) {
    const columns = Math.min(row.text.length, next.text.length)
    return Array.from({ length: (columns + 1) >> 1 }, (_, column) => `${column} ${column}`).sort()
  }

  let paths = Array.from({ length: (row.text.length + 1) >> 1 }, (_, column) => [column, column])
  row.connectors.forEach((text, i) => {
    const later = row.connectors.slice(i + 1)
    const isFromDot = (column: number) => paths.some(([start, end]) => start === from && end === column)
    const isToDot = (column: number) =>
      later.reduce((at, line) => readConnector(line, () => false, () => false).find(([top]) => top === at)?.[1] ?? -1, column) === to
    const pairs = readConnector(text, isFromDot, isToDot)
    paths = pairs.flatMap(([top, bottom]) => {
      const starts = paths.filter(([, end]) => end === top)
      expect(starts.length).toBeGreaterThan(0)
      return starts.map(([start]) => [start!, bottom!])
    })
  })
  return [...new Set(paths.map((path) => path.join(' ')))].sort()
}

/** The columns of each row that have a line to a parent that is not loaded, which `unpackRows` does not tell. */
function notLoadedColumns(packed: Int32Array): Set<number>[] {
  const rows: Set<number>[] = []
  for (let at = 0; at < packed.length; ) {
    const elements = Array.from({ length: packed[at + ROW_COUNT]! }, (_, i) => at + ROW_INTS + i * ELEMENT_INTS)
    const lost = elements.filter((element) => packed[element + ELEMENT_KIND] === EDGE_NOT_LOADED)
    rows.push(new Set(lost.map((element) => packed[element + ELEMENT_COLUMN]!)))
    at += ROW_INTS + elements.length * ELEMENT_INTS
  }
  return rows
}

/** The glyph and the colour that a packed row asks for at each column. */
function wantedCells({ dot, lines }: Row, notLoaded: Set<number>): [glyph: string, color: number][] {
  const columns = 1 + Math.max(dot.column, ...lines.map(({ column }) => column))
  return Array.from({ length: columns }, (_, column) => {
    if (column === dot.column) return ['●', dot.color]
    const here = lines.filter((line) => line.column === column)
    const colors = new Set(here.map(({ color }) => color))
    expect(colors.size).toBe(1)
    const [color] = colors
    const [down, up] = (['down', 'up'] as const).map((direction) => here.find((line) => line.direction === direction))
    if (notLoaded.has(column)) return ['○', color!]
    if (down?.arrow) return [down.terminal ? '↓' : '▼', color!]
    if (up?.arrow) return [up.terminal ? '↑' : '▲', color!]
    return [down && up ? '│' : down ? '╷' : '╵', color!]
  })
}

/** Returns the glyphs it found in the rows. */
function expectSamePicture(view: View, name: string): Set<string> {
  const drawn = drawnRows(view.draw(0, view.rowCount))
  const packed = view.rows(0, view.rowCount)
  const rows = unpackRows(packed)
  const notLoaded = notLoadedColumns(packed)
  const glyphs = new Set<string>()
  expect(drawn.map(({ commit }) => commit)).toEqual(rows.map(({ commit }) => commit))
  for (let i = 0; i < rows.length; i++) {
    const { lines } = rows[i]!
    const { text } = drawn[i]!
    const cells = wantedCells(rows[i]!, notLoaded[i]!)
    const row = cells.map((cell) => cell.join(' ')).join(',   0, ')
    const drawnRow = [...text].map((glyph, at) => `${glyph} ${drawn[i]!.colors[at]}`).join(', ')
    if (drawnRow !== row) throw new Error(`${name}, row ${i}: wanted ${row}, and the picture shows ${drawnRow}`)
    for (const [glyph] of cells) glyphs.add(glyph)
    if (i + 1 === rows.length) break
    const links = lines.filter((line) => line.direction === 'down' && !line.terminal)
    const wanted = [...new Set(links.map(({ column, otherColumn }) => `${column} ${otherColumn}`))].sort()
    const found = readLinks(drawn[i]!, drawn[i + 1]!)
    if (found.join() !== wanted.join()) {
      const picture = [text, ...drawn[i]!.connectors, drawn[i + 1]!.text].join('\n')
      throw new Error(`${name}, row ${i}: wanted ${wanted}, and the picture shows ${found}\n${picture}`)
    }
  }
  return glyphs
}

describe('the picture', () => {
  test('shows the glyphs, the colours and the lines of the packed rows and no others', () => {
    const glyphs = new Set<string>()
    for (let seed = 0; seed < SEEDS; seed++) {
      const { log, refs } = makeHistory(seed, 200)
      const graph = load(log, refs)
      const view = graph.view()
      for (const hidden of [true, false]) {
        view.setLongLinesHidden(hidden)
        const found = expectSamePicture(view, `Seed ${seed}, long lines ${hidden ? 'hidden' : 'shown'}`)
        for (const glyph of found) glyphs.add(glyph)
      }
      graph.free()
    }
    expect([...glyphs].sort()).toEqual([...'●○│↑↓▲▼'].sort())
  }, 60_000)

  test('leads from each commit to its parents, to a cut or to a hollow dot', () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const { log, refs, hashes } = makeHistory(seed, 200)
      const records = log.trimEnd().split('\n').map((line) => line.split(' ').slice(2))
      const rowOf = new Map(hashes.map((hash, row) => [hash, row]))
      const graph = load(log, refs)
      const rows = drawnRows(graph.view().draw(0, hashes.length))
      for (let row = 0; row < rows.length - 1; row++) {
        const parents = new Set(records[row])
        const ends: string[] = []
        let columns = [columnOf(rows[row]!.text, '●')]
        for (let at = row; columns.length > 0 && at + 1 < rows.length; at++) {
          const links = readLinks(rows[at]!, rows[at + 1]!).map((link) => link.split(' ').map(Number))
          columns = links.filter(([from]) => columns.includes(from!)).map(([, to]) => to!)
          columns = columns.filter((column) => {
            const glyph = rows[at + 1]!.text[column * 2]!
            if (glyph === '│') return true
            ends.push(glyph === '●' ? hashes[at + 1]! : glyph)
            return false
          })
        }
        const open = columns.length
        const near = [...parents].filter((hash) => (rowOf.get(hash) ?? Infinity) - row < 30)
        const lost = [...parents].filter((hash) => !rowOf.has(hash))
        const known = ends.filter((end) => end.length > 1)
        if (known.sort().join() !== near.sort().join()) throw new Error(`Seed ${seed}, row ${row}: ${known} for ${near}`)
        expect(ends.filter((end) => end === '○').length).toBe(lost.length)
        expect(ends.length + open).toBe(parents.size)
      }
      graph.free()
    }
  }, 60_000)

  // A new glyph here needs a row in docs/command.md.
  test('draws a dashed line of a filtered view with 6 glyphs of its own', () => {
    const glyphs = new Set<string>()
    for (let seed = 0; seed < SEEDS; seed++) {
      const { log, refs, hashes } = makeHistory(seed, 200)
      const graph = load(log, refs)
      const view = graph.view({ matching: bytesOf(hashes.filter((_, i) => (i * 7 + seed) % 10 < 3).join('\n')) })
      for (const row of drawnRows(view.draw(0, view.rowCount))) {
        for (const glyph of [row.text, ...row.connectors].join('')) glyphs.add(glyph)
      }
      graph.free()
    }
    expect([...glyphs].sort()).toEqual([...' ●○│↑↓╲╱├┤┬┴╭╮╰╯─┼', ...'┆┄⋱⋰⇣⇡'].sort())
  }, 60_000)

  test('is the same in parts of any size', () => {
    const { log, refs } = makeHistory(3, 700)
    const view = load(log, refs).view()
    const whole = [...view.draw(0, 700)]
    for (const size of [1, 2, 7, 512]) {
      const parts: number[] = []
      for (let start = 0; start < 700; start += size) parts.push(...view.draw(start, Math.min(size, 700 - start)))
      expect(parts).toEqual(whole)
    }
  })
})

test('drawPacked refuses rows that are not in the memory of its engine', () => {
  const log = `${'a'.repeat(40)} 1\n`
  const [view, other] = [load(log).view(), load(log).view()]
  for (const packed of [view.rows(0, 1), other.pack(0, 1), new Int32Array(0)]) {
    const error = errorOf(() => view.drawPacked(packed, 0))
    expect(error.code).toBe('EngineFailed')
    expect(error.message).toBe('These rows are not in the memory of the engine. Draw what pack returned.')
    expect(view.drawPacked(view.pack(0, 1), 0)).toEqual(view.draw(0, 1))
  }
})

test('draw refuses the rows that rows refuses', () => {
  const view = load(`${'a'.repeat(40)} 1\n`).view()
  expect(view.draw(0, 0).length).toBe(0)
  expect(view.draw(1, 0).length).toBe(0)
  for (const [start, count] of [[0, 2], [2, 0], [-1, 1], [0.5, 1]] as const) {
    expect(errorOf(() => view.draw(start, count)).code).toBe('OutOfRange')
  }
  view.free()
  expect(errorOf(() => view.draw(0, 1)).code).toBe('EngineFailed')
})
