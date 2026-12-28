import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import manifest from '../package.json' with { type: 'json' }
import { colorOf } from '../src/index.js'
import { makeHistory } from './history.js'
import { LIMIT, TIME_LIMIT } from './support.js'

// One test starts a command up to 14 times.
setDefaultTimeout(2 * TIME_LIMIT)

const golden = (name: string): string => fileURLToPath(new URL(`golden/${name}`, import.meta.url))
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const node = ['node', cli]
const native = [fileURLToPath(new URL('../../build/branchline-graph', import.meta.url))]

// The colour variables change what the command prints, and GIT_DIR would send the tag test to another repository.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => name !== 'NO_COLOR' && name !== 'FORCE_COLOR' && !name.startsWith('GIT_')),
)

interface Result {
  code: number | null
  out: string
  err: string
}

type Input = Blob | ReadableStream<Uint8Array> | 'ignore'

async function run(cmd: string[], stdin: Input, extra: Record<string, string> = {}, cwd?: string): Promise<Result> {
  const where = cwd === undefined ? {} : { cwd }
  const child = Bun.spawn(cmd, { stdin, stdout: 'pipe', stderr: 'pipe', env: { ...env, ...extra }, ...where, ...LIMIT })
  const [out, err] = await Promise.all([child.stdout, child.stderr].map((stream) => new Response(stream).text()))
  await child.exited
  return { code: child.exitCode, out: out!, err: err! }
}

/** Runs a shell line with every stream on a terminal, and returns what the terminal shows. */
async function runInTerminal(line: string, args: string[], extra: Record<string, string> = {}): Promise<Result> {
  let out = ''
  const decoder = new TextDecoder()
  // Node reads the colour depth from many variables, so the terminal that runs the tests passes on none of them.
  const child = Bun.spawn(['sh', '-c', line, 'sh', ...args], {
    env: { PATH: process.env.PATH, TERM: 'xterm-256color', COLORTERM: 'truecolor', ...extra },
    ...LIMIT,
    terminal: { cols: 80, rows: 24, data: (_, data) => void (out += decoder.decode(data, { stream: true })) },
  })
  await child.exited
  child.terminal?.close()
  return { code: child.exitCode, out: out.replaceAll('\r\n', '\n'), err: '' }
}

/** Gives `use` a function that runs a shell line in a new repository and returns what it prints. */
async function withRepository(use: (inFolder: (line: string, stdin?: string) => Promise<string>) => Promise<void>): Promise<void> {
  const who = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't' }
  const config = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }
  const folder = await mkdtemp(join(tmpdir(), 'branchline-graph-'))
  const inFolder = async (line: string, stdin?: string): Promise<string> => {
    const input = stdin === undefined ? 'ignore' : new Blob([stdin])
    const { code, out, err } = await run(['sh', '-c', line], input, { ...who, ...config, GIT_DIR: join(folder, '.git') })
    expect({ code, err }).toEqual({ code: 0, err: '' })
    return out.trimEnd()
  }
  try {
    await inFolder('git init -q -b main')
    await use(inFolder)
  } finally {
    await rm(folder, { recursive: true })
  }
}

const HISTORIES = [
  { name: 'small', refs: true },
  { name: 'long', refs: true },
  { name: 'newest', refs: false },
]

const LOG_FORMAT = "--date-order --no-show-signature --format='%H %ct %P'"

const hashOf = (n: number): string => n.toString(16).padStart(40, '0')
const logOf = (name: string): Blob => Bun.file(golden(`${name}.records`))
const textOf = (name: string): Promise<string> => Bun.file(golden(`${name}.txt`)).text()
const refsArgs = ({ name, refs }: { name: string; refs: boolean }): string[] => (refs ? ['--refs', golden(`${name}.refs`)] : [])

test('the native command loads a whole input in less memory than 1.5 times its size', async () => {
  const { log } = makeHistory(2, 100_000)
  const folder = await mkdtemp(join(tmpdir(), 'branchline-graph-'))
  try {
    const records = join(folder, 'records')
    await Bun.write(records, log)
    const peakOf = async (loads: number): Promise<number> => {
      const { code, out } = await run([...native, 'bench', records, String(loads), '1', '0', '1'], 'ignore')
      expect(code).toBe(0)
      return JSON.parse(out).peakBytes
    }
    expect((await peakOf(1)) - (await peakOf(0))).toBeLessThan(1.5 * log.length)
  } finally {
    await rm(folder, { recursive: true })
  }
})

