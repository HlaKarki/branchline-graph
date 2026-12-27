import { expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import { Graph } from '../src/index.js'
import { compileFile } from '../src/wasm.js'
import { LIMIT, TIME_LIMIT, bytesOf, errorOf } from './support.js'

const LOG = `${'a'.repeat(40)} 1\n`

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
