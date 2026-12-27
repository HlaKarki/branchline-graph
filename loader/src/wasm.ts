import type { WasmModule } from './check.js'
import { EngineError } from './errors.js'

let compiled: WasmModule | undefined

/** Compiles the graph.wasm that ships with the package, once. Only Node, and what runs Node modules, can read it. */
export function packagedWasm(): WasmModule {
  compiled ??= compileFile(new URL('../graph.wasm', import.meta.url))
  return compiled
}

/** @internal */
export function compileFile(file: URL): WasmModule {
  const bytes = readBytes(file)
  try {
    return new WebAssembly.Module(bytes)
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause)
    throw new EngineError('EngineFailed', `Cannot start graph.wasm: ${reason}`, { cause })
  }
}

function readBytes(file: URL): Uint8Array<ArrayBuffer> {
  try {
    // An import of node:fs would stop this package from loading in a browser.
    const { readFileSync } = process.getBuiltinModule('node:fs')
    return new Uint8Array(readFileSync(file))
  } catch (cause) {
    const message = 'Cannot read graph.wasm here. Pass its bytes or its compiled module as the wasm option.'
    throw new EngineError('EngineFailed', message, { cause })
  }
}