describe('draw prints the stored text', () => {
  for (const history of HISTORIES) {
    test(`of ${history.name}, from Node and from the native command`, async () => {
      const text = await textOf(history.name)
      const args = ['draw', ...refsArgs(history)]
      const log = logOf(history.name)
      expect(await run([...node, ...args, '--color', 'never'], log)).toEqual({ code: 0, out: text, err: '' })
      expect(await run([...native, ...args], log)).toEqual({ code: 0, out: text, err: '' })
    })
  }

  test('for input in small chunks and with no line end at its end', async () => {
    const bytes = new Uint8Array(await logOf('small').arrayBuffer()).slice(0, -1)
    const stream = () =>
      new ReadableStream<Uint8Array>({
        async start(controller) {
          for (let at = 0; at < bytes.length; at += 100) {
            controller.enqueue(bytes.slice(at, at + 100))
            await Bun.sleep(1)
          }
          controller.close()
        },
      })
    const args = ['draw', '--refs', golden('small.refs')]
    const wanted = { code: 0, out: await textOf('small'), err: '' }
    expect(await run([...node, ...args], stream())).toEqual(wanted)
    expect(await run([...native, ...args], stream())).toEqual(wanted)
  })

  test('for more rows than one batch, the same from both commands', async () => {
    const lines = Array.from({ length: 3000 }, (_, i) => {
      const parents = i % 7 === 0 ? [i + 1, i + 3] : [i + 1 + (i % 2)]
      return `${hashOf(i)} 1 ${parents.filter((n) => n < 3000).map(hashOf).join(' ')}\n`
    })
    const [first, second] = await Promise.all([node, native].map((cmd) => run([...cmd, 'draw'], new Blob(lines))))
    expect(first!.code).toBe(0)
    expect(first!.out.match(/●/g)?.length).toBe(3000)
    expect(second).toEqual(first!)
  })

  test('from rows that Node packs once per batch', async () => {
    const countPacks = `
      const { Instance } = WebAssembly
      let packs = 0
      WebAssembly.Instance = class {
        constructor(module) {
          const { exports } = new Instance(module)
          this.exports = { ...exports, bg_color_rows: (...args) => (packs++, exports.bg_color_rows(...args)) }
        }
      }
      process.on('exit', () => process.stderr.write(packs + ' packs'))`
    const lines = Array.from({ length: 3000 }, (_, i) => `${hashOf(i)} 1 ${i < 2999 ? hashOf(i + 1) : ''}\n`)
    const preload = `data:text/javascript,${encodeURIComponent(countPacks)}`
    const { code, err } = await run(['node', '--import', preload, cli, 'draw'], new Blob(lines))
    expect({ code, err }).toEqual({ code: 0, err: '6 packs' })
  })
})

describe('--max-count', () => {
  test('prints that many rows from the top', async () => {
    const lines = (await textOf('small')).split('\n')
    const third = lines.indexOf(lines.filter((line) => line.includes('●'))[2]!)
    const args = ['draw', '--refs', golden('small.refs'), '--max-count', '3']
    const wanted = { code: 0, out: `${lines.slice(0, third + 1).join('\n')}\n`, err: '' }
    expect(await run([...node, ...args], logOf('small'))).toEqual(wanted)
    expect(await run([...native, ...args], logOf('small'))).toEqual(wanted)
  })

  test('takes 0, and any number past the last row, from both commands', async () => {
    const all = await textOf('newest')
    for (const cmd of [node, native]) {
      for (const count of ['0', '000', '9999', '9007199254740992', '18446744073709551616', '9'.repeat(400)]) {
        const wanted = { code: 0, out: Number(count) === 0 ? '' : all, err: '' }
        expect(await run([...cmd, 'draw', '--max-count', count], logOf('newest'))).toEqual(wanted)
      }
    }
  })
})

