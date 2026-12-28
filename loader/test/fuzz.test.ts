import { describe, expect, spyOn, test } from 'bun:test'
import { ELEMENT_DOWN, ELEMENT_INTS, ELEMENT_UP, FLAG_DOWN, FLAG_LINE, NONE, ROW_COUNT, ROW_INTS } from '../src/core.js'
import { Engine } from '../src/engine.js'
import { EngineError, Graph, unpackRows, type View, type ViewOptions } from '../src/index.js'
import { Random, makeHistory, type History } from './history.js'
import { bytesOf, wasm } from './support.js'

const INPUTS = 2000
// A busy machine can take ten times as long, so this only guards against a hang.
const LIMIT_MS = 360_000

interface Commit {
  hash: string
  parents: string[]
}

type Outcome = { commits: Commit[] } | { code: 'BadRecord' | 'BadRef'; line: number }

const HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const TIME = /^-?[0-9]+$/
const PREFIX = /^refs\/(?:heads|remotes|tags)\//

/** A space at the start of a line makes an empty first field. */
function fieldsOf(bytes: Uint8Array): (string[] | undefined)[] {
  const lines = Buffer.from(bytes).toString('latin1').split('\n')
  return lines.map((line) => line.replace(/[ \r]+$/, '')).map((line) => (line === '' ? undefined : line.split(/ +/)))
}

/** Git leaves the time out for a commit with no date, so the first parent can come right after the hash. */
function splitTime(fields: string[]): { time: string | undefined; parents: string[] } {
  const [first] = fields
  if (first === undefined || first.length === 40 || first.length === 64) return { time: undefined, parents: fields }
  return { time: first, parents: fields.slice(1) }
}

/** What a log and its refs must end in, worked out apart from the core. */
function expectedOf(log: Uint8Array, refs: Uint8Array): Outcome {
  const commits: Commit[] = []
  const above = new Set<string>()
  let digits: number | undefined
  for (const [i, fields] of fieldsOf(log).entries()) {
    if (!fields) continue
    const [hash = '', ...others] = fields
    const { time, parents } = splitTime(others)
    const isTime = time === undefined || TIME.test(time)
    digits ??= hash.length
    const isHash = (text: string) => HASH.test(text) && text.length === digits
    const isKnown = above.has(hash)
    above.add(hash)
    if (!isHash(hash) || isKnown || !isTime || !parents.every((parent) => isHash(parent) && !above.has(parent))) {
      return { code: 'BadRecord', line: i + 1 }
    }
    commits.push({ hash, parents })
  }
  for (const [i, fields] of fieldsOf(refs).entries()) {
    if (!fields) continue
    const [hash = '', name = '', ...others] = fields
    const fits = HASH.test(hash) && (digits === undefined || hash.length === digits)
    if (!fits || name.replace(PREFIX, '') === '' || others.length > 0) return { code: 'BadRef', line: i + 1 }
  }
  return { commits }
}

function load(log: Uint8Array, refs: Uint8Array, seed: number, random: Random): Graph {
  const loader = Graph.begin(0, { wasm, hashSeed: BigInt(seed) })
  const longest = random.pick([3, 100, 2000, 100_000])
  for (let at = 0; at < log.length; ) {
    const end = at + 1 + random.below(longest)
    loader.push(log.subarray(at, end))
    at = end
  }
  return loader.finish(refs)
}

const LINE_DOWN = FLAG_LINE | FLAG_DOWN

/** The lower ends of the lines that leave the dot of each row, where a missing parent is `NONE`. */
function linesDown(packed: Int32Array): number[][] {
  const rows: number[][] = []
  for (let at = 0; at < packed.length; ) {
    const down: number[] = []
    const end = at + ROW_INTS + packed[at + ROW_COUNT]! * ELEMENT_INTS
    for (let element = at + ROW_INTS; element < end; element += ELEMENT_INTS) {
      const isDown = (packed[element]! & LINE_DOWN) === LINE_DOWN
      if (isDown && packed[element + ELEMENT_UP] === rows.length) down.push(packed[element + ELEMENT_DOWN]!)
    }
    rows.push(down.sort((a, b) => a - b))
    at = end
  }
  return rows
}

