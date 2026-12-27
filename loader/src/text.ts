import { CELL_INTS, LINE_INTS, NONE } from './core.js'

/** One line of the text drawing. */
export interface TextLine {
  /** The commit number of the row, or undefined for a connector line between two rows. */
  commit: number | undefined
  /** A code point and a colour number for each cell. */
  cells: Int32Array
}

/** Splits the integers from `View.draw`. */
export function* textLines(drawn: Int32Array): Generator<TextLine, undefined> {
  let at = 0
  while (at < drawn.length) {
    const [commit = NONE, count = 0] = drawn.subarray(at, at + LINE_INTS)
    const start = at + LINE_INTS
    at = start + count * CELL_INTS
    yield { commit: commit === NONE ? undefined : commit, cells: drawn.subarray(start, at) }
  }
}
