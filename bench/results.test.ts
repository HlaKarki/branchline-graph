import { expect, test } from 'bun:test'
import { findDisagreement, summarize, tooClose } from './results.ts'

const answer = { commits: 3, edges: 4, checksum: 5 }

test('engines that agree give no message', () => {
  expect(findDisagreement({ native: [answer, answer], wasm: [answer], baseline: [answer] })).toBeUndefined()
})

test('names the engine that differs from the other two, and the numbers', () => {
  const message = findDisagreement({ native: [answer], wasm: [answer], baseline: [{ ...answer, checksum: 6 }] })
  expect(message).toBe('TypeScript differs from the other engines in lane checksum: Native Blood 5, WebAssembly 5, TypeScript 6.')
})

test('names an engine that gives two answers for the same input', () => {
  const message = findDisagreement({ native: [answer], wasm: [answer, { ...answer, edges: 9 }], baseline: [answer] })
  expect(message).toBe('WebAssembly gave different answers for the same input: edges 4, 9.')
})

test('says so when all three differ', () => {
  const message = findDisagreement({
    native: [answer],
    wasm: [{ ...answer, commits: 1 }],
    baseline: [{ ...answer, commits: 2 }],
  })
  expect(message).toBe('All engines differ in commits: Native Blood 3, WebAssembly 1, TypeScript 2.')
})

test('a summary holds the best, the worst and the first time', () => {
  expect(summarize([4, 2, 9])).toEqual({ best: 2, worst: 9, first: 4 })
})

test('two times are too close when the best of the slower one is inside the range of the faster one', () => {
  const fast = { best: 2, worst: 5, first: 5 }
  expect(tooClose(fast, { best: 5, worst: 9, first: 9 })).toBeTrue()
  expect(tooClose({ best: 5, worst: 9, first: 9 }, fast)).toBeTrue()
  expect(tooClose(fast, { best: 6, worst: 9, first: 9 })).toBeFalse()
})
