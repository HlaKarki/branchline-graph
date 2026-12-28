import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import manifest from '../package.json' with { type: 'json' }
import { Graph } from '../src/index.js'
import { compileFile } from '../src/wasm.js'
import { LIMIT, TIME_LIMIT, bytesOf, errorOf } from './support.js'

const LOG = `${'a'.repeat(40)} 1\n`
const loaderFolder = fileURLToPath(new URL('..', import.meta.url))

const TEXTS = ['LICENSE', 'NOTICE', 'README.md']

/** A program that uses every export of the package. */
const CONSUMER = `
import { CommitSet, EngineError, Graph, GraphLoader, View, colorOf, unpackRows } from 'branchline-graph'
import type { BeginOptions, Dot, ErrorCode, Line, Row, RowRange, ViewOptions } from 'branchline-graph'

declare const bytes: Uint8Array
const options: BeginOptions = { wasm: bytes, maxBytes: 5, hashSeed: 5n }
const loader: GraphLoader = Graph.begin(0, options)
Graph.begin(0, { wasm: bytes.buffer as ArrayBuffer })
loader.push(bytes)
const graph: Graph = loader.finish(bytes)
const view: View = graph.view()
const ranges: RowRange[] = view.setLongLinesHidden(false)
const rows: Row[] = unpackRows(view.rows(0, graph.commitCount))
const [dot, line]: [Dot | undefined, Line | undefined] = [rows[0]?.dot, rows[0]?.lines[0]]
const code: ErrorCode = new EngineError('BadRef', 'No ref').code
export const results = [ranges, dot, line, code, colorOf(5)]

const filters: ViewOptions = { heads: [0], matching: bytes, firstParent: true }
const missing: number = graph.view(filters).missingCount
const children: number[] = graph.children(0)
const containing: number[] = graph.containingHeads(0)
const set: CommitSet = graph.reachableFrom(containing)
const [size, has]: [number, boolean] = [set.size, set.has(0)]
set.free()
export const questions = [missing, children, size, has]

// @ts-expect-error
new CommitSet()
// @ts-expect-error
new Graph()
// @ts-expect-error
new GraphLoader()
// @ts-expect-error
new View()
// @ts-expect-error
Graph.begin(0, { wasm: 'graph.wasm' })
// @ts-expect-error
Graph.begin(0, { wasm: Promise.resolve(bytes) })
`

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
  }, 2 * TIME_LIMIT)

  test('is published with the README of the repository, and leaves no copies of the texts', async () => {
    let published: { versions: Record<string, { readme?: string }> } | undefined
    const registry = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        if (request.method !== 'PUT') return Response.json({}, { status: 404 })
        published = (await request.json()) as typeof published
        return Response.json({ ok: true })
      },
    })
    try {
      writeFileSync(join(copy, '.npmrc'), `//127.0.0.1:${registry.port}/:_authToken=none\n`)
      const address = `http://127.0.0.1:${registry.port}/`
      const run = Bun.spawn(['npm', 'publish', '--registry', address, '--cache', join(root, 'cache')], {
        cwd: copy,
        stdout: 'ignore',
        stderr: 'pipe',
        ...LIMIT,
      })
      const [code, err] = await Promise.all([run.exited, new Response(run.stderr).text()])
      expect({ code, err: code === 0 ? '' : err }).toEqual({ code: 0, err: '' })
    } finally {
      await registry.stop(true)
    }
    expect(published?.versions[manifest.version]?.readme).toBe(readFileSync(join(root, 'README.md'), 'utf8'))
    expect(textsLeft()).toEqual([])
  }, 2 * TIME_LIMIT)

  test('has types that compile with no DOM library, and that refuse new on the classes', () => {
    const build = Bun.spawnSync(['bun', 'run', 'build'], { cwd: copy, ...LIMIT })
    expect(build.exitCode).toBe(0)
    const project = join(root, 'project')
    mkdirSync(join(project, 'node_modules'), { recursive: true })
    symlinkSync(copy, join(project, 'node_modules/branchline-graph'))
    symlinkSync(join(loaderFolder, 'node_modules/@types'), join(project, 'node_modules/@types'))
    writeFileSync(join(project, 'package.json'), '{ "type": "module" }')
    writeFileSync(join(project, 'use.ts'), CONSUMER)

    const declarations = readdirSync(join(copy, 'dist')).filter((name) => name.endsWith('.d.ts'))
    const files = ['use.ts', ...declarations.map((name) => join(copy, 'dist', name))]
    for (const types of [[], ['node']]) {
      const compilerOptions = { lib: ['es2022'], types, target: 'es2022', module: 'nodenext', strict: true, noEmit: true }
      writeFileSync(join(project, 'tsconfig.json'), JSON.stringify({ compilerOptions, files }))
      const run = Bun.spawnSync([join(loaderFolder, 'node_modules/.bin/tsc'), '-p', project], LIMIT)
      expect({ types, out: run.stdout.toString(), code: run.exitCode }).toEqual({ types, out: '', code: 0 })
    }
  }, 4 * TIME_LIMIT)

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

// Bun compiles a DataView and Node refuses it, so both run the built package.
test.each(['node', process.execPath])('begin takes the wasm file as each kind of buffer source in %s', (runtime) => {
  const urlOf = (path: string): string => JSON.stringify(new URL(path, import.meta.url).href)
  const script = `
    import { readFileSync } from 'node:fs'
    import { Graph } from ${urlOf('../dist/index.js')}
    const file = readFileSync(new URL(${urlOf('../graph.wasm')}))
    // An empty custom section at the end makes the length a multiple of 4, which a Uint32Array needs.
    const padding = 8 - (file.length % 4)
    const bytes = Uint8Array.from([...file, 0, padding - 2, ...new Array(padding - 2).fill(0)])
    const { buffer, length } = bytes
    const START = 16
    const larger = new Uint8Array(length + 2 * START).fill(255)
    larger.set(bytes, START)
    const sources = {
      'ArrayBuffer': buffer,
      'Uint8Array': bytes,
      'part Uint8Array': new Uint8Array(larger.buffer, START, length),
      'DataView': new DataView(buffer),
      'part DataView': new DataView(larger.buffer, START, length),
      'Uint32Array': new Uint32Array(buffer),
      'part Uint32Array': new Uint32Array(larger.buffer, START, length / 4),
    }
    for (const [name, wasm] of Object.entries(sources)) {
      let result
      try {
        const loader = Graph.begin(0, { wasm })
        loader.push(new TextEncoder().encode(${JSON.stringify(LOG)}))
        result = loader.finish().commitCount
      } catch (error) {
        result = error.code
      }
      console.log(name, result)
    }
  `
  const file = join(mkdtempSync(join(tmpdir(), 'branchline-graph-')), 'load.mjs')
  writeFileSync(file, script)
  try {
    const run = Bun.spawnSync([runtime, file], LIMIT)
    expect(run.stderr.toString()).toBe('')
    expect(run.stdout.toString().trimEnd().split('\n')).toEqual([
      'ArrayBuffer 1',
      'Uint8Array 1',
      'part Uint8Array 1',
      'DataView 1',
      'part DataView 1',
      'Uint32Array 1',
      'part Uint32Array 1',
    ])
  } finally {
    rmSync(dirname(file), { recursive: true })
  }
}, 2 * TIME_LIMIT)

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
