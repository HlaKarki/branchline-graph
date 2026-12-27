import { expect, test } from 'bun:test'
import { existsSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import manifest from '../package.json' with { type: 'json' }
import { Graph } from '../src/index.js'
import { compileFile } from '../src/wasm.js'
import { LIMIT, TIME_LIMIT, bytesOf, errorOf } from './support.js'

const LOG = `${'a'.repeat(40)} 1\n`
const loaderFolder = fileURLToPath(new URL('..', import.meta.url))

test('npm packs the build, the wasm file and the texts of the repository, and nothing else', () => {
  const run = Bun.spawnSync(['npm', 'pack', '--dry-run', '--json', '--offline'], { cwd: loaderFolder, ...LIMIT })
  expect({ code: run.exitCode, err: run.exitCode === 0 ? '' : run.stderr.toString() }).toEqual({ code: 0, err: '' })
  const out = run.stdout.toString()
  // The build script prints its own lines before the list.
  const [packed] = JSON.parse(out.slice(out.search(/^\[$/m))) as [{ files: { path: string }[] }]
  const files = packed.files.map(({ path }) => path).sort()

  const built = readdirSync(`${loaderFolder}/src`).flatMap((name) => {
    const path = `dist/${name.replace(/\.ts$/, '')}`
    return [`${path}.js`, `${path}.d.ts`]
  })
  const texts = ['LICENSE', 'NOTICE', 'README.md']
  expect(files).toEqual([...built, ...texts, 'graph.wasm', 'package.json'].sort())

  const { types, default: entry } = manifest.exports['.']
  for (const path of [types, entry, manifest.exports['./graph.wasm'], manifest.bin['branchline-graph']]) {
    expect(files).toContain(path.replace(/^\.\//, ''))
  }
  expect(texts.filter((name) => existsSync(`${loaderFolder}/${name}`))).toEqual([])
}, 2 * TIME_LIMIT)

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
