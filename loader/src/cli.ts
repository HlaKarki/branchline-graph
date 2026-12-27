#!/usr/bin/env node
import { fstatSync, readFileSync } from 'node:fs'
import { isatty } from 'node:tty'
import { colorOf } from './color.js'
import { CELL_INTS, ELEMENT_COLUMN, ELEMENT_INTS, ROW_COUNT, ROW_INTS } from './core.js'
import { Graph } from './graph.js'
import { COLOR_MODES, colorBits, paletteIndex, type ColorBits, type ColorMode } from './terminal.js'
import { textLines } from './text.js'

interface DrawOptions {
  refs: string | undefined
  maxCount: number
  color: ColorMode
}

const LOG_FORMAT = "--date-order --no-show-signature --format='%H %ct %P'"
// A tag can point at a tag object, and the graph knows only commits.
const REFS_LINE =
  "git for-each-ref --format='%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end) %(refname)'"

const HELP = `Usage: git log --all ${LOG_FORMAT} | branchline-graph draw

Draws the commit graph of a repository as text.

  --refs <file>                 Show branch and tag names, and colour the lanes by branch
  --max-count <n>               Print only the first n commits
  --color auto|always|never     auto colours a terminal with 256 colours or more, unless NO_COLOR is set
                                auto ignores FORCE_COLOR, so pass --color always or --color never to choose
  --help                        Show this text
  --version                     Show the version

You can write the refs file with:
  ${REFS_LINE} > refs.txt
`

const NO_INPUT = `No input. Run: git log ${LOG_FORMAT} | branchline-graph draw`
const DRAW_FLAGS = 'draw accepts --refs <file>, --max-count <n>, --color auto|always|never.'

const BATCH_ROWS = 512
// A line that crosses a row takes up to one text line per column, so the text grows with the square of the width.
// The widest row of the Linux kernel has 536 columns.
const MAX_COLUMNS = 2000
const SHORT_HASH = 7
const DEFAULT_COLOR = '\x1b[39m'

/** A message for the person at the terminal, with the exit code that goes with it. */
class CommandError extends Error {
  readonly exitCode: number

  constructor(message: string, exitCode: number) {
    super(message)
    this.exitCode = exitCode
  }
}

const usageError = (message: string): CommandError => new CommandError(message, 2)

async function main(args: readonly string[]): Promise<void> {
  if (args.includes('--help') || args.includes('-h')) return write(HELP)
  if (args.includes('--version')) return write(`${packageVersion()}\n`)
  const [command, ...flags] = args
  if (command === undefined) throw usageError('No command. Run: branchline-graph draw')
  if (command !== 'draw') throw usageError(`Unknown command ${command}. Run: branchline-graph draw`)
  await draw(parseFlags(flags))
}

function parseFlags(args: readonly string[]): DrawOptions {
  const options: DrawOptions = { refs: undefined, maxCount: Infinity, color: 'auto' }
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!
    const equals = arg.startsWith('--') ? arg.indexOf('=') : -1
    const flag = equals === -1 ? arg : arg.slice(0, equals)
    const takeValue = (): string => {
      const value = equals === -1 ? args[++at] : arg.slice(equals + 1)
      if (value === undefined) throw usageError(`${flag} needs a value.`)
      return value
    }
    if (flag === '--refs') options.refs = takeValue()
    else if (flag === '--max-count') options.maxCount = parseCount(takeValue())
    else if (flag === '--color') options.color = parseColorMode(takeValue())
    else throw usageError(`Unknown ${flag.startsWith('-') ? 'flag' : 'argument'} ${flag}. ${DRAW_FLAGS}`)
  }
  return options
}

function parseCount(value: string): number {
  if (/^[0-9]+$/.test(value)) return Number(value)
  throw usageError(`--max-count takes a whole number from 0, not "${value}".`)
}

function parseColorMode(value: string): ColorMode {
  const mode = COLOR_MODES.find((name) => name === value)
  if (mode === undefined) throw usageError(`--color takes auto, always or never, not "${value}".`)
  return mode
}

async function draw({ refs: refsPath, maxCount, color }: DrawOptions): Promise<void> {
  if (isatty(0)) throw usageError(NO_INPUT)
  const refs = refsPath === undefined ? new Uint8Array(0) : readRefs(refsPath)
  // Node reads a folder as an empty stream.
  if (fstatSync(0).isDirectory()) throw new CommandError('Cannot read standard input, because it is a folder', 1)
  const loader = Graph.begin()
  for await (const chunk of process.stdin) loader.push(chunk)
  const graph = loader.finish(refs)

  const labels = labelsOf(graph, refs)
  const bits = colorBits(color, terminalDepth())
  const view = graph.view()
  const rows = Math.min(maxCount, view.rowCount)
  for (let start = 0; start < rows; ) {
    const end = Math.min(start + BATCH_ROWS, rows)
    const above = start === 0 ? 0 : 1
    const packed = view.pack(start - above, end - start + above)
    const step = rowsAtOnce(widthOf(packed))
    const isSplit = step < end - start
    for (; start < end; start += step) {
      const drawn = isSplit ? view.draw(start, Math.min(step, end - start)) : view.drawPacked(packed, above)
      let text = ''
      for (const { commit, cells } of textLines(drawn)) {
        text += bits === 0 ? plainText(cells) : coloredText(cells, bits)
        if (commit !== undefined) text += `  ${graph.hashOf(commit)!.slice(0, SHORT_HASH)}`
        const names = commit === undefined ? undefined : labels.get(commit)
        if (names) text += ` (${names.join(', ')})`
        text += '\n'
      }
      await write(text)
    }
    start = end
  }
}