test('both commands take the value of a flag after a space or after an equals sign', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'branchline=graph-'))
  try {
    const refs = join(folder, 'refs')
    await Bun.write(refs, Bun.file(golden('small.refs')))
    const wanted = await run([...node, 'draw', '--refs', refs, '--max-count', '3'], logOf('small'))
    expect(wanted).toMatchObject({ code: 0, err: '' })
    for (const cmd of [node, native]) {
      expect(await run([...cmd, 'draw', '--refs', refs, '--max-count', '3'], logOf('small'))).toEqual(wanted)
      expect(await run([...cmd, 'draw', `--refs=${refs}`, '--max-count=3'], logOf('small'))).toEqual(wanted)
    }
  } finally {
    await rm(folder, { recursive: true })
  }
})

describe('a graph that is very wide', () => {
  const MAX_COLUMNS = 2000

  /** Row 2 has `columns` columns, and the line at its right end moves to the first column on the way to row 3. */
  const wideLog = (columns: number, times = 1): Blob => {
    let used = 0
    const next = (): string => hashOf(++used)
    const lines = Array.from({ length: times }, () => {
      const [tip, side, base] = [next(), next(), next()]
      const missing = Array.from({ length: columns - 1 }, next)
      return `${tip} 3 ${missing.join(' ')}\n${side} 2 ${base}\n${base} 1\n`
    })
    return new Blob(lines)
  }

  test('stops both commands before they draw a row that is wider than the limit', async () => {
    for (const cmd of [node, native]) {
      for (const columns of [MAX_COLUMNS + 1, 20_000]) {
        const err = `Row 2 is ${columns} columns wide, and draw stops at 2000. You can draw the rows above it with --max-count 1.\n`
        expect(await run([...cmd, 'draw'], wideLog(columns))).toEqual({ code: 1, out: '', err })
        expect(await run([...cmd, 'draw', '--max-count', '1'], wideLog(columns))).toMatchObject({ code: 0, err: '' })
      }
    }
  })

  test('draws up to the limit, in memory that does not grow with the number of wide rows', async () => {
    const texts: string[] = []
    for (const cmd of [node, native]) {
      const peaks: number[] = []
      for (const times of [1, 20]) {
        const child = Bun.spawn([...cmd, 'draw'], { stdin: wideLog(MAX_COLUMNS, times), stdout: 'pipe', stderr: 'pipe', env, ...LIMIT })
        const [out, err] = await Promise.all([child.stdout, child.stderr].map((stream) => new Response(stream).text()))
        expect({ code: await child.exited, err }).toEqual({ code: 0, err: '' })
        texts.push(out!)
        peaks.push(child.resourceUsage()!.maxRSS)
      }
      expect(peaks[1]!).toBeLessThan(4 * peaks[0]!)
    }
    expect(texts[2] === texts[0] && texts[3] === texts[1]).toBe(true)
    expect(Math.max(...texts[0]!.split('\n').map((line) => line.length))).toBeGreaterThanOrEqual(2 * MAX_COLUMNS - 1)
  })
})

describe('refs', () => {
  test('of commits that are not in the input are left out', async () => {
    const args = ['draw', '--refs', golden('long.refs')]
    expect(await run([...node, ...args], logOf('small'))).toMatchObject({ code: 0, err: '' })
    expect(await run([...native, ...args], logOf('small'))).toMatchObject({ code: 0, err: '' })
  })

  test('show the short name of a branch, a remote branch and a tag', async () => {
    const text = await textOf('small')
    expect(text).toContain(' (topic, origin/main)\n')
    expect(text).toContain(' (tag: v1.0)\n')
  })

  test('lose one prefix, and only the spaces and the carriage returns at the end of their line', async () => {
    const kept = ['\t', '\v', '\f', '\u00a0', '\u2028', '\u3000', '\ufeff'].map((end) => `a${end}`)
    const names = new Map([
      ['refs/heads/refs/tags/x', 'refs/tags/x'],
      ['refs/heads/refs/heads/x', 'refs/heads/x'],
      ['refs/remotes/refs/tags/x', 'refs/tags/x'],
      ['refs/tags/refs/heads/x', 'tag: refs/heads/x'],
      ['refs/notes/x', 'refs/notes/x'],
      ['refs/heads/a  \r', 'a'],
      ...kept.map((name) => [`refs/heads/${name}`, name] as const),
    ])
    const folder = await mkdtemp(join(tmpdir(), 'branchline-graph-'))
    try {
      const refs = join(folder, 'refs')
      await Bun.write(refs, [...names.keys()].map((name) => `${hashOf(1)} ${name}\n`).join(''))
      const wanted = { code: 0, out: `●  0000000 (${[...names.values()].join(', ')})\n`, err: '' }
      for (const cmd of [node, native]) {
        expect(await run([...cmd, 'draw', '--refs', refs], new Blob([`${hashOf(1)} 1\n`]))).toEqual(wanted)
      }
    } finally {
      await rm(folder, { recursive: true })
    }
  })
})

