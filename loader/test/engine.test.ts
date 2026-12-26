import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { Engine } from '../src/engine.js'
import { EngineError } from '../src/errors.js'

const MIB = 1024 ** 2
const GIB = 1024 ** 3
const wasm = new WebAssembly.Module(readFileSync(new URL('../graph.wasm', import.meta.url)))

function codeOf(run: () => unknown): string {
  try {
    run()
  } catch (error) {
    if (error instanceof EngineError) return error.code
    throw error
  }
  return 'no error'
}

function trap(engine: Engine): number {
  const pastEnd = engine.buffer.byteLength / 4
  return engine.call('bg_fill', engine.alloc(64), pastEnd, 7)
}

describe('call', () => {
  test('bg_abi returns 1', () => {
    expect(Engine.create(wasm, GIB).call('bg_abi')).toBe(1)
  })

  test('create accepts the bytes of the wasm file', () => {
    const bytes = readFileSync(new URL('../graph.wasm', import.meta.url))
    expect(Engine.create(bytes, GIB).call('bg_abi')).toBe(1)
  })

  test('bg_fill fills an allocated array and nothing past it', () => {
    const engine = Engine.create(wasm, GIB)
    const ptr = engine.alloc(17 * 4)
    const array = new Uint32Array(engine.buffer, ptr, 17).fill(1)
    expect(engine.call('bg_fill', ptr, 16, 0xffffffff)).toBe(0)
    expect([...array]).toEqual([...Array(16).fill(0xffffffff), 1])
  })

  test('a trap throws EngineFailed with its cause, and so does every later use', () => {
    const engine = Engine.create(wasm, GIB)
    const ptr = engine.alloc(64)
    let failure: unknown
    try {
      trap(engine)
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(EngineError)
    expect((failure as EngineError).code).toBe('EngineFailed')
    expect((failure as EngineError).cause).toBeInstanceOf(WebAssembly.RuntimeError)
    expect(codeOf(() => engine.call('bg_abi'))).toBe('EngineFailed')
    expect(codeOf(() => engine.alloc(16))).toBe('EngineFailed')
    expect(codeOf(() => engine.free(ptr, 64))).toBe('EngineFailed')
    expect(codeOf(() => engine.buffer)).toBe('EngineFailed')
  })

  test('a trap in one engine leaves another engine working', () => {
    const broken = Engine.create(wasm, GIB)
    const healthy = Engine.create(wasm, GIB)
    expect(codeOf(() => trap(broken))).toBe('EngineFailed')
    expect(healthy.call('bg_abi')).toBe(1)
  })
})

describe('alloc', () => {
  test('throws TooLarge when WebAssembly memory cannot hold the size', () => {
    const engine = Engine.create(wasm, 4 * GIB)
    expect(codeOf(() => engine.alloc(3 * GIB))).toBe('TooLarge')
    expect(engine.call('bg_abi')).toBe(1)
  })

  test('throws TooLarge past maxBytes without growing memory', () => {
    const engine = Engine.create(wasm, 32 * MIB)
    const before = engine.buffer.byteLength
    expect(codeOf(() => engine.alloc(64 * MIB))).toBe('TooLarge')
    expect(engine.buffer.byteLength).toBe(before)

    const roomy = Engine.create(wasm, 64 * MIB)
    roomy.alloc(64 * MIB)
    expect(roomy.buffer.byteLength).toBeGreaterThan(before)
  })

  test('throws TooLarge for a size that does not fit in 32 bits', () => {
    const engine = Engine.create(wasm, 8 * GIB)
    expect(codeOf(() => engine.alloc(4 * GIB + 16))).toBe('TooLarge')
  })

  test('counts live bytes against maxBytes, and free gives them back', () => {
    const engine = Engine.create(wasm, 96)
    const first = engine.alloc(64)
    engine.alloc(32)
    expect(codeOf(() => engine.alloc(1))).toBe('TooLarge')
    engine.free(first, 64)
    expect(engine.alloc(64)).toBeGreaterThan(0)
    expect(codeOf(() => engine.alloc(1))).toBe('TooLarge')
  })
})

test('drop ends the engine and can be repeated', () => {
  const engine = Engine.create(wasm, GIB)
  engine.drop()
  engine.drop()
  expect(codeOf(() => engine.call('bg_abi'))).toBe('EngineFailed')
})