function assertGraph(graph: Graph, commits: Commit[]): void {
  expect(graph.commitCount).toBe(commits.length)
  const rowOfHash = new Map(commits.map(({ hash }, row) => [hash, row]))
  // The last row has no row below it, so it cannot show a line to a missing parent.
  const expected = commits.map(({ parents }, row) => {
    const ends = [...new Set(parents)].map((parent) => rowOfHash.get(parent) ?? NONE)
    return row === commits.length - 1 ? [] : ends.sort((a, b) => a - b)
  })
  for (const hidden of [true, false]) {
    const view = graph.view()
    view.setLongLinesHidden(hidden)
    const packed = view.rows(0, view.rowCount)
    expect(linesDown(packed)).toEqual(expected)
    expect(view.recommendedWidth).toBeGreaterThanOrEqual(0)
    view.free()
  }
  for (const [row, { hash }] of commits.entries()) {
    if (graph.hashOf(row) !== hash || graph.indexOf(hash) !== row) {
      expect({ hash: graph.hashOf(row), row: graph.indexOf(hash) }).toEqual({ hash, row })
    }
  }
}

function run(log: Uint8Array, refs: Uint8Array, seed: number, random: Random): string {
  const expected = expectedOf(log, refs)
  let graph: Graph
  try {
    graph = load(log, refs, seed, random)
  } catch (error) {
    if (!(error instanceof EngineError) || !('code' in expected)) throw error
    expect({ code: error.code, line: error.line }).toEqual(expected)
    return error.code
  }
  if ('code' in expected) throw new Error(`Expected ${expected.code} on line ${expected.line}, and got a graph.`)
  assertGraph(graph, expected.commits)
  graph.free()
  return 'graph'
}

const USEFUL_BYTES = bytesOf(' \n\r\0\t-/09afgAF')

function changeByte(bytes: Uint8Array, random: Random): Uint8Array {
  if (bytes.length === 0) return bytes
  const changed = bytes.slice()
  changed[random.below(bytes.length)] = random.below(2) === 0 ? random.pick([...USEFUL_BYTES]) : random.below(256)
  return changed
}

function randomBytes(random: Random): Uint8Array {
  return Uint8Array.from({ length: random.below(2000) }, () => random.below(256))
}

/** Few hashes and mostly good separators, so that some records are right and many repeat or refer back. */
function randomFields(random: Random): Uint8Array {
  const digits = random.pick([40, 64])
  const hashes = Array.from({ length: 30 }, () => random.hash(digits))
  const lines = Array.from({ length: random.below(8) }, () => {
    const parents = Array.from({ length: random.below(4) }, () => random.pick(hashes))
    const time = random.pick(['', '0', '-5', '1700000000', '9223372036854775807', '9223372036854775808', '1.5'])
    return [random.pick(hashes), random.below(4) === 0 ? time : '7', ...parents].join(random.pick([' ', '  ']))
  })
  return bytesOf(lines.join(random.pick(['\n', '\r\n', '\n\n'])))
}

function makeLog(random: Random, valid: Uint8Array): Uint8Array {
  const kind = random.below(8)
  if (kind === 0) return randomBytes(random)
  if (kind === 1) return randomFields(random)
  return kind < 5 ? changeByte(valid, random) : valid
}

function makeRefs(random: Random, valid: Uint8Array): Uint8Array {
  const kind = random.below(8)
  if (kind === 0) return randomBytes(random)
  return kind < 5 ? changeByte(valid, random) : valid
}

function bytesOfCalls(calls: readonly (readonly number[])[], argument: number): number {
  return calls.reduce((sum, call) => sum + call[argument]!, 0)
}

