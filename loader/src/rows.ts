import { isTypedArray, outOfRange } from './check.js'
import { ELEMENT_INTS, FLAG_ARROW, FLAG_DOWN, FLAG_LINE, FLAG_TERMINAL, ROW_INTS, STYLE_DASHED } from './core.js'

export interface Dot {
  column: number
  color: number
  highlighted: boolean
}

export interface Line {
  column: number
  /** The line's column in the next row for `down`, and in the row above for `up`. */
  otherColumn: number
  direction: 'up' | 'down'
  style: 'solid' | 'dashed' | 'dotted'
  arrow: boolean
  /** The arrow connects to no other row. */
  terminal: boolean
  color: number
  highlighted: boolean
}

export interface Row {
  /** A commit number. It equals the row only in a view with no filter. */
  commit: number
  /** The commit number of a branch tip: the first one, in the order of the lanes, that this commit can be reached from. */
  head: number
  dot: Dot
  lines: Line[]
}

// The core does not write this bit yet.
const FLAG_HIGHLIGHTED = 64
const STYLES = ['solid', 'dashed', 'dotted'] as const

/** Turns the integers from `View.rows` into objects. */
export function unpackRows(packed: Int32Array): Row[] {
  if (!isTypedArray(packed, 'Int32Array')) throw outOfRange('unpackRows takes the Int32Array that rows returns', packed)
  const rows: Row[] = []
  let at = 0
  while (at < packed.length) {
    const [commit = 0, head = 0, count = 0] = packed.subarray(at, at + ROW_INTS)
    at += ROW_INTS
    const row: Row = { commit, head, dot: { column: 0, color: 0, highlighted: false }, lines: [] }
    for (const end = at + count * ELEMENT_INTS; at < end; at += ELEMENT_INTS) {
      const [flags = 0, column = 0, otherColumn = 0, color = 0] = packed.subarray(at, at + ELEMENT_INTS)
      const highlighted = (flags & FLAG_HIGHLIGHTED) !== 0
      if ((flags & FLAG_LINE) === 0) {
        row.dot = { column, color, highlighted }
        continue
      }
      row.lines.push({
        column,
        otherColumn,
        direction: (flags & FLAG_DOWN) !== 0 ? 'down' : 'up',
        style: STYLES[(flags / STYLE_DASHED) & 3] ?? 'solid',
        arrow: (flags & FLAG_ARROW) !== 0,
        terminal: (flags & FLAG_TERMINAL) !== 0,
        color,
        highlighted,
      })
    }
    rows.push(row)
  }
  return rows
}
