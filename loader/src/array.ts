import type { ArrayPart, Engine } from './engine.js'
import { EngineError } from './errors.js'

type Elements = Uint8Array | Int32Array | Uint32Array | BigInt64Array | BigUint64Array

interface ElementType<T extends Elements> {
  readonly BYTES_PER_ELEMENT: number
  new (buffer: ArrayBuffer, offset: number, length: number): T
}

/** An array in WebAssembly memory. New elements hold junk until something writes them. */
export class WasmArray<T extends Elements = Elements> implements ArrayPart {
  readonly #engine: Engine
  readonly #type: ElementType<T>
  #ptr = 0
  #length = 0

  constructor(engine: Engine, type: ElementType<T>, length = 0) {
    this.#engine = engine
    this.#type = type
    this.reserve(length)
  }

  get ptr(): number {
    return this.#ptr
  }

  get length(): number {
    return this.#length
  }

  /** The elements in place. Memory growth detaches them, so read this again after each `reserve` or call. */
  get values(): T {
    return new this.#type(this.#engine.buffer, this.#ptr, this.#length)
  }

  first(length: number): ArrayPart {
    return { ptr: this.#ptr, length }
  }

  /** Makes room for `length` elements and keeps the first `used`. It doubles, so many small steps copy little. */
  reserve(length: number, used = 0): void {
    if (length <= this.#length) return
    const doubled = Math.max(length, this.#length * 2)
    if (used === 0) this.free()
    const [ptr, granted] = this.#allocate(doubled, length)
    if (used > 0) {
      new Uint8Array(this.#engine.buffer).copyWithin(ptr, this.#ptr, this.#ptr + this.#bytes(used))
      this.free()
    }
    this.#ptr = ptr
    this.#length = granted
  }

  free(): void {
    if (this.#length === 0) return
    this.#engine.free(this.#ptr, this.#bytes(this.#length))
    this.#ptr = 0
    this.#length = 0
  }

  #allocate(wanted: number, enough: number): [ptr: number, length: number] {
    try {
      return [this.#engine.alloc(this.#bytes(wanted)), wanted]
    } catch (error) {
      if (wanted === enough || !(error instanceof EngineError) || error.code !== 'TooLarge') throw error
      return [this.#engine.alloc(this.#bytes(enough)), enough]
    }
  }

  #bytes(length: number): number {
    return length * this.#type.BYTES_PER_ELEMENT
  }
}

/** Arrays that are freed together. */
export class ArrayGroup {
  readonly #engine: Engine
  readonly #arrays: WasmArray[] = []

  constructor(engine: Engine) {
    this.#engine = engine
  }

  make<T extends Elements>(type: ElementType<T>, length = 0): WasmArray<T> {
    const array = new WasmArray(this.#engine, type, length)
    this.#arrays.push(array)
    return array
  }

  free(): void {
    // A stopped engine takes no calls, and its memory goes with it.
    if (!this.#engine.isLive) return
    for (const array of this.#arrays) array.free()
  }
}
