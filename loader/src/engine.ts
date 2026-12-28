import type { WasmArray } from './array.js'
import { typeName, type WasmSource } from './check.js'
import { TOO_SMALL } from './core.js'
import { EngineError } from './errors.js'

type WasmFunction = (...args: (number | bigint)[]) => number | bigint | undefined

interface WasmExports {
  readonly memory: WebAssembly.Memory
  readonly [name: string]: WebAssembly.ExportValue
}

/** An array in WebAssembly memory, or the first part of one. */
export interface ArrayPart {
  readonly ptr: number
  readonly length: number
}

/** A `u64` parameter takes a bigint, and an array stands for its pointer and its length. */
export type CallArgument = number | bigint | ArrayPart

/** The arrays of an export that writes to `need` how long the other two must be. */
export interface SizedArrays {
  readonly output: WasmArray
  readonly scratch: WasmArray
  readonly need: WasmArray<BigUint64Array>
}

/** Raise this and `bg_abi` together when the loader could misread, or lack a function in, an older graph.wasm. */
export const ABI_VERSION = 3

const MAX_WASM_BYTES = 2 ** 32 - 1

function compile(wasm: WasmSource): WebAssembly.Module {
  if (typeName(wasm) === 'WebAssembly.Module') return wasm
  try {
    // Node refuses a DataView here, so every view goes in as a Uint8Array of the same bytes.
    const bytes = ArrayBuffer.isView(wasm) ? new Uint8Array(wasm.buffer, wasm.byteOffset, wasm.byteLength) : wasm
    return new WebAssembly.Module(bytes as BufferSource)
  } catch (cause) {
    const message = 'Cannot start graph.wasm. The wasm option takes the bytes of the file or its compiled module.'
    throw new EngineError('EngineFailed', message, { cause })
  }
}

function instantiate(module: WebAssembly.Module): WebAssembly.Instance {
  try {
    return new WebAssembly.Instance(module, {})
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause)
    throw new EngineError('EngineFailed', `Cannot start graph.wasm: ${reason}`, { cause })
  }
}

export class Engine {
  #exports: WasmExports | undefined
  #usedBytes = 0
  readonly #maxBytes: number

  private constructor(exports: WasmExports, maxBytes: number) {
    this.#exports = exports
    // blood_alloc takes a 32-bit size, so a larger one would wrap and hand back a tiny block.
    this.#maxBytes = Math.min(maxBytes, MAX_WASM_BYTES)
  }

  static create(wasm: WasmSource, maxBytes: number): Engine {
    const engine = new Engine(instantiate(compile(wasm)).exports as WasmExports, maxBytes)
    engine.#checkVersion()
    engine.#invoke('__wasm_call_ctors', [])
    return engine
  }

  /** The WebAssembly memory. `alloc` can replace it, so read it again after each `alloc`. */
  get buffer(): ArrayBuffer {
    return this.#live().memory.buffer as ArrayBuffer
  }

  get isLive(): boolean {
    return this.#exports !== undefined
  }

  assertLive(): void {
    this.#live()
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

  /** Returns the result as it is, error codes included. */
  call(name: string, ...args: CallArgument[]): number {
    const flat = args.flatMap((arg) => (typeof arg === 'object' ? [arg.ptr, arg.length] : [arg]))
    return this.#invoke(name, flat)
  }

  /** For an export whose error codes can only mean a mistake in the loader. */
  callOrFail(name: string, ...args: CallArgument[]): number {
    return this.orFail(name, this.call(name, ...args))
  }

  /** Grows `output` and `scratch` when the export asks for more room. List all three arrays in `args` too. */
  callSized(name: string, { output, scratch, need }: SizedArrays, ...args: CallArgument[]): number {
    for (;;) {
      const result = this.call(name, ...args)
      if (result !== TOO_SMALL) return this.orFail(name, result)
      const [outputLength = 0, scratchLength = 0] = Array.from(need.values, Number)
      if (outputLength <= output.length && scratchLength <= scratch.length) return this.orFail(name, result)
      output.reserve(outputLength)
      scratch.reserve(scratchLength)
    }
  }

  drop(): void {
    this.#exports = undefined
  }

  #checkVersion(): void {
    const version = typeof this.#live()['bg_abi'] === 'function' ? this.#invoke('bg_abi', []) : undefined
    if (version === ABI_VERSION) return
    const found = version === undefined ? 'no version' : `version ${version}`
    const message = `This graph.wasm has ${found}, and the loader needs version ${ABI_VERSION}.`
    throw new EngineError('EngineFailed', `${message} Use the file from the same package.`)
  }

  #live(): WasmExports {
    if (!this.#exports) {
      throw new EngineError('EngineFailed', 'This graph engine has stopped. Load the graph again to continue.')
    }
    return this.#exports
  }

  orFail(name: string, result: number): number {
    if (result >= 0) return result
    this.drop()
    throw new EngineError('EngineFailed', `The graph engine returned ${result} from ${name}.`)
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

/** TypeScript refuses `new` on the classes here, and JavaScript gets this message. */
export function assertMade(engine: Engine, advice: string): void {
  if (!(engine instanceof Engine)) throw new EngineError('OutOfRange', advice)
}
