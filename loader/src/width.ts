// Copyright 2000-2024 JetBrains s.r.o. and contributors. Use of this source code is governed by the Apache 2.0 license.
// Ported from JetBrains intellij-community, platform/vcs-log/graph/src/com/intellij/vcs/log/graph/impl/print/PrintElementGeneratorImpl.kt at e1b5653ac017b94f518479abd5c943349709fc6b. Translated to TypeScript and changed.

const LAST_ROW_WEIGHT = 0.1

/** The width of the graph column in lanes, from the widths that `sample_widths` writes. */
export function recommendedWidth(widths: Uint32Array): number {
  const rows = widths.length
  if (rows < 2) return rows

  let mean = 0
  let meanOfSquares = 0
  widths.forEach((width, row) => {
    const weight = (2 / (rows * (LAST_ROW_WEIGHT + 1))) * (1 + ((LAST_ROW_WEIGHT - 1) * row) / (rows - 1))
    mean += width * weight
    meanOfSquares += width * width * weight
  })
  // Equal widths can round to a variance just below 0. Kotlin turns that NaN into 0, so this does too.
  return Math.round(mean + Math.sqrt(meanOfSquares - mean * mean)) || 0
}
