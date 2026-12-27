export const COLOR_MODES = ['auto', 'always', 'never'] as const
export type ColorMode = (typeof COLOR_MODES)[number]

/** The bits of a colour code: 24 for any colour, 8 for a palette of 256 colours, and 0 for plain text. */
export type ColorBits = 0 | 8 | 24

/** `terminalDepth` is what `getColorDepth` of Node returns, or 1 when the output is no terminal. */
export function colorBits(mode: ColorMode, terminalDepth: number): ColorBits {
  if (mode === 'never') return 0
  if (mode === 'always' || terminalDepth >= 24) return 24
  return terminalDepth >= 8 ? 8 : 0
}

// Colours 16 to 231 of the palette are a cube of these levels, and 232 to 255 are greys from 8 in steps of 10.
const CUBE_LEVELS = [0, 95, 135, 175, 215, 255] as const
const CUBE_START = 16
const GREY_START = 232
const GREY_STEPS = 24

/** The number of the nearest colour in the palette of 256. It skips 0 to 15, which each terminal theme sets itself. */
export function paletteIndex(rgb: readonly [red: number, green: number, blue: number]): number {
  const levels = rgb.map(nearestLevel)
  const cubeIndex = levels.reduce((index, level) => index * CUBE_LEVELS.length + level, 0)
  const cubeDistance = distance(rgb, (i) => CUBE_LEVELS[levels[i]!]!)

  const mean = (rgb[0] + rgb[1] + rgb[2]) / 3
  const step = Math.min(Math.max(Math.round((mean - 8) / 10), 0), GREY_STEPS - 1)
  const greyDistance = distance(rgb, () => 8 + 10 * step)
  return greyDistance < cubeDistance ? GREY_START + step : CUBE_START + cubeIndex
}

function nearestLevel(value: number): number {
  let nearest = 0
  CUBE_LEVELS.forEach((level, i) => {
    if (Math.abs(level - value) < Math.abs(CUBE_LEVELS[nearest]! - value)) nearest = i
  })
  return nearest
}

function distance(rgb: readonly number[], channelOf: (i: number) => number): number {
  return rgb.reduce((sum, value, i) => sum + (value - channelOf(i)) ** 2, 0)
}