describe('the filters', () => {
  const id = (digit: string): string => digit.repeat(40)
  const digitsOf = (out: string): string[] => [...out.matchAll(/● {2}([0-9a-f]{7})/g)].map((match) => match[1]![0]!)

  /** A merge of 2 into 3, where 3 is the first parent. */
  const merge = new Blob([`${id('1')} 4 ${id('3')} ${id('2')}\n${id('2')} 3 ${id('4')}\n${id('3')} 2 ${id('4')}\n${id('4')} 1\n`])

  /** Draws with the files in the folder of the command, so a message names them as they were typed. */
  async function drawWith(files: Record<string, string>, args: string[], log: Blob = merge): Promise<Result> {
    const folder = await mkdtemp(join(tmpdir(), 'branchline-graph-'))
    try {
      for (const [name, text] of Object.entries(files)) await Bun.write(join(folder, name), text)
      return await run([...node, 'draw', ...args], log, {}, folder)
    } finally {
      await rm(folder, { recursive: true })
    }
  }

  test('--branch needs --refs', async () => {
    const err = '--branch needs --refs <file>, because the log holds no branch names.\n'
    expect(await drawWith({}, ['--branch', 'main'])).toEqual({ code: 2, out: '', err })
  })

  test('--branch says which name the refs file does not have', async () => {
    const refs = `${id('1')} refs/heads/main\n`
    const wanted = { code: 1, out: '', err: 'No branch mian in refs.txt.\n' }
    expect(await drawWith({ 'refs.txt': refs }, ['--refs', 'refs.txt', '--branch', 'mian'])).toEqual(wanted)
  })

  test('--branch says when the commit of a ref is not in the log', async () => {
    const refs = `${id('9')} refs/heads/gone\n${id('1')} refs/tags/gone\n`
    const wanted = { code: 1, out: '', err: 'Branch gone points at a commit that is not in the log.\n' }
    expect(await drawWith({ 'refs.txt': refs }, ['--refs', 'refs.txt', '--branch', 'gone'])).toEqual(wanted)
  })

  test('--branch reads a name as a full name, a local branch, a remote branch and then a tag', async () => {
    const roots = new Blob(Array.from('123456789', (digit) => `${id(digit)} 1\n`))
    const refs = [
      [1, 'refs/tags/a'],
      [2, 'refs/heads/a'],
      [3, 'refs/tags/b'],
      [4, 'refs/remotes/b'],
      [5, 'refs/tags/c'],
      [6, 'refs/heads/refs/tags/a'],
      [7, 'refs/heads/d'],
      [8, 'refs/remotes/d'],
      [9, 'HEAD'],
    ].map(([digit, name]) => `${id(String(digit))} ${name} \r\n`)
    const args = ['--refs', 'refs.txt', '--branch', 'a', '--branch=b', '--branch', 'c', '--branch', 'refs/tags/a']
    const { code, out, err } = await drawWith({ 'refs.txt': refs.join('') }, [...args, '--branch', 'd', '--branch', 'HEAD'], roots)
    expect({ code, err, shown: digitsOf(out) }).toEqual({ code: 0, err: '', shown: ['1', '2', '4', '5', '7', '9'] })
  })

  test('--first-parent hides what a merge brought in, and --max-count counts the rows that are left', async () => {
    const { code, out, err } = await drawWith({}, ['--first-parent', '--max-count', '2'])
    expect({ code, err, shown: digitsOf(out) }).toEqual({ code: 0, err: '', shown: ['1', '3'] })
  })

  test('--first-parent takes no value', async () => {
    const wanted = { code: 2, out: '', err: '--first-parent takes no value.\n' }
    expect(await drawWith({}, ['--first-parent=no'])).toEqual(wanted)
  })

  test('--matching says which line is not a hash, with no stack trace', async () => {
    const found = `${id('1')}\ncommit ${id('1')}\nAuthor: Test <test@example.com>\n`
    const err =
      'Line 2 of found.txt is not a commit hash. Write the file with: git log --no-show-signature --format=%H\n'
    expect(await drawWith({ 'found.txt': found }, ['--matching', 'found.txt'])).toEqual({ code: 1, out: '', err })
  })

  test('--matching says when it cannot read the file', async () => {
    const wanted = { code: 1, out: '', err: 'Cannot read matching file found.txt\n' }
    expect(await drawWith({}, ['--matching=found.txt'])).toEqual(wanted)
  })

  test('a search that finds nothing is no mistake', async () => {
    const wanted = { code: 0, out: '', err: 'No commit passes the filters.\n' }
    expect(await drawWith({ 'found.txt': '' }, ['--matching', 'found.txt'])).toEqual(wanted)
  })

  test('--max-count 0 says nothing about the filters', async () => {
    expect(await drawWith({}, ['--first-parent', '--max-count', '0'])).toEqual({ code: 0, out: '', err: '' })
  })

  test('--matching draws what it has and counts the 1 commit that is not in the log', async () => {
    const found = `${id('4')}\n${id('9')}\n`
    const err = '1 commit of found.txt is not in the log.\n'
    expect(await drawWith({ 'found.txt': found }, ['--matching', 'found.txt'])).toEqual({ code: 0, out: '●  4444444\n', err })
  })

  test('--matching counts the commits that are not in the log also when no commit passes', async () => {
    const found = `${id('7')}\n${id('8')}\n${id('9')}\n`
    const err = '3 commits of found.txt are not in the log.\nNo commit passes the filters.\n'
    expect(await drawWith({ 'found.txt': found }, ['--matching', 'found.txt'])).toEqual({ code: 0, out: '', err })
  })

  test('--matching draws the stored text of small', async () => {
    const args = ['draw', '--refs', golden('small.refs'), '--matching', golden('small.matching')]
    const wanted = { code: 0, out: await textOf('small-matching'), err: '' }
    expect(await run([...node, ...args], logOf('small'))).toEqual(wanted)
  })

  test('a pipe that closes early is no mistake for a filtered view', async () => {
    const log = Array.from({ length: 40_000 }, (_, i) => `${hashOf(i)} 1 ${hashOf(i + 1)}\n`)
    const line = 'exec "$@" > >(head -40)'
    const { code, out, err } = await run(['bash', '-c', line, 'bash', ...node, 'draw', '--first-parent'], new Blob(log))
    expect({ code, err }).toEqual({ code: 0, err: '' })
    expect(out.trimEnd().split('\n').length).toBe(40)
  })

  // The hidden commits put each commit number 600 above its row, and the wide row is in the second batch.
  test('a row that is too wide is named by its place in the view', async () => {
    const chain = (first: number): string[] =>
      Array.from({ length: 600 }, (_, i) => `${hashOf(first + i)} 4 ${i < 599 ? hashOf(first + i + 1) : ''}\n`)
    const [hidden, shown] = [chain(10_000), chain(20_000)]
    const missing = Array.from({ length: 2000 }, (_, i) => hashOf(30_000 + i))
    const wide = [`${hashOf(1)} 3 ${missing.join(' ')}\n`, `${hashOf(2)} 2 ${hashOf(3)}\n`, `${hashOf(3)} 1\n`]
    const log = new Blob([...hidden, ...shown, ...wide])
    const found = { 'found.txt': [...shown, ...wide].map((line) => `${line.slice(0, 40)}\n`).join('') }
    const err = 'Row 602 is 2001 columns wide, and draw stops at 2000. You can draw the rows above it with --max-count 601.\n'
    const stopped = await drawWith(found, ['--matching', 'found.txt'], log)
    expect({ code: stopped.code, err: stopped.err }).toEqual({ code: 1, err })
    const above = await drawWith(found, ['--matching', 'found.txt', '--max-count', '601'], log)
    expect({ code: above.code, err: above.err, rows: above.out.match(/●/g)?.length }).toEqual({ code: 0, err: '', rows: 601 })
  })
})

