/** One line of the text drawing. */
export interface TextLine {
  /** The commit number of the row, or undefined for a connector line between two rows. */
  commit: number | undefined
  /** A code point and a colour number for each cell. */
  cells: Int32Array
}

// The layout belongs to draw/cells.blood.
const LINE_INTS = 2
export const CELL_INTS = 2
const NO_COMMIT = -(2 ** 31)

/** Splits the integers from `View.draw`. */
export function* textLines(drawn: Int32Array): Generator<TextLine, undefined> {
  let at = 0
  while (at < drawn.length) {
    const [commit = NO_COMMIT, count = 0] = drawn.subarray(at, at + LINE_INTS)
    const start = at + LINE_INTS
    at = start + count * CELL_INTS
    yield { commit: commit === NO_COMMIT ? undefined : commit, cells: drawn.subarray(start, at) }
  }
}
