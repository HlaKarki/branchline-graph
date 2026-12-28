// The Blood code in core/ and draw/ owns these numbers, and test/core.test.ts fails when one of them differs from it.

export const BAD_INPUT = -1
export const TOO_SMALL = -3
export const NONE = -(2 ** 31)

export const ST_LEN = 8
export const ST_COMMITS = 0
export const ST_HASHES = 1
export const ST_LINKS = 2
export const ST_LINES = 3
export const ST_HASH_BYTES = 4

export const MAX_HASH_BYTES = 32
export const SHORTEST_HASH_FIELD = 41
export const SHORTEST_REF_LINE = 43
export const REF_INTS = 5
export const MARK_REACHED = 1
export const MARK_MATCHED = 2

export type LineLimits = readonly [longEdge: number, visiblePart: number, arrowEdge: number]
export const HIDDEN_LIMITS: LineLimits = [30, 1, 2 ** 31 - 1]
export const SHOWN_LIMITS: LineLimits = [1000, 250, 30]

export const ROW_INTS = 3
export const ROW_COUNT = 2
export const ELEMENT_INTS = 8
export const ELEMENT_COLUMN = 1
export const ELEMENT_COLOR = 3
export const ELEMENT_UP = 4
export const ELEMENT_DOWN = 5
export const ELEMENT_TARGET = 6
export const ELEMENT_KIND = 7
export const EDGE_NOT_LOADED = 2
export const FLAG_LINE = 1
export const FLAG_DOWN = 2
export const FLAG_ARROW = 4
export const FLAG_TERMINAL = 8
export const STYLE_DASHED = 16

export const LINE_INTS = 2
export const CELL_INTS = 2
