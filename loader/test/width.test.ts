import { describe, expect, test } from 'bun:test'
import { recommendedWidth } from '../src/width.js'

function widthOf(...widths: number[]): number {
  return recommendedWidth(Uint32Array.from(widths))
}

describe('recommendedWidth gives what the Kotlin formula gives on JDK 17', () => {
  test('for five rows of width 1', () => {
    expect(widthOf(1, 1, 1, 1, 1)).toBe(1)
  })

  test('for mixed widths', () => {
    expect(widthOf(1, 2, 3, 2, 1, 4, 2)).toBe(3)
    expect(widthOf(1, 3)).toBe(2)
  })

  test('for wide rows at the top, which weigh more', () => {
    expect(widthOf(9, 9, 8, 1, 1, 1, 1, 1, 1, 1)).toBe(9)
  })

  test('for 333 rows of width 3', () => {
    expect(recommendedWidth(new Uint32Array(333).fill(3))).toBe(3)
  })

  test('for the largest sample', () => {
    expect(recommendedWidth(Uint32Array.from({ length: 20_000 }, (_, row) => row % 37))).toBe(29)
  })

  test('for no rows and for one row of any width', () => {
    expect(widthOf()).toBe(0)
    expect(widthOf(1)).toBe(1)
    expect(widthOf(7)).toBe(1)
  })

  test('as 0 when rounding makes the variance negative', () => {
    expect(widthOf(7, 7, 7, 7, 7)).toBe(0)
    expect(widthOf(5, 5, 5, 5, 5, 5, 5)).toBe(0)
  })

  test('as 0 and not -0 for rows of width 0', () => {
    expect(widthOf(0, 0, 0)).toBe(0)
  })
})
