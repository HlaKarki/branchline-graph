import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { WasmArray } from '../src/array.js'
import { ABI_VERSION, Engine } from '../src/engine.js'
import { EngineError } from '../src/errors.js'
import { TIME_LIMIT, errorOf } from './support.js'

setDefaultTimeout(TIME_LIMIT)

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

/** A module whose function `name` returns `value`, and whose constructor traps. */
function moduleReturning(name: string, value: number): Uint8Array<ArrayBuffer> {
  const exported = (text: string, index: number) => [text.length, ...new TextEncoder().encode(text), 0, index]
  const exports = [2, ...exported(name, 0), ...exported('__wasm_call_ctors', 1)]
  // prettier-ignore
  return Uint8Array.of(
    0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    1, 8, 2, 0x60, 0, 1, 0x7f, 0x60, 0, 0,
    3, 3, 2, 0, 1,
    7, exports.length, ...exports,
    10, 10, 2, 4, 0, 0x41, value, 0x0b, 3, 0, 0x00, 0x0b,
  )
}

describe('create', () => {
  test('accepts the module and the bytes of the wasm file, which have the version of the loader', () => {
    const bytes = readFileSync(new URL('../graph.wasm', import.meta.url))
    for (const source of [wasm, bytes]) expect(Engine.create(source, GIB).call('bg_abi')).toBe(ABI_VERSION)
  })

  test('refuses a file of another version before it calls anything else in it', () => {
    const error = errorOf(() => Engine.create(moduleReturning('bg_abi', ABI_VERSION + 1), GIB))
    expect(error.code).toBe('EngineFailed')
    expect(error.message).toBe(
      `This graph.wasm has version ${ABI_VERSION + 1}, and the loader needs version ${ABI_VERSION}. Use the file from the same package.`,
    )
  })

  test('refuses a file with no version', () => {
    const error = errorOf(() => Engine.create(moduleReturning('other', ABI_VERSION), GIB))
    expect(error.code).toBe('EngineFailed')
    expect(error.message).toBe(
      `This graph.wasm has no version, and the loader needs version ${ABI_VERSION}. Use the file from the same package.`,
    )
  })
})

describe('an error code that means a mistake in the loader', () => {
  test('from callOrFail throws EngineFailed and drops the engine', () => {
    const engine = Engine.create(wasm, GIB)
    const st = new WasmArray(engine, BigUint64Array, 8)
    st.values.fill(0n)
    const [keys, out] = [new WasmArray(engine, Uint8Array, 32), new WasmArray(engine, Uint8Array, 64)]
    expect(engine.call('bg_write_hash', 5n, st, keys, out)).toBe(-4)
    const error = errorOf(() => engine.callOrFail('bg_write_hash', 5n, st, keys, out))
    expect(error).toMatchObject({ code: 'EngineFailed', message: 'The graph engine returned -4 from bg_write_hash.' })
    expect(engine.isLive).toBe(false)
  })

  test('from callSized throws EngineFailed and drops the engine when no larger size is asked for', () => {
    const engine = Engine.create(wasm, GIB)
    const need = new WasmArray(engine, BigUint64Array, 2)
    const [output, scratch] = [new WasmArray(engine, Int32Array, 8), new WasmArray(engine, Int32Array, 8)]
    const empty = new WasmArray(engine, Uint32Array)
    const args = [1n, empty, empty, empty, empty, 0n, 1n, 30, 1, 30, scratch, output, need]
    expect(engine.call('bg_gen_rows', ...args)).toBe(-3)
    const error = errorOf(() => engine.callSized('bg_gen_rows', { output, scratch, need }, ...args))
    expect(error).toMatchObject({ code: 'EngineFailed', message: 'The graph engine returned -3 from bg_gen_rows.' })
    expect(engine.isLive).toBe(false)
  })
})

describe('call', () => {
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
    expect(healthy.call('bg_abi')).toBe(ABI_VERSION)
  })
})

describe('alloc', () => {
  test('throws TooLarge when WebAssembly memory cannot hold the size', () => {
    const engine = Engine.create(wasm, 4 * GIB)
    expect(codeOf(() => engine.alloc(3 * GIB))).toBe('TooLarge')
    expect(engine.call('bg_abi')).toBe(ABI_VERSION)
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
