// Copyright 2000-2024 JetBrains s.r.o. and contributors. Use of this source code is governed by the Apache 2.0 license.
// Ported from JetBrains intellij-community, platform/vcs-log/impl/shared/src/com/intellij/vcs/log/graph/DefaultColorGenerator.kt at e1b5653ac017b94f518479abd5c943349709fc6b. Translated to TypeScript and changed.

import { outOfRange } from './check.js'

// Java works in 32-bit floats, so each step rounds with fround to land on the same bytes.
const f = Math.fround
const SATURATION = f(0.4)
const BRIGHTNESS = f(0.65)

/** The red, green and blue of a colour number, or null for 0, the number of a head with no ref. */
export function colorOf(colorNumber: number): [number, number, number] | null {
  if (typeof colorNumber !== 'number' || (colorNumber | 0) !== colorNumber) {
    throw outOfRange('A colour number must be an integer of 32 bits', colorNumber)
  }
  if (colorNumber === 0) return null
  const red = channel(colorNumber, 200, 30)
  const green = channel(colorNumber, 130, 50)
  const blue = channel(colorNumber, 90, 100)
  return fromHue(hueOf(red, green, blue))
}

function channel(id: number, factor: number, offset: number): number {
  const wrapped = (Math.imul(id, factor) + offset) | 0
  return Math.abs(wrapped % 100) + 70
}

function hueOf(red: number, green: number, blue: number): number {
  const max = Math.max(red, green, blue)
  const min = Math.min(red, green, blue)
  if (max === min) return 0

  const span = max - min
  const redGap = f((max - red) / span)
  const greenGap = f((max - green) / span)
  const blueGap = f((max - blue) / span)
  let hue: number
  if (red === max) hue = f(blueGap - greenGap)
  else if (green === max) hue = f(f(2 + redGap) - blueGap)
  else hue = f(f(4 + greenGap) - redGap)
  hue = f(hue / 6)
  return hue < 0 ? f(hue + 1) : hue
}

function fromHue(hue: number): [number, number, number] {
  const turns = f(hue * 6)
  const sector = Math.floor(turns)
  const part = f(turns - sector)
  const high = toByte(BRIGHTNESS)
  const low = toByte(f(BRIGHTNESS * f(1 - SATURATION)))
  const falling = toByte(f(BRIGHTNESS * f(1 - f(SATURATION * part))))
  const rising = toByte(f(BRIGHTNESS * f(1 - f(SATURATION * f(1 - part)))))
  switch (sector) {
    case 0:
      return [high, rising, low]
    case 1:
      return [falling, high, low]
    case 2:
      return [low, high, rising]
    case 3:
      return [low, falling, high]
    case 4:
      return [rising, low, high]
    default:
      return [high, low, falling]
  }
}

function toByte(value: number): number {
  return Math.trunc(f(f(value * 255) + 0.5))
}
