// Copyright 2000-2024 JetBrains s.r.o. and contributors. Use of this source code is governed by the Apache 2.0 license.
// Ported from JetBrains intellij-community, platform/vcs-log/graph/src/com/intellij/vcs/log/graph/impl/permanent/{PermanentLinearGraphBuilder.java,GraphLayoutBuilder.kt,DuplicateParentFixer.java} at e1b5653ac017b94f518479abd5c943349709fc6b. Translated to TypeScript and changed.
import { EDGE_NOT_LOADED } from '../loader/dist/core.js'

/** Commits in the order of the log. A hash has a number, in order of first sight. */
export interface Commits {
  readonly count: number
  readonly hashCount: number
  /** 32 bits each, 5 or 8 per hash. */
  readonly keys: Uint32Array
  readonly time: Float64Array
  readonly hashOfRow: Int32Array
  /** The row of each hash, or -1 when no line has it. */
  readonly rowOfHash: Int32Array
  readonly parentStart: Int32Array
  /** Hash numbers. */
  readonly parents: Int32Array
}

/** Entries `start[row]` up to `start[row + 1]` belong to `row`: its children, then its parents. */
export interface Edges {
  readonly count: number
  readonly start: Int32Array
  /** A row, or `-(k + 2)` for the parent that is number `k` of those not loaded. */
  readonly node: Int32Array
  readonly kind: Uint8Array
}

export class BadRecord extends Error {
  readonly line: number

  constructor(line: number) {
    super(
      `Line ${line} is not a commit record, repeats a commit, or lists a commit below its parent. ` +
        'Expected: <hash> <commit time> <parent hashes>, in the order of git log --date-order',
    )
    this.name = 'BadRecord'
    this.line = line
  }
}

const LINE_END = 10
const RETURN = 13
const SPACE = 32
const MINUS = 45
const ZERO = 48

const SHORT_HASH_DIGITS = 40
const LONG_HASH_DIGITS = 64
const DIGITS_PER_WORD = 8
// A number with this many digits is exact in a double.
const EXACT_DIGITS = 15

const HEX_DIGITS = [...'0123456789abcdef'].map((digit) => digit.charCodeAt(0))
const NOT_A_PAIR = 256
/** The byte that two hex digits stand for. The code of the first digit is the low half of the index. */
const HEX_PAIR = new Uint16Array(65536).fill(NOT_A_PAIR)
for (const [high, first] of HEX_DIGITS.entries()) {
  for (const [low, second] of HEX_DIGITS.entries()) HEX_PAIR[first | (second << 8)] = high * 16 + low
}

/** Everything that is parsed so far, in arrays with room to spare. */
interface Store {
  seed: number
  /** 0 until the first hash. */
  digits: number
  count: number
  hashCount: number
  links: number
  lines: number
  /** A hash number plus 1 per slot, or 0 for a free one. */
  table: Int32Array
  keys: Uint32Array
  time: Float64Array
  hashOfRow: Int32Array
  rowOfHash: Int32Array
  parentStart: Int32Array
  parents: Int32Array
}

/** Parses a whole input at once, so its size tells how big the arrays and the table must be. */
export function parse(bytes: Uint8Array, seed: number): Commits {
  const store = newStore(seed)
  store.digits = hashDigits(bytes)
  // One parent and a time of 10 digits per commit is the usual line, so a real history rarely needs a second table.
  store.table = new Int32Array(tableSize(Math.floor(bytes.length / (2 * (store.digits || SHORT_HASH_DIGITS) + 13))))
  parseLines(store, bytes)
  return commitsOf(store)
}

/** Parses an input that comes in pieces, cut anywhere. The arrays and the table start small and grow. */
export class StreamParser {
  readonly #store: Store
  #input = new Uint8Array(0)
  #waiting = 0

  constructor(seed: number) {
    this.#store = newStore(seed)
  }

