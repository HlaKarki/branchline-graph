import { WasmArray } from './array.js'
import { assertNumber, isCount, outOfRange } from './check.js'
import { HIDDEN_LIMITS, SHOWN_LIMITS, type LineLimits } from './core.js'
import { assertMade, type Engine } from './engine.js'
import { EngineError } from './errors.js'
import type { GraphArrays } from './graph.js'
import { textLines } from './text.js'
import { recommendedWidth } from './width.js'

/** Rows `start` up to `end`, without `end`. */
export interface RowRange {
  start: number
  end: number
}

/** The rows of a graph, ready to draw. Make one with `graph.view()`. */
export class View {
  readonly rowCount: number
  readonly #engine: Engine
  readonly #arrays: GraphArrays
  readonly #packed: WasmArray<Int32Array>
  readonly #cells: WasmArray<Int32Array>
  readonly #scratch: WasmArray<Int32Array>
  readonly #need: WasmArray<BigUint64Array>
  #longLinesHidden = true
  #width: number | undefined
  #freed = false

  private constructor(engine: Engine, rowCount: number, arrays: GraphArrays) {
    assertMade(engine, 'Make a View with graph.view().')
    this.rowCount = rowCount
    this.#engine = engine
    this.#arrays = arrays
    this.#packed = new WasmArray(engine, Int32Array)
    this.#cells = new WasmArray(engine, Int32Array)
    this.#scratch = new WasmArray(engine, Int32Array)
    this.#need = new WasmArray(engine, BigUint64Array, 2)
  }

  /** @internal */
  static make(engine: Engine, rowCount: number, arrays: GraphArrays): View {
    return new View(engine, rowCount, arrays)
  }

  /**
   * A width in columns that suits the first 20,000 rows. If it throws `TooLarge`, the view still works.
   * It can be 0 for a graph that is not empty, so draw at least as wide as the rows on screen.
   */
  get recommendedWidth(): number {
    this.#assertOpen()
    this.#width ??= this.#measureWidth()
    return this.#width
  }

  /**
   * A copy of `count` packed rows from row `start`, for `unpackRows`. Rows past the end throw `OutOfRange`.
   * If it throws `TooLarge`, the view still works, so you can ask for fewer rows.
   */
  rows(start: number, count: number): Int32Array {
    return this.pack(start, count).slice()
  }

  /**
   * The packed rows in the engine's memory, where the next call on the view can overwrite or detach them.
   * @internal
   */
  pack(start: number, count: number): Int32Array {
    this.#assertRows(start, count)
    const words = this.#packRows(start, count)
    return this.#packed.values.subarray(0, words)
  }

  /**
   * The text drawing of `count` rows from row `start`, for `textLines`. It starts with the connector lines above row
   * `start`, so the drawings of rows in sequence join.
   * @internal
   */
  draw(start: number, count: number): Int32Array {
    this.#assertRows(start, count)
    const above = start > 0 && count > 0 ? 1 : 0
    return this.drawPacked(this.pack(start - above, count + above), above)
  }

  /**
   * The text drawing of rows that `pack` just returned. With `above` at 1 it leaves out the line of the first row.
   * @internal
   */
  drawPacked(packed: Int32Array, above: 0 | 1): Int32Array {
    if (packed.buffer !== this.#engine.buffer) {
      throw new EngineError('EngineFailed', 'These rows are not in the memory of the engine. Draw what pack returned.')
    }
    const length = this.#engine.callSized(
      'bg_draw_cells',
      { output: this.#cells, scratch: this.#scratch, need: this.#need },
      { ptr: packed.byteOffset, length: packed.length },
      BigInt(packed.length),
      this.#scratch,
      this.#cells,
      this.#need,
    )
    const drawn = this.#cells.values.slice(0, length)
    if (above === 0) return drawn
    const { value: rowAbove } = textLines(drawn).next()
    return drawn.subarray(rowAbove && rowAbove.cells.byteOffset / drawn.BYTES_PER_ELEMENT + rowAbove.cells.length)
  }

  #assertRows(start: number, count: number): void {
    this.#assertOpen()
    assertNumber(start, 'The first row')
    assertNumber(count, 'The number of rows')
    if (!isCount(start) || !isCount(count) || start + count > this.rowCount) {
      const message = `Cannot read ${count} rows from row ${start}. The view has ${this.rowCount} rows.`
      throw new EngineError('OutOfRange', message)
    }
  }

  #packRows(start: number, count: number): number {
    const { edges, layoutIndex, headNodes, headLayout, headColor } = this.#arrays
    const words = this.#engine.callSized(
      'bg_gen_rows',
      { output: this.#packed, scratch: this.#scratch, need: this.#need },
      ...edges,
      layoutIndex,
      BigInt(start),
      BigInt(count),
      ...this.#limits,
      this.#scratch,
      this.#packed,
      this.#need,
    )
    this.#engine.callOrFail('bg_color_rows', this.#packed, BigInt(words), layoutIndex, headNodes, headLayout, headColor)
    return words
  }

  /** The row of a commit number, or undefined for a number that is not one. */
  rowOf(index: number): number | undefined {
    this.#assertOpen()
    assertNumber(index, 'A commit number')
    return isCount(index) && index < this.rowCount ? index : undefined
  }

  /** Hides or shows the middle of long lines, and returns the rows to draw again. */
  setLongLinesHidden(on: boolean): RowRange[] {
    this.#assertOpen()
    if (typeof on !== 'boolean') throw outOfRange('setLongLinesHidden takes true or false', on)
    if (on === this.#longLinesHidden) return []
    this.#longLinesHidden = on
    this.#width = undefined
    return this.rowCount === 0 ? [] : [{ start: 0, end: this.rowCount }]
  }

  /** Gives the memory back to the graph. Later calls on the view throw `EngineFailed`, except another `free`. */
  free(): void {
    if (this.#freed) return
    this.#freed = true
    if (!this.#engine.isLive) return
    for (const array of [this.#packed, this.#cells, this.#scratch, this.#need]) array.free()
  }

  get #limits(): LineLimits {
    return this.#longLinesHidden ? HIDDEN_LIMITS : SHOWN_LIMITS
  }

  #assertOpen(): void {
    this.#engine.assertLive()
    if (this.#freed) throw new EngineError('EngineFailed', 'This view was freed. Call graph.view() for a new one.')
  }

  #measureWidth(): number {
    const widths = new WasmArray(this.#engine, Uint32Array)
    const scratch = new WasmArray(this.#engine, Int32Array)
    try {
      const count = this.#engine.callSized(
        'bg_sample_widths',
        { output: widths, scratch, need: this.#need },
        ...this.#arrays.edges,
        ...this.#limits,
        widths,
        scratch,
        this.#need,
      )
      return recommendedWidth(widths.values.subarray(0, count))
    } finally {
      if (this.#engine.isLive) for (const array of [widths, scratch]) array.free()
    }
  }
}
