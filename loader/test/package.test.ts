import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import manifest from '../package.json' with { type: 'json' }
import { Graph } from '../src/index.js'
import { compileFile } from '../src/wasm.js'
import { LIMIT, TIME_LIMIT, bytesOf, errorOf } from './support.js'

const LOG = `${'a'.repeat(40)} 1\n`
const loaderFolder = fileURLToPath(new URL('..', import.meta.url))

const TEXTS = ['LICENSE', 'NOTICE', 'README.md']

describe('npm pack', () => {
  let root: string
  let copy: string

  // Packing deletes and rebuilds dist, which other tests and programs read, so it runs in a copy.
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'branchline-graph-package-'))
    copy = join(root, 'loader')
    for (const name of TEXTS) copyFileSync(join(loaderFolder, '..', name), join(root, name))
    const left = ['node_modules', 'dist'].map((name) => join(loaderFolder, name))
    cpSync(loaderFolder, copy, { recursive: true, filter: (path) => !left.includes(path) })
    symlinkSync(join(loaderFolder, 'node_modules'), join(copy, 'node_modules'))
  })
  afterEach(() => rmSync(root, { recursive: true }))

  const pack = () => Bun.spawnSync(['npm', 'pack', '--dry-run', '--json', '--offline'], { cwd: copy, ...LIMIT })
  const textsLeft = () => TEXTS.filter((name) => existsSync(join(copy, name)))

  test('takes the build, the wasm file and the texts of the repository, and nothing else', () => {
    const run = pack()
    expect({ code: run.exitCode, err: run.exitCode === 0 ? '' : run.stderr.toString() }).toEqual({ code: 0, err: '' })
    const out = run.stdout.toString()
    // The build script prints its own lines before the list.
    const [packed] = JSON.parse(out.slice(out.search(/^\[$/m))) as [{ files: { path: string }[] }]
    const files = packed.files.map(({ path }) => path).sort()

    const sources = readdirSync(join(loaderFolder, 'src'))
    // Everything in src ships, so a test file must not be there.
    expect(sources.filter((name) => name.includes('.test.'))).toEqual([])
    const built = sources.flatMap((name) => {
      const path = `dist/${name.replace(/\.ts$/, '')}`
      return [`${path}.js`, `${path}.d.ts`]
    })
    expect(files).toEqual([...built, ...TEXTS, 'graph.wasm', 'package.json'].sort())

    // npm drops a path outside the package without a word.
    expect(manifest.files.filter((path) => relative(copy, join(copy, path)).startsWith('..'))).toEqual([])

    const { types, default: entry } = manifest.exports['.']
    for (const path of [types, entry, manifest.exports['./graph.wasm'], manifest.bin['branchline-graph']]) {
      expect(files).toContain(path.replace(/^\.\//, ''))
    }
    expect(textsLeft()).toEqual([])
  }, 2 * TIME_LIMIT)

  const broken: [name: string, change: () => void, reason: string][] = [
    ['is missing', () => rmSync(join(copy, 'graph.wasm')), 'ENOENT: no such file or directory'],
    ['is not WebAssembly', () => writeFileSync(join(copy, 'graph.wasm'), 'junk'), 'WebAssembly.Module(): '],
    ['has another version than the loader', () => {
      const path = join(copy, 'src/engine.ts')
      writeFileSync(path, readFileSync(path, 'utf8').replace(/ABI_VERSION = \d+/, 'ABI_VERSION = 0'))
    }, 'This graph.wasm has version '],
  ]
  for (const [name, change, reason] of broken) {
    test(`fails with one line when graph.wasm ${name}`, () => {
      change()
      const run = pack()
      expect(run.exitCode).toBe(1)
      // npm and Bun print the scripts they run, and npm adds its own error lines.
      const own = run.stderr.toString().split('\n').filter((line) => !/^($|npm |> |\$ )/.test(line))
      expect(own).toEqual([expect.stringMatching(/^graph\.wasm cannot be packed\. Run scripts\/build-wasm\.sh first\. /)])
      expect(own[0]).toContain(reason)
      expect(textsLeft()).toEqual([])
    }, 2 * TIME_LIMIT)
  }
})

test('begin with no options reads the graph.wasm beside the module', () => {
  const loader = Graph.begin()
  loader.push(bytesOf(LOG))
  expect(loader.finish().commitCount).toBe(1)
})

test('begin takes the bytes of the wasm file', async () => {
  const wasm = await Bun.file(new URL('../graph.wasm', import.meta.url)).arrayBuffer()
  expect(Graph.begin(0, { wasm }).finish().commitCount).toBe(0)
})

test('a graph.wasm in the package that does not compile throws EngineFailed with the reason', () => {
  const error = errorOf(() => compileFile(new URL('../package.json', import.meta.url)))
  expect(error.code).toBe('EngineFailed')
  expect(error.message).toStartWith('Cannot start graph.wasm: ')
  expect(error.cause).toBeInstanceOf(WebAssembly.CompileError)
})

test('the package loads with no Node module, and then needs the wasm option', async () => {
  const entry = fileURLToPath(new URL('../src/index.ts', import.meta.url))
  const built = await Bun.build({ entrypoints: [entry], target: 'browser', external: ['node:*'] })
  const code = await built.outputs[0]!.text()
  expect(new Bun.Transpiler().scanImports(code)).toEqual([])

  const wasmPath = fileURLToPath(new URL('../graph.wasm', import.meta.url))
  const script = `
    const wasm = await Bun.file(${JSON.stringify(wasmPath)}).arrayBuffer()
    const print = console.log
    delete globalThis.process
    const { Graph } = await import('data:text/javascript;base64,${Buffer.from(code).toString('base64')}')
    const loader = Graph.begin(0, { wasm })
    loader.push(new TextEncoder().encode(${JSON.stringify(LOG)}))
    let code = 'no error'
    try { Graph.begin() } catch (error) { code = error.code + ': ' + error.message }
    print(typeof process, loader.finish().commitCount, code)
  `
  const run = Bun.spawnSync([process.execPath, '-e', script], LIMIT)
  expect(run.stderr.toString()).toBe('')
  const message = 'Cannot read graph.wasm here. Pass its bytes or its compiled module as the wasm option.'
  expect(run.stdout.toString()).toBe(`undefined 1 EngineFailed: ${message}\n`)
}, 2 * TIME_LIMIT)
