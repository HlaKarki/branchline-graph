export type ErrorCode = 'BadRecord' | 'BadRef' | 'TooLarge' | 'OutOfRange' | 'EngineFailed'

export class EngineError extends Error {
  readonly code: ErrorCode
  readonly line?: number

  constructor(code: ErrorCode, message: string, options: { line?: number; cause?: unknown } = {}) {
    super(message, options)
    this.name = 'EngineError'
    this.code = code
    if (options.line !== undefined) this.line = options.line
  }
}