describe(`${INPUTS} seeded inputs`, () => {
  test('each end in the graph of their log or in the error of their first bad line', () => {
    const counts: Record<string, number> = {}
    for (let seed = 0; seed < INPUTS; seed++) {
      const random = new Random(seed)
      const size = 1 + random.below(seed % 50 === 0 ? 3000 : 80)
      const history = makeHistory(seed, size)
      const log = makeLog(random, bytesOf(history.log))
      const refs = makeRefs(random, bytesOf(history.refs))
      try {
        const code = run(log, refs, seed, random)
        counts[code] = (counts[code] ?? 0) + 1
      } catch (cause) {
        const sizes = `${size} commits, ${log.length} bytes of log and ${refs.length} bytes of refs`
        throw new Error(`Seed ${seed}, ${sizes}: ${(cause as Error).message}`, { cause })
      }
    }
    expect(Object.keys(counts).sort()).toEqual(['BadRecord', 'BadRef', 'graph'])
    for (const count of Object.values(counts)) expect(count).toBeGreaterThan(INPUTS / 10)
  }, LIMIT_MS)

  test('leave no WebAssembly memory behind, even while the freed objects are kept', async () => {
    const memories: WeakRef<object>[] = []
    const kept: unknown[] = []
    const { Instance } = WebAssembly
    WebAssembly.Instance = class extends Instance {
      constructor(module: WebAssembly.Module, imports?: WebAssembly.Imports) {
        super(module, imports)
        memories.push(new WeakRef(this.exports['memory'] as WebAssembly.Memory))
      }
    }
    try {
      for (let seed = 0; seed < INPUTS; seed++) {
        const random = new Random(seed)
        const size = 1 + random.below(20)
        const { log, refs } = makeHistory(seed, size)
        try {
          const loader = Graph.begin(0, { wasm, hashSeed: BigInt(seed) })
          kept.push(loader)
          loader.push(changeByte(bytesOf(log), random))
          const graph = loader.finish(bytesOf(refs))
          const view = graph.view()
          view.rows(0, view.rowCount)
          kept.push(graph, view)
          graph.free()
        } catch (cause) {
          if (cause instanceof EngineError && cause.code === 'BadRecord') continue
          throw new Error(`Seed ${seed}, ${size} commits: ${(cause as Error).message}`, { cause })
        }
      }
    } finally {
      WebAssembly.Instance = Instance
    }
    expect(memories.length).toBe(INPUTS)
    let alive = INPUTS
    for (let tries = 0; tries < 20 && alive > INPUTS / 20; tries++) {
      await Bun.sleep(1)
      Bun.gc(true)
      alive = memories.filter((memory) => memory.deref() !== undefined).length
    }
    expect(alive).toBeLessThanOrEqual(INPUTS / 20)
    // This has to come last, because the garbage collector takes the kept objects after their last use.
    expect(kept.length).toBeGreaterThan(INPUTS)
  }, LIMIT_MS)
})

test('a freed view and each commit question give back every byte they took, and so does a view that a bad line stops', () => {
  const allocs = spyOn(Engine.prototype, 'alloc')
  const frees = spyOn(Engine.prototype, 'free')
  const expectAllFreed = () => {
    expect(bytesOfCalls(allocs.mock.calls, 0)).toBeGreaterThan(0)
    expect(bytesOfCalls(allocs.mock.calls, 0)).toBe(bytesOfCalls(frees.mock.calls, 1))
  }
  try {
    for (let seed = 0; seed < 50; seed++) {
      const { log, refs, hashes } = makeHistory(seed, 200)
      const matching = bytesOf(hashes.filter((_, commit) => commit % 2 === 0).join('\n'))
      const filters: ViewOptions[] = [
        {},
        { heads: [0, 100] },
        { matching },
        { firstParent: true },
        { heads: [0], matching, firstParent: true },
      ]
      try {
        const graph = load(bytesOf(log), bytesOf(refs), seed, new Random(seed))
        for (const options of filters) {
          allocs.mockClear()
          frees.mockClear()
          const view = graph.view(options)
          view.rows(0, Math.min(50, view.rowCount))
          view.setLongLinesHidden(false)
          view.rows(0, view.rowCount)
          expect(view.recommendedWidth).toBeGreaterThanOrEqual(0)
          view.free()
          expectAllFreed()
        }
        const questions = [
          () => graph.reachableFrom([0, 100]).free(),
          () => graph.children(150),
          () => graph.containingHeads(150),
        ]
        for (const ask of questions) {
          allocs.mockClear()
          frees.mockClear()
          ask()
          expectAllFreed()
        }
        allocs.mockClear()
        frees.mockClear()
        const bad = bytesOf(`${hashes[0]}\n${hashes[1]}\nnot a hash\n`)
        expect(() => graph.view({ heads: [0], matching: bad, firstParent: true })).toThrow('Line 3 of matching')
        expectAllFreed()
        graph.free()
      } catch (cause) {
        throw new Error(`Seed ${seed}, 200 commits: ${(cause as Error).message}`, { cause })
      }
    }
  } finally {
    allocs.mockRestore()
    frees.mockRestore()
  }
}, LIMIT_MS)

