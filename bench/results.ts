import type { Answer } from './loads.ts'

/** How many rows an engine draws for the scroll time. */
export const ROWS = 2000

export const LABELS = { native: 'Native Blood', wasm: 'WebAssembly', baseline: 'TypeScript' } as const
export type EngineName = keyof typeof LABELS
export const ENGINES = Object.keys(LABELS) as EngineName[]

/** How the records reach an engine: the bytes in a piece, or 0 for the whole input at once. */
export const MODES = { streamed: 2 ** 20, whole: 0 } as const
export type ModeName = keyof typeof MODES
export const MODE_NAMES = Object.keys(MODES) as ModeName[]
export const MODE_LABELS: Record<ModeName, string> = { streamed: 'Streamed', whole: 'One piece' }

export type ByEngine<T> = Record<EngineName, T>
export type ByMode<T> = Record<ModeName, T>

export function forEachEngine<T>(run: (engine: EngineName) => T): ByEngine<T> {
  return { native: run('native'), wasm: run('wasm'), baseline: run('baseline') }
}

export function forEachMode<T>(run: (mode: ModeName) => T): ByMode<T> {
  return { streamed: run('streamed'), whole: run('whole') }
}

const FIELDS = { commits: 'commits', edges: 'edges', checksum: 'lane checksum' } as const
type Field = keyof typeof FIELDS

/** A message that names the engine with a different answer, or undefined when every load of every engine agrees. */
export function findDisagreement(answers: Record<EngineName, readonly Answer[]>): string | undefined {
  for (const [field, name] of Object.entries(FIELDS) as [Field, string][]) {
    const found = ENGINES.map((engine) => ({ engine, values: [...new Set(answers[engine].map((answer) => answer[field]))] }))
    const unsteady = found.find(({ values }) => values.length !== 1)
    if (unsteady) {
      return `${LABELS[unsteady.engine]} gave different answers for the same input: ${name} ${unsteady.values.join(', ')}.`
    }
    const values = found.map((each) => each.values[0])
    if (new Set(values).size === 1) continue
    const odd = found.filter((_, i) => values.filter((value) => value === values[i]).length === 1)
    const who = odd.length === 1 ? `${LABELS[odd[0]!.engine]} differs from the other engines` : 'All engines differ'
    return `${who} in ${name}: ${found.map(({ engine }, i) => `${LABELS[engine]} ${values[i]}`).join(', ')}.`
  }
  return undefined
}

export interface Summary {
  best: number
  worst: number
  first: number
}

export function summarize(times: readonly number[]): Summary {
  return { best: Math.min(...times), worst: Math.max(...times), first: times[0] ?? NaN }
}

/** True when the best time of the slower one is a time that the faster one also had. */
export function tooClose(a: Summary, b: Summary): boolean {
  const [fast, slow] = a.best <= b.best ? [a, b] : [b, a]
  return slow.best <= fast.worst
}
