import { describe, expect, test } from 'bun:test'
import { colorOf } from '../src/color.js'

function checksum(ids: Iterable<number>): number {
  let sum = 0
  for (const id of ids) {
    const [red, green, blue] = colorOf(id) ?? [0, 0, 0]
    sum = (Math.imul(31, sum) + ((red << 16) | (green << 8) | blue)) | 0
  }
  return sum
}

function* smallIds(): Generator<number> {
  for (let id = -30_000; id <= 30_000; id++) if (id !== 0) yield id
}

function* spreadIds(): Generator<number> {
  let id = 1
  for (let i = 0; i < 100_000; i++) {
    id = (Math.imul(id, 1_103_515_245) + 12_345) | 0
    yield id
  }
}

describe('colorOf gives what the Kotlin formula gives on JDK 17', () => {
  test('for lane numbers', () => {
    expect(colorOf(1)).toEqual([99, 155, 166])
    expect(colorOf(2)).toEqual([118, 99, 166])
    expect(colorOf(3)).toEqual([99, 116, 166])
    expect(colorOf(17)).toEqual([99, 166, 99])
  })

  test('for negative numbers', () => {
    expect(colorOf(-5)).toEqual([166, 99, 147])
    expect(colorOf(-1)).toEqual([156, 166, 99])
  })

  test('for branch name hashes, where the multiplication wraps', () => {
    expect(colorOf(-1_081_267_614)).toEqual([129, 166, 99])
    expect(colorOf(1_685_401_346)).toEqual([111, 99, 166])
    expect(colorOf(3_343_801)).toEqual([99, 155, 166])
  })

  test('for the smallest and the largest number', () => {
    expect(colorOf(-2_147_483_648)).toEqual([139, 166, 99])
    expect(colorOf(2_147_483_647)).toEqual([156, 166, 99])
  })

  test('for 160000 numbers, small and spread out', () => {
    expect(checksum(smallIds())).toBe(654_007_285)
    expect(checksum(spreadIds())).toBe(1_711_806_832)
  })
})

test('colorOf gives null for 0, the number of a head with no ref', () => {
  expect(colorOf(0)).toBeNull()
})