/** Mostly commits of the graph, with unknown ones, lines that are no hash and, now and then, changed or random bytes. */
function makeMatching(random: Random, hashes: readonly string[]): Uint8Array {
  if (random.below(16) === 0) return randomBytes(random)
  const digits = hashes[0]!.length
  const lines = Array.from({ length: random.below(40) }, () => {
    const roll = random.below(40)
    if (roll === 0) return random.hash(digits === 40 ? 64 : 40)
    if (roll < 4) return random.hash(digits)
    if (roll < 6) return ''
    return random.pick(hashes)
  })
  const bytes = bytesOf(lines.join(random.pick(['\n', '\r\n'])))
  return random.below(4) === 0 ? changeByte(bytes, random) : bytes
}

type Filtered = { commits: number[]; missingCount: number } | { code: 'OutOfRange'; line: number }

/** What a view of a history must hold, worked out apart from the core. */
function filteredOf({ log, refs, hashes }: History, { heads, matching, firstParent }: ViewOptions): Filtered {
  const commitOf = new Map(hashes.map((hash, commit) => [hash, commit]))
  const parents = log
    .trimEnd()
    .split('\n')
    .map((line) => line.split(' ').slice(2).flatMap((parent) => commitOf.get(parent) ?? []))

  let missingCount = 0
  const matched = new Set<number>()
  for (const [i, fields] of fieldsOf(matching ?? new Uint8Array(0)).entries()) {
    if (!fields) continue
    const [hash = '', ...others] = fields
    if (others.length > 0 || !HASH.test(hash) || hash.length !== hashes[0]!.length) return { code: 'OutOfRange', line: i + 1 }
    const commit = commitOf.get(hash)
    if (commit === undefined) missingCount++
    else matched.add(commit)
  }

  const branches = refs.split('\n').flatMap((line) => {
    const [hash = '', name = ''] = line.split(' ')
    return /^refs\/(?:heads|remotes)\//.test(name) ? [commitOf.get(hash)!] : []
  })
  const childless = new Set(hashes.keys())
  for (const own of parents) for (const parent of own) childless.delete(parent)
  const reached = new Set(heads ?? (firstParent ? [...branches, ...childless] : hashes.keys()))
  // A parent is always below its child, so a set that is read in order also visits what is added to it.
  for (let commit = 0; commit < hashes.length; commit++) {
    if (!reached.has(commit)) continue
    for (const parent of firstParent ? parents[commit]!.slice(0, 1) : parents[commit]!) reached.add(parent)
  }

  const commits = [...hashes.keys()].filter((commit) => reached.has(commit) && (!matching || matched.has(commit)))
  return { commits, missingCount }
}