/** The number of columns of the widest row. A row that is too wide to draw is an error. */
function widthOf(packed: Int32Array): number {
  let widest = 0
  for (let at = 0; at < packed.length; ) {
    const row = packed[at]!
    const end = at + ROW_INTS + packed[at + ROW_COUNT]! * ELEMENT_INTS
    for (at += ROW_INTS; at < end; at += ELEMENT_INTS) widest = Math.max(widest, packed[at + ELEMENT_COLUMN]! + 1)
    if (widest > MAX_COLUMNS) {
      const problem = `Row ${row + 1} is ${widest} columns wide, and draw stops at ${MAX_COLUMNS}.`
      throw new CommandError(`${problem} You can draw the rows above it with --max-count ${row}.`, 1)
    }
  }
  return widest
}

/** How many rows of this width take no more memory than one row of the greatest width. */
function rowsAtOnce(columns: number): number {
  return Math.max(1, Math.floor(MAX_COLUMNS ** 2 / columns ** 2))
}

function terminalDepth(): number {
  // FORCE_COLOR=1 would lower the depth to 16 colours, and Node 20 and 22 take an empty NO_COLOR as set.
  const { NO_COLOR, FORCE_COLOR: _, ...env } = process.env
  return process.stdout.isTTY && !NO_COLOR ? process.stdout.getColorDepth(env) : 1
}

function readRefs(path: string): Uint8Array {
  try {
    return readFileSync(path)
  } catch {
    throw new CommandError(`Cannot read refs file ${path}`, 1)
  }
}

function labelsOf(graph: Graph, refs: Uint8Array): Map<number, string[]> {
  const labels = new Map<number, string[]>()
  for (const line of new TextDecoder().decode(refs).split('\n')) {
    // The parser takes off these two characters, and trim() would also take off others that a ref name can end with.
    const [hash = '', name = ''] = line.replace(/[ \r]+$/, '').split(/ +/)
    const commit = graph.indexOf(hash)
    if (commit === undefined) continue
    const label = shortName(name)
    const names = labels.get(commit)
    if (names) names.push(label)
    else labels.set(commit, [label])
  }
  return labels
}

function shortName(name: string): string {
  return name.replace(/^refs\/(heads|remotes|tags)\//, (_, kind) => (kind === 'tags' ? 'tag: ' : ''))
}

function plainText(cells: Int32Array): string {
  let text = ''
  for (let at = 0; at < cells.length; at += CELL_INTS) text += String.fromCodePoint(cells[at]!)
  return text
}

function coloredText(cells: Int32Array, bits: Exclude<ColorBits, 0>): string {
  let text = ''
  let current = 0
  for (let at = 0; at < cells.length; at += CELL_INTS) {
    const glyph = String.fromCodePoint(cells[at]!)
    const color = cells[at + 1]!
    if (color !== current && glyph !== ' ') {
      text += colorCode(color, bits)
      current = color
    }
    text += glyph
  }
  return current === 0 ? text : text + DEFAULT_COLOR
}

const colorCodes = { 8: new Map<number, string>(), 24: new Map<number, string>() }

function colorCode(color: number, bits: Exclude<ColorBits, 0>): string {
  let code = colorCodes[bits].get(color)
  if (code === undefined) {
    const rgb = colorOf(color)
    if (rgb === null) code = DEFAULT_COLOR
    else code = bits === 24 ? `\x1b[38;2;${rgb.join(';')}m` : `\x1b[38;5;${paletteIndex(rgb)}m`
    colorCodes[bits].set(color, code)
  }
  return code
}

function packageVersion(): string {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  return version
}

function write(text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write(text, (error) => (error ? reject(error) : resolve()))
  })
}

function exitCodeOf(error: unknown): number {
  if (error instanceof Error && 'code' in error && error.code === 'EPIPE') return 0
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  return error instanceof CommandError ? error.exitCode : 1
}

// write() reports a closed pipe too, but Node stops with a stack trace when nothing listens here.
process.stdout.on('error', () => {})

try {
  await main(process.argv.slice(2))
} catch (error) {
  process.exitCode = exitCodeOf(error)
}
