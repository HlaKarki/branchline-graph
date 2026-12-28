import { EngineError } from './errors.js'

/** What `WebAssembly.Module` makes. It has no members, so its own type would let every value through. */
export interface WasmModule {
  readonly compiled?: never
}

/** This package declares its own type because the one of TypeScript needs the DOM library. */
export type WasmSource = WasmModule | ArrayBuffer | ArrayBufferView

/** The name of a built-in type. It is right for values of another realm too, where `instanceof` is not. */
export function typeName(value: unknown): string {
  return Object.prototype.toString.call(value).slice('[object '.length, -1)
}

export function isTypedArray(value: unknown, type: 'Uint8Array' | 'Int32Array'): boolean {
  return ArrayBuffer.isView(value) && typeName(value) === type
}

export function isWasmSource(value: unknown): boolean {
  return ArrayBuffer.isView(value) || ['ArrayBuffer', 'WebAssembly.Module'].includes(typeName(value))
}

export function isCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0
}

export function assertOptions(value: unknown): void {
  // An array or a view of bytes has none of the option names, so it would pass as no options at all.
  if (typeof value === 'object' && value !== null && !Array.isArray(value) && !ArrayBuffer.isView(value)) return
  throw outOfRange('The options must be an object', value)
}

export function assertNumber(value: number, name: string): void {
  if (typeof value !== 'number') throw outOfRange(`${name} must be a number`, value)
}

/** `rule` is the start of the message, and says what the call takes. */
export function outOfRange(rule: string, value: unknown): EngineError {
  return new EngineError('OutOfRange', `${rule}, not ${textOf(value)}.`)
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return 'a string'
  if (typeof value === 'bigint') return `${value}n`
  if (value === null || !['object', 'function'].includes(typeof value)) return String(value)
  return `a value of type ${typeName(value)}`
}
