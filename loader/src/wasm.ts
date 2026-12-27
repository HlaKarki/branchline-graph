import { EngineError } from './errors.js'

let compiled: WebAssembly.Module | undefined

/** Compiles the graph.wasm that ships with the package, once. Only Node, and what runs Node modules, can read it. */
export function packagedWasm(): WebAssembly.Module {
  compiled ??= new WebAssembly.Module(readPackagedWasm())
  return compiled
}

function readPackagedWasm(): Uint8Array<ArrayBuffer> {
  try {
    // An import of node:fs would stop this package from loading in a browser.
    const { readFileSync } = process.getBuiltinModule('node:fs')
    return new Uint8Array(readFileSync(new URL('../graph.wasm', import.meta.url)))
  } catch (cause) {
    const message = 'Cannot read graph.wasm here. Pass its bytes or its compiled module as the wasm option.'
    throw new EngineError('EngineFailed', message, { cause })
  }
}