describe('--color', () => {
  const escapes = /\x1b\[[0-9;]*m/g
  const draw = 'exec "$@" < "$LOG"'
  const extra = { LOG: golden('small.records') }
  const args = [...node, 'draw', '--refs', golden('small.refs')]

  test('auto is plain in a pipe and coloured in a terminal', async () => {
    const plain = await textOf('small')
    expect((await run(args, logOf('small'))).out).toBe(plain)
    const { code, out } = await runInTerminal(draw, args, extra)
    expect(code).toBe(0)
    expect(out).toMatch(escapes)
    expect(out.replaceAll(escapes, '')).toBe(plain)
  })

  test('auto uses the colours that the terminal has', async () => {
    const plain = await textOf('small')
    const deep = (await runInTerminal(draw, args, extra)).out
    expect(deep).toContain('\x1b[38;2;')
    expect(deep).not.toContain('\x1b[38;5;')
    const indexed = (await runInTerminal(draw, args, { ...extra, COLORTERM: '' })).out
    expect(indexed).toContain('\x1b[38;5;')
    expect(indexed).not.toContain('\x1b[38;2;')
    expect(indexed.replaceAll(escapes, '')).toBe(plain)
    expect((await runInTerminal(draw, args, { ...extra, COLORTERM: '', TERM: 'xterm' })).out).toBe(plain)
  })

  test('auto does not lose colours to FORCE_COLOR=1', async () => {
    expect((await runInTerminal(draw, args, { ...extra, FORCE_COLOR: '1' })).out).toContain('\x1b[38;2;')
  })

  test('auto is plain in a terminal with NO_COLOR, and an empty NO_COLOR does not count', async () => {
    const plain = await textOf('small')
    expect((await runInTerminal(draw, args, { ...extra, NO_COLOR: '1' })).out).toBe(plain)
    expect((await runInTerminal(draw, args, { ...extra, NO_COLOR: '' })).out).toMatch(escapes)
  })

  test('always colours a pipe, with and without NO_COLOR', async () => {
    const plain = await textOf('small')
    const { out } = await run([...args, '--color', 'always'], logOf('small'))
    expect(out).toMatch(escapes)
    expect(out.replaceAll(escapes, '')).toBe(plain)
    expect((await run([...args, '--color', 'always'], logOf('small'), { NO_COLOR: '1' })).out).toBe(out)
  })

  test('never is plain in a terminal, with and without NO_COLOR', async () => {
    const plain = await textOf('small')
    const never = [...args, '--color', 'never']
    expect((await runInTerminal(draw, never, extra)).out).toBe(plain)
    expect((await runInTerminal(draw, never, { ...extra, NO_COLOR: '1' })).out).toBe(plain)
  })

  test('takes the colour of a lane from colorOf, and leaves colour 0 to the terminal', async () => {
    const [a, b, c] = [hashOf(1), hashOf(2), hashOf(3)]
    const log = new Blob([`${a} 3 ${c} ${b}\n${b} 2 ${c}\n${c} 1\n`])
    const { out } = await run([...node, 'draw', '--color', 'always'], log)
    expect(out.split('\n')[0]).toBe('●  0000000')
    const colors = [...out.matchAll(/\x1b\[38;2;([0-9;]+)m/g)].map((match) => match[1])
    expect(new Set(colors)).toEqual(new Set([colorOf(2)!.join(';')]))
  })
})

describe('a mistake prints one line and no stack trace', () => {
  const noInput = `No input. Run: git log ${LOG_FORMAT} | branchline-graph draw\n`
  const notRecord = (line: number) =>
    `Line ${line} is not a commit record, repeats a commit, or lists a commit below its parent. ` +
    'Expected: <hash> <commit time> <parent hashes>, in the order of git log --date-order\n'

  for (const [name, cmd] of [['Node', node], ['native', native]] as const) {
    test(`with no pipe, from the ${name} command`, async () => {
      expect(await runInTerminal('exec "$@"', [...cmd, 'draw'])).toMatchObject({ code: 2, out: noInput })
    })

    test(`for a folder as standard input, from the ${name} command`, async () => {
      const result = await run(['sh', '-c', 'exec "$@" < /', 'sh', ...cmd, 'draw'], 'ignore')
      expect(result).toEqual({ code: 1, out: '', err: 'Cannot read standard input, because it is a folder\n' })
    })

    test(`for the plain output of git log, from the ${name} command`, async () => {
      const log = new Blob([`commit ${hashOf(1)}\nAuthor: Test <test@example.com>\n\n    message\n`])
      expect(await run([...cmd, 'draw'], log)).toEqual({ code: 1, out: '', err: notRecord(1) })
    })

    test(`for a commit that comes twice or below its parent, from the ${name} command`, async () => {
      for (const parent of ['', hashOf(1)]) {
        const log = new Blob([`${hashOf(1)} 2\n${hashOf(parent ? 2 : 1)} 1 ${parent}\n`])
        expect(await run([...cmd, 'draw'], log)).toEqual({ code: 1, out: '', err: notRecord(2) })
      }
    })

    test(`for a refs file that is not there, before the ${name} command reads the input`, async () => {
      const child = Bun.spawn([...cmd, 'draw', '--refs', '/no/such/file'], {
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
        env,
        ...LIMIT,
      })
      // The input stays open until the command has stopped, so a command that waits for it runs into the time limit.
      expect(await child.exited).toBe(1)
      expect(await new Response(child.stderr).text()).toBe('Cannot read refs file /no/such/file\n')
      expect(await new Response(child.stdout).text()).toBe('')
      await child.stdin.end()
    })

    test(`for a refs file with a bad line, from the ${name} command`, async () => {
      const err = 'Line 1 of the refs is not a ref. Expected: <hash> <full ref name>\n'
      expect(await run([...cmd, 'draw', '--refs', cli], logOf('small'))).toEqual({ code: 1, out: '', err })
    })

    test(`for a flag it does not know, from the ${name} command`, async () => {
      const mistakes = [['--colour', 'never'], ['--colour=never'], ['-x=1'], ['x=1']]
      const shown = ['flag --colour', 'flag --colour', 'flag -x=1', 'argument x=1']
      for (const [i, args] of mistakes.entries()) {
        const { code, out, err } = await run([...cmd, 'draw', ...args], logOf('small'))
        expect({ code, out }).toEqual({ code: 2, out: '' })
        expect(err).toStartWith(`Unknown ${shown[i]}. draw accepts --refs <file>, --max-count <n>`)
        expect(err.trimEnd()).not.toContain('\n')
        const filters = ['--branch <name>', '--matching <file>', '--first-parent']
        expect(filters.filter((filter) => err.includes(filter))).toEqual(cmd === node ? filters : [])
      }
    })

    test(`for a bad --max-count, from the ${name} command`, async () => {
      for (const value of ['-1', '+1', '1.5', 'ten', '', ' 1', '1e3', '1=1', '99999999999999999999999x']) {
        const err = `--max-count takes a whole number from 0, not "${value}".\n`
        for (const args of [['--max-count', value], [`--max-count=${value}`]]) {
          expect(await run([...cmd, 'draw', ...args], logOf('small'))).toEqual({ code: 2, out: '', err })
        }
      }
    })

    test(`for a flag with no value, from the ${name} command`, async () => {
      for (const flag of ['--refs', '--max-count']) {
        const wanted = { code: 2, out: '', err: `${flag} needs a value.\n` }
        expect(await run([...cmd, 'draw', flag], logOf('small'))).toEqual(wanted)
      }
      const wanted = { code: 1, out: '', err: 'Cannot read refs file \n' }
      expect(await run([...cmd, 'draw', '--refs='], logOf('small'))).toEqual(wanted)
    })

    test(`for a wrong or missing command, from the ${name} command`, async () => {
      const wrong = { code: 2, out: '', err: 'Unknown command paint. Run: branchline-graph draw\n' }
      expect(await run([...cmd, 'paint'], logOf('small'))).toEqual(wrong)
      const missing = { code: 2, out: '', err: 'No command. Run: branchline-graph draw\n' }
      expect(await run([...cmd], logOf('small'))).toEqual(missing)
    })

    test(`but a pipe that closes early is no mistake for the ${name} command`, async () => {
      const log = Array.from({ length: 40_000 }, (_, i) => `${hashOf(i)} 1 ${hashOf(i + 1)}\n`)
      const line = 'exec "$@" > >(head -40)'
      const { code, out, err } = await run(['bash', '-c', line, 'bash', ...cmd, 'draw'], new Blob(log))
      expect({ code, err }).toEqual({ code: 0, err: '' })
      expect(out.trimEnd().split('\n').length).toBe(40)
    })

    test(`for a bad line with much input after it, from the ${name} command`, async () => {
      const log = new Blob([await logOf('small').text(), 'not a record\n'.repeat(1_000_000)])
      expect(await run([...cmd, 'draw'], log)).toEqual({ code: 1, out: '', err: notRecord(14) })
    })
  }

  test('for a bad --color', async () => {
    const wanted = { code: 2, out: '', err: '--color takes auto, always or never, not "red".\n' }
    expect(await run([...node, 'draw', '--color', 'red'], logOf('small'))).toEqual(wanted)
  })
})

describe('help', () => {
  test('goes to standard output and shows both git lines', async () => {
    for (const args of [['--help'], ['draw', '--help'], ['-h']]) {
      const { code, out, err } = await run([...node, ...args], 'ignore')
      expect({ code, err }).toEqual({ code: 0, err: '' })
      expect(out).toContain(`git log --all ${LOG_FORMAT} | branchline-graph draw`)
      expect(out).toContain('git for-each-ref --format=')
      const flags = ['--refs', '--branch', '--matching', '--first-parent', '--max-count', '--color', '--help', '--version']
      for (const flag of flags) expect(out).toContain(flag)
    }
  })

  test('says that auto ignores FORCE_COLOR and what to pass in its place', async () => {
    const { out } = await run([...node, '--help'], 'ignore')
    const line = out.split('\n').find((text) => text.includes('FORCE_COLOR'))
    expect(line?.trim()).toBe('auto ignores FORCE_COLOR, so pass --color always or --color never to choose')
  })

  test('starts every description in the same column', async () => {
    const { out } = await run([...node, '--help'], 'ignore')
    const options = out.split('\n').filter((text) => /^ {2}--| FORCE_COLOR/.test(text))
    expect(options.length).toBe(9)
    expect(new Set(options.map((text) => text.search(/(?<= {2})[^ -]/))).size).toBe(1)
  })

  test('shows a git for-each-ref line that gives the commit of an annotated tag', async () => {
    const { out } = await run([...node, '--help'], 'ignore')
    const line = out.split('\n').find((text) => text.includes('git for-each-ref'))!.trim().replace(/ > \S+$/, '')
    await withRepository(async (inFolder) => {
      await inFolder('git commit -q --allow-empty -m one')
      await inFolder('git tag light')
      await inFolder('git tag -a -m one annotated')
      const commit = await inFolder('git rev-parse HEAD')
      const refs = await inFolder(line)
      expect(refs.split('\n')).toEqual([`${commit} refs/heads/main`, `${commit} refs/tags/annotated`, `${commit} refs/tags/light`])
    })
  })

  test('shows a git log line that draws signed commits and commits with a broken date', async () => {
    const { out } = await run([...node, '--help'], 'ignore')
    const [, line] = /^Usage: (git log .*) \| branchline-graph draw$/m.exec(out)!
    await withRepository(async (inFolder) => {
      const tree = await inFolder('git mktree', '')
      const signature = 'gpgsig -----BEGIN PGP SIGNATURE-----\n \n bm90IGEgc2lnbmF0dXJl\n -----END PGP SIGNATURE-----\n'
      const hashes: string[] = []
      for (const [date, extra] of [[''], [' -5 +0000'], [' 99999999999999999999 +0000'], [''], [' 1700000000 +0000', signature]]) {
        const parent = hashes.length === 0 ? '' : `parent ${hashes[0]}\n`
        const commit = `tree ${tree}\n${parent}author t <t>${date}\ncommitter t <t>${date}\n${extra ?? ''}\none\n`
        hashes.unshift(await inFolder('git hash-object -t commit -w --literally --stdin', commit))
      }
      await inFolder(`git update-ref refs/heads/main ${hashes[0]}`)
      await inFolder('git config log.showSignature true')
      expect(await inFolder("git log --format='%H'")).not.toBe(hashes.join('\n'))
      const log = await inFolder(line!)
      const drawn = hashes.map((hash) => `●  ${hash.slice(0, 7)}\n`)
      for (const cmd of [node, native]) {
        const { code, out: text, err } = await run([...cmd, 'draw'], new Blob([log]))
        expect({ code, err }).toEqual({ code: 0, err: '' })
        expect(text.split(/(?<=\n)/).filter((row) => row.startsWith('●'))).toEqual(drawn)
      }
    })
  })

  test('--version prints the version of the package', async () => {
    expect(await run([...node, '--version'], 'ignore')).toEqual({ code: 0, out: `${manifest.version}\n`, err: '' })
  })
})
