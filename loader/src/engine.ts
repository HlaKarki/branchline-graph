import { EngineError } from './errors.js'

type WasmFunction = (...args: (number | bigint)[]) => number | bigint | undefined

interface WasmExports {
  readonly memory: WebAssembly.Memory
  readonly [name: string]: WebAssembly.ExportValue
}

const MAX_WASM_BYTES = 2 ** 32 - 1

export class Engine {
  #exports: WasmExports | undefined
  #usedBytes = 0
  readonly #maxBytes: number

  private constructor(exports: WasmExports, maxBytes: number) {
    this.#exports = exports
    // blood_alloc takes a 32-bit size, so a larger one would wrap and hand back a tiny block.
    this.#maxBytes = Math.min(maxBytes, MAX_WASM_BYTES)
  }

  static create(wasm: WebAssembly.Module | BufferSource, maxBytes: number): Engine {
    const module = wasm instanceof WebAssembly.Module ? wasm : new WebAssembly.Module(wasm)
    const instance = new WebAssembly.Instance(module, {})
    const engine = new Engine(instance.exports as WasmExports, maxBytes)
    engine.#invoke('__wasm_call_ctors', [])
    return engine
  }

  /** The WebAssembly memory. `alloc` can replace it, so read it again after each `alloc`. */
  get buffer(): ArrayBuffer {
    return this.#live().memory.buffer as ArrayBuffer
  }

  alloc(bytes: number): number {
    this.#live()
    if (this.#usedBytes + bytes > this.#maxBytes) {
      throw new EngineError('TooLarge', `The graph needs more than ${this.#maxBytes} bytes of memory.`)
    }
    const ptr = this.#invoke('blood_alloc', [bytes, 16]) >>> 0
    if (ptr === 0) {
      throw new EngineError('TooLarge', `WebAssembly memory has no room for ${bytes} more bytes.`)
    }
    this.#usedBytes += bytes
    return ptr
  }

  free(ptr: number, bytes: number): void {
    this.#invoke('blood_free', [ptr, bytes])
    this.#usedBytes -= bytes
  }

  call(name: string, ...args: (number | bigint)[]): number {
    return this.#invoke(name, args)
  }

  drop(): void {
    this.#exports = undefined
  }

  #live(): WasmExports {
    if (!this.#exports) {
      throw new EngineError('EngineFailed', 'This graph engine has stopped. Load the graph again to continue.')
    }
    return this.#exports
  }

  #invoke(name: string, args: (number | bigint)[]): number {
    const run = this.#live()[name] as WasmFunction
    try {
      return Number(run(...args) ?? 0)
    } catch (error) {
      if (!(error instanceof WebAssembly.RuntimeError)) throw error
      this.drop()
      throw new EngineError('EngineFailed', `The graph engine failed in ${name}.`, { cause: error })
    }
  }
}