  push(piece: Uint8Array): void {
    const start = this.#waiting
    const end = start + piece.length
    this.#input = grow(this.#input, end, start)
    this.#input.set(piece, start)
    this.#waiting = end
    const lastLineEnd = piece.lastIndexOf(LINE_END)
    if (lastLineEnd === -1) return
    const whole = start + lastLineEnd + 1
    parseLines(this.#store, this.#input.subarray(0, whole))
    this.#input.copyWithin(0, whole, end)
    this.#waiting = end - whole
  }

  finish(): Commits {
    parseLines(this.#store, this.#input.subarray(0, this.#waiting))
    return commitsOf(this.#store)
  }
}

/** Leaves the table out, so its memory is free for the next stages. */
function commitsOf({ count, hashCount, keys, time, hashOfRow, rowOfHash, parentStart, parents }: Store): Commits {
  return { count, hashCount, keys, time, hashOfRow, rowOfHash, parentStart, parents }
}

function newStore(seed: number): Store {
  return {
    seed,
    digits: 0,
    count: 0,
    hashCount: 0,
    links: 0,
    lines: 0,
    table: new Int32Array(0),
    keys: new Uint32Array(0),
    time: new Float64Array(0),
    hashOfRow: new Int32Array(0),
    rowOfHash: new Int32Array(0),
    parentStart: new Int32Array(0),
    parents: new Int32Array(0),
  }
}

/** Makes room for `length` elements and keeps the first `used`. It doubles, so many small steps copy little. */
function grow<T extends Uint8Array | Int32Array | Uint32Array | Float64Array>(array: T, length: number, used: number): T {
  if (length <= array.length) return array
  const grown = new (array.constructor as new (length: number) => T)(Math.max(length, 2 * array.length))
  grown.set(array.subarray(0, used))
  return grown
}

/** Makes room for the most hashes that `length` bytes can hold. The system hands out pages when they are first written. */
function makeRoom(store: Store, length: number, digits: number): void {
  const { count, hashCount, links } = store
  const words = digits / DIGITS_PER_WORD
  const added = Math.floor(length / (digits + 1)) + 1
  store.keys = grow(store.keys, (hashCount + added + 1) * words, hashCount * words)
  store.time = grow(store.time, count + added, count)
  store.hashOfRow = grow(store.hashOfRow, count + added, count)
  store.rowOfHash = grow(store.rowOfHash, hashCount + added, hashCount)
  store.parentStart = grow(store.parentStart, count + added + 1, count + 1)
  store.parents = grow(store.parents, links + added, links)
  if (store.table.length === 0) store.table = new Int32Array(tableSize(added))
}

/** Adds whole lines. The last one needs no line end. */
function parseLines(store: Store, bytes: Uint8Array): void {
  store.digits ||= hashDigits(bytes)
  const digits = store.digits || SHORT_HASH_DIGITS
  const words = digits / DIGITS_PER_WORD
  makeRoom(store, bytes.length, digits)
  const { seed, keys, time, hashOfRow, rowOfHash, parentStart, parents } = store
  let { table, hashCount, links, count: row, lines: line } = store
  let mask = table.length - 1
  for (let at = 0; at < bytes.length; at++) {
    line++
    const first = nextField(bytes, at)
    if (isLineOver(bytes, first)) {
      at = first
      continue
    }
    if (first !== at) throw new BadRecord(line)

    for (let isCommit = true; !isLineOver(bytes, at); isCommit = false) {
      const mixed = readHash(bytes, at, seed, keys, hashCount * words, words)
      if (mixed === -1) throw new BadRecord(line)
      let slot = mixed & mask
      while (table[slot] !== 0 && !isSameKey(keys, table[slot]! - 1, hashCount, words)) slot = (slot + 1) & mask
      let hash = table[slot]! - 1
      if (hash === -1) {
        hash = hashCount++
        table[slot] = hashCount
        rowOfHash[hash] = -1
        if (2 * hashCount > table.length) {
          table = rehash(keys, hashCount, words, seed, 2 * table.length)
          mask = table.length - 1
        }
      } else if (rowOfHash[hash] !== -1) {
        throw new BadRecord(line)
      }

      const end = at + digits
      at = nextField(bytes, end)
      if (at === end && !isLineOver(bytes, at)) throw new BadRecord(line)
      if (!isCommit) {
        parents[links++] = hash
        continue
      }
      rowOfHash[hash] = row
      hashOfRow[row] = hash
      const timeEnd = numberEnd(bytes, at)
      // Git prints no time for a commit with a missing or negative date, so any other field here has to be a parent.
      if (timeEnd === -1) {
        time[row] = 0
        continue
      }
      time[row] = readNumber(bytes, at, timeEnd)
      at = nextField(bytes, timeEnd)
    }
    parentStart[++row] = links
  }
  Object.assign(store, { table, hashCount, links, count: row, lines: line })
}

/** The length of the first hash, or 0 when the bytes hold none. */
function hashDigits(bytes: Uint8Array): number {
  const isHex = (byte: number): boolean => HEX_DIGITS.includes(byte)
  const start = bytes.findIndex(isHex)
  if (start === -1) return 0
  let at = start
  while (at < bytes.length && isHex(bytes[at]!)) at++
  return at - start === LONG_HASH_DIGITS ? LONG_HASH_DIGITS : SHORT_HASH_DIGITS
}

function tableSize(hashes: number): number {
  let slots = 16
  while (slots < 2 * hashes) slots *= 2
  return slots
}

function isLineOver(bytes: Uint8Array, at: number): boolean {
  return at >= bytes.length || bytes[at] === LINE_END
}

/** The start of the field after the spaces at `at`, or the end of the line when only spaces and returns are left. */
function nextField(bytes: Uint8Array, at: number): number {
  while (bytes[at] === SPACE) at++
  if (bytes[at] !== RETURN) return at
  let end = at
  while (bytes[end] === RETURN || bytes[end] === SPACE) end++
  return isLineOver(bytes, end) ? end : at
}

/** Writes the words of a hash to `keys` from `to`, and returns the mix of the words and the seed, or -1 for a bad hash. */
function readHash(bytes: Uint8Array, at: number, seed: number, keys: Uint32Array, to: number, words: number): number {
  if (at + words * DIGITS_PER_WORD > bytes.length) return -1
  let seen = 0
  let mixed = seed
  for (let i = 0; i < words; i++) {
    const a = HEX_PAIR[bytes[at]! | (bytes[at + 1]! << 8)]!
    const b = HEX_PAIR[bytes[at + 2]! | (bytes[at + 3]! << 8)]!
    const c = HEX_PAIR[bytes[at + 4]! | (bytes[at + 5]! << 8)]!
    const d = HEX_PAIR[bytes[at + 6]! | (bytes[at + 7]! << 8)]!
    seen |= a | b | c | d
    const word = (a << 24) | (b << 16) | (c << 8) | d
    keys[to + i] = word
    mixed = mix(mixed ^ word)
    at += DIGITS_PER_WORD
  }
  return seen >= NOT_A_PAIR ? -1 : mix(mixed) >>> 1
}

function mix(value: number): number {
  const product = Math.imul(value, 0x9e3779b1)
  return product ^ (product >>> 15)
}

function isSameKey(keys: Uint32Array, hash: number, other: number, words: number): boolean {
  const a = hash * words
  const b = other * words
  for (let i = 0; i < words; i++) if (keys[a + i] !== keys[b + i]) return false
  return true
}

function rehash(keys: Uint32Array, hashCount: number, words: number, seed: number, slots: number): Int32Array<ArrayBuffer> {
  const table = new Int32Array(slots)
  const mask = slots - 1
  for (let hash = 0; hash < hashCount; hash++) {
    let mixed = seed
    for (let i = 0; i < words; i++) mixed = mix(mixed ^ keys[hash * words + i]!)
    let slot = (mix(mixed) >>> 1) & mask
    while (table[slot] !== 0) slot = (slot + 1) & mask
    table[slot] = hash + 1
  }
  return table
}

/** The end of the field at `at` when it is a whole number, or -1. A field as long as a hash is not a number. */
function numberEnd(bytes: Uint8Array, at: number): number {
  const first = bytes[at] === MINUS ? at + 1 : at
  let end = first
  while (bytes[end]! >= ZERO && bytes[end]! <= ZERO + 9) end++
  if (end === first || end - at === SHORT_HASH_DIGITS || end - at === LONG_HASH_DIGITS) return -1
  return isLineOver(bytes, end) || nextField(bytes, end) !== end ? end : -1
}

/** 0 when the number needs more than 64 bits. */
function readNumber(bytes: Uint8Array, at: number, end: number): number {
  if (end - at > EXACT_DIGITS) {
    const value = BigInt(new TextDecoder().decode(bytes.subarray(at, end)))
    return BigInt.asIntN(64, value) === value ? Number(value) : 0
  }
  const isNegative = bytes[at] === MINUS
  let total = 0
  for (let i = isNegative ? at + 1 : at; i < end; i++) total = total * 10 + bytes[i]! - ZERO
  return isNegative ? -total : total
}

export function buildEdges(commits: Commits): Edges {
  const { count, parentStart, parents } = resolveParents(commits)
  const start = new Int32Array(count + 1)
  for (let row = 0; row < count; row++) start[row + 1] = parentStart[row + 1]! - parentStart[row]!
  const links = parentStart[count]!
  for (let i = 0; i < links; i++) if (parents[i]! >= 0) start[parents[i]! + 1]!++
  // While the rows fill, `start[row + 1]` is the next free entry of `row`, and it ends as the start of the next row.
  let total = 0
  for (let row = 1; row <= count; row++) {
    const size = start[row]!
    start[row] = total
    total += size
  }

  const node = new Int32Array(total)
  const kind = new Uint8Array(total)
  // Every child is above its parent, so the entries of a row that point up are all in place when its turn comes.
  for (let row = 0; row < count; row++) {
    const from = parentStart[row]!
    const to = parentStart[row + 1]!
    let at = start[row + 1]!
    let missing = 0
    for (let i = from; i < to; i++) {
      const parent = parents[i]!
      node[at] = parent
      if (parent < 0) {
        kind[at] = EDGE_NOT_LOADED
        missing++
      }
      at++
    }
    if (missing > 1) sortMissing(node, start[row + 1]!, at)
    start[row + 1] = at
    if (to - from === 1 && parents[from] === row + 1) {
      const first = at
      const end = start[row + 2]!
      for (let i = end; i > first; i--) node[i] = node[i - 1]!
      node[first] = row
      start[row + 2] = end + 1
      continue
    }
    for (let i = from; i < to; i++) if (parents[i]! >= 0) node[start[parents[i]! + 1]!++] = row
  }
  return { count, start, node, kind }
}

/** Drops the parents a row repeats, and turns hash numbers into rows, or into `-(k + 2)` for a parent that is not loaded. */
function resolveParents({ count, hashCount, rowOfHash, parentStart, parents }: Commits) {
  const nodeOfHash = rowOfHash.slice(0, hashCount)
  let notLoaded = 0
  for (let hash = 0; hash < hashCount; hash++) if (nodeOfHash[hash] === -1) nodeOfHash[hash] = -2 - notLoaded++

  const lastChild = new Int32Array(hashCount)
  const keptStart = new Int32Array(count + 1)
  const kept = new Int32Array(parentStart[count]!)
  let links = 0
  for (let row = 0; row < count; row++) {
    const to = parentStart[row + 1]!
    for (let i = parentStart[row]!; i < to; i++) {
      const hash = parents[i]!
      if (lastChild[hash] === row + 1) continue
      lastChild[hash] = row + 1
      kept[links++] = nodeOfHash[hash]!
    }
    keptStart[row + 1] = links
  }
  return { count, parentStart: keptStart, parents: kept }
}

/** Puts the parents that are not loaded in order of first sight, in the places they already take. */
function sortMissing(node: Int32Array, from: number, to: number): void {
  const missing = node.subarray(from, to).filter((parent) => parent < 0).sort()
  let left = missing.length
  for (let i = from; i < to; i++) if (node[i]! < 0) node[i] = missing[--left]!
}

/** The rows with no child, from the top. */
export function findHeads({ count, start, node }: Edges): Int32Array {
  const heads = new Int32Array(count)
  let found = 0
  for (let row = 0; row < count; row++) {
    // Children come first, so the first entry tells if there is one.
    const first = start[row]!
    const hasChild = first < start[row + 1]! && node[first]! >= 0 && node[first]! < row
    if (!hasChild) heads[found++] = row
  }
  return heads.subarray(0, found)
}

/** Numbers the lanes from 1, walking down from each head in turn. */
export function orderLanes({ count, start, node }: Edges, heads: Int32Array): Int32Array {
  const lanes = new Int32Array(count)
  // The stack holds edge entries, so a merge with many parents resumes after the last one it followed.
  const stack = new Int32Array(count)
  let lane = 1
  for (let i = 0; i < heads.length; i++) {
    const head = heads[i]!
    if (lanes[head] !== 0) continue
    let depth = 0
    let row = head
    let at = start[row]!
    let isFirstVisit = true
    lanes[row] = lane
    for (;;) {
      const end = start[row + 1]!
      while (at < end && (node[at]! <= row || lanes[node[at]!] !== 0)) at++
      if (at < end) {
        stack[depth++] = at
        row = node[at]!
        at = start[row]!
        isFirstVisit = true
        lanes[row] = lane
        continue
      }
      if (isFirstVisit) {
        lane++
        isFirstVisit = false
      }
      if (depth === 0) break
      at = stack[--depth]! + 1
      row = depth === 0 ? head : node[stack[depth - 1]!]!
    }
  }
  return lanes
}