test(`${INPUTS} seeded filters each end in the view of their commits or in OutOfRange on their first bad line`, () => {
  const counts = { view: 0, OutOfRange: 0 }
  for (let seed = 0; seed < INPUTS / 10; seed++) {
    const random = new Random(seed)
    const history = makeHistory(seed, 1 + random.below(80))
    const graph = load(bytesOf(history.log), bytesOf(history.refs), seed, random)
    for (let round = 0; round < 10; round++) {
      const options: ViewOptions = {}
      if (random.below(4) > 0) options.matching = makeMatching(random, history.hashes)
      if (random.below(3) === 0) {
        options.heads = Array.from({ length: random.below(4) }, () => random.below(history.hashes.length))
      }
      if (random.below(2) === 0) options.firstParent = true
      const expected = filteredOf(history, options)
      try {
        let view: View
        try {
          view = graph.view(options)
        } catch (error) {
          if (!(error instanceof EngineError) || !('code' in expected)) throw error
          expect({ code: error.code, line: error.line }).toEqual(expected)
          counts.OutOfRange++
          continue
        }
        const commits = unpackRows(view.rows(0, view.rowCount)).map(({ commit }) => commit)
        expect<Filtered>({ commits, missingCount: view.missingCount }).toEqual(expected)
        view.draw(0, view.rowCount)
        view.free()
        counts.view++
      } catch (cause) {
        throw new Error(`Seed ${seed}, round ${round}: ${(cause as Error).message}`, { cause })
      }
    }
    graph.free()
  }
  for (const count of Object.values(counts)) expect(count).toBeGreaterThan(INPUTS / 10)
}, LIMIT_MS)

describe('a log with', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((letter) => letter.repeat(40)) as [string, string, string]
  const wide = 'd'.repeat(64)
  const many = Array.from({ length: 5000 }, (_, i) => i.toString(16).padStart(40, '0'))
  const cases: [name: string, log: string, code: string][] = [
    ['64 digit hashes', `${wide} 2 ${'e'.repeat(64)}\n${'e'.repeat(64)} 1\n`, 'graph'],
    ['a 64 digit hash after a 40 digit one', `${a} 2\n${wide} 1\n`, 'BadRecord'],
    ['a 40 digit hash after a 64 digit one', `${wide} 2\n${a} 1\n`, 'BadRecord'],
    ['a parent of another width', `${a} 2 ${wide}\n`, 'BadRecord'],
    ['a commit that is its own parent', `${a} 2 ${a}\n`, 'BadRecord'],
    ['a commit listed twice', `${a} 2 ${b}\n${b} 1\n${a} 2 ${b}\n`, 'BadRecord'],
    ['a parent listed twice', `${a} 2 ${b} ${b} ${c} ${b}\n${b} 1\n${c} 1\n`, 'graph'],
    ['a parent above its child', `${a} 2\n${b} 1 ${a}\n`, 'BadRecord'],
    ['5000 parents that are all loaded', `${a} 2 ${many.join(' ')}\n${many.map((hash) => `${hash} 1\n`).join('')}`, 'graph'],
    ['5000 parents that are all missing', `${a} 2 ${many.join(' ')}\n${b} 1\n`, 'graph'],
    ['one parent given 5000 times', `${a} 2 ${`${b} `.repeat(5000)}\n${b} 1\n`, 'graph'],
    ['Windows line ends', `${a} 2 ${b}\r\n\r\n${b} 1\r\n`, 'graph'],
    ['a NUL byte after a hash', `${a}\0 2\n`, 'BadRecord'],
    ['a NUL byte on its own line', `${a} 2\n\0\n`, 'BadRecord'],
    ['a line of 3 MB of spaces after a record', `${a} 2${' '.repeat(3_000_000)}\n${b} 1\n`, 'graph'],
    ['a line of 3 MB of letters', `${a} 2\n${'a'.repeat(3_000_000)}\n`, 'BadRecord'],
    ['a time of 3 MB of digits', `${a} ${'1'.repeat(3_000_000)}\n`, 'graph'],
    ['no time', `${a}  ${b} ${c}\n${b}  ${c}\n${c} \n`, 'graph'],
    ['a parent of only digits and no time', `${a}  ${'1'.repeat(40)} ${b}\n${b} 1\n`, 'graph'],
    ['a time that does not fit in 64 bits', `${a} 99999999999999999999 ${b}\n${b} 1\n`, 'graph'],
    ['letters after a time', `${a} 12x\n`, 'BadRecord'],
  ]
  for (const [i, [name, log, code]] of cases.entries()) {
    test(`${name} ends in ${code}`, () => {
      expect(run(bytesOf(log), new Uint8Array(0), i, new Random(i))).toBe(code)
    }, LIMIT_MS)
  }
})
