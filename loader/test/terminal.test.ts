import { describe, expect, test } from 'bun:test'
import { colorOf } from '../src/color.js'
import { colorBits, paletteIndex } from '../src/terminal.js'

type Rgb = [number, number, number]

const LEVELS = [0, 95, 135, 175, 215, 255]
const CUBE = LEVELS.flatMap((red) => LEVELS.flatMap((green) => LEVELS.map((blue): Rgb => [red, green, blue])))
const GREYS = Array.from({ length: 24 }, (_, i): Rgb => [8 + 10 * i, 8 + 10 * i, 8 + 10 * i])
const PALETTE = [...CUBE, ...GREYS]

const distance = (a: Rgb, b: Rgb): number => a.reduce((sum, value, i) => sum + (value - b[i]!) ** 2, 0)

describe('colorBits', () => {
  test('for auto takes the colours that the terminal has, and none below 256 colours', () => {
    expect([1, 4, 8, 24].map((depth) => colorBits('auto', depth))).toEqual([0, 0, 8, 24])
  })

  test('for always and never does not look at the terminal', () => {
    for (const depth of [1, 4, 8, 24]) {
      expect(colorBits('always', depth)).toBe(24)
      expect(colorBits('never', depth)).toBe(0)
    }
  })
})

describe('paletteIndex', () => {
  test('gives each colour of the 6 by 6 by 6 cube its own number, from 16', () => {
    expect(CUBE.map(paletteIndex)).toEqual(CUBE.map((_, i) => 16 + i))
    expect(paletteIndex([0, 0, 0])).toBe(16)
    expect(paletteIndex([255, 0, 0])).toBe(196)
    expect(paletteIndex([255, 255, 255])).toBe(231)
  })

  test('gives each grey of the ramp its own number, from 232', () => {
    expect(GREYS.map(paletteIndex)).toEqual(GREYS.map((_, i) => 232 + i))
  })

  test('gives the nearest colour for the colours of the lanes', () => {
    expect(paletteIndex([118, 99, 166])).toBe(97)
    for (let id = 1; id <= 1000; id++) {
      const rgb = colorOf(id)!
      const nearest = Math.min(...PALETTE.map((color) => distance(color, rgb)))
      expect(distance(PALETTE[paletteIndex(rgb) - 16]!, rgb)).toBe(nearest)
    }
  })

  test('gives the nearest colour for colours near grey', () => {
    for (let value = 0; value <= 255; value++) {
      const rgb: Rgb = [value, Math.min(value + 3, 255), value]
      const nearest = Math.min(...PALETTE.map((color) => distance(color, rgb)))
      expect(distance(PALETTE[paletteIndex(rgb) - 16]!, rgb)).toBe(nearest)
    }
  })
})
