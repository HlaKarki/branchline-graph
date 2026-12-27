import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { WasmArray } from '../src/array.js'
import { Engine } from '../src/engine.js'
import { TIME_LIMIT, errorOf, wasm } from './support.js'

setDefaultTimeout(TIME_LIMIT)

function bytesOn(engine: Engine, ...values: number[]): WasmArray<Uint8Array> {
  const array = new WasmArray(engine, Uint8Array, values.length)
  array.values.set(values)
  return array
}

describe('reserve', () => {
  test('keeps the used elements and at least doubles the length', () => {
    const array = bytesOn(Engine.create(wasm, 1000), 1, 2, 3, 4)
    array.reserve(5, 3)
    expect(array.length).toBe(8)
    expect([...array.values.subarray(0, 3)]).toEqual([1, 2, 3])
    array.reserve(100, 3)
    expect(array.length).toBe(100)
    expect([...array.values.subarray(0, 3)]).toEqual([1, 2, 3])
  })

  test('does nothing when the array is long enough', () => {
    const array = bytesOn(Engine.create(wasm, 1000), 1, 2, 3, 4)
    const { ptr } = array
    array.reserve(4)
    expect(array.ptr).toBe(ptr)
    expect(array.length).toBe(4)
  })

  test('takes the exact length when double does not fit in maxBytes', () => {
    const array = bytesOn(Engine.create(wasm, 100), ...Array<number>(40).fill(7))
    array.reserve(60, 40)
    expect(array.length).toBe(60)
    expect([...array.values.subarray(0, 40)]).toEqual(Array(40).fill(7))
  })

  test('gives back the old memory first when no element is used', () => {
    const array = bytesOn(Engine.create(wasm, 100), ...Array<number>(60).fill(7))
    array.reserve(100)
    expect(array.length).toBe(100)
  })

  test('throws TooLarge when the exact length does not fit', () => {
    const array = bytesOn(Engine.create(wasm, 100), 1)
    expect(errorOf(() => array.reserve(101)).code).toBe('TooLarge')
  })
})

test('free gives the memory back and leaves an empty array', () => {
  const engine = Engine.create(wasm, 8)
  const array = bytesOn(engine, 1, 2, 3, 4, 5, 6, 7, 8)
  array.free()
  array.free()
  expect(array.length).toBe(0)
  expect(array.values.length).toBe(0)
  expect(bytesOn(engine, 1, 2, 3, 4, 5, 6, 7, 8).length).toBe(8)
})
