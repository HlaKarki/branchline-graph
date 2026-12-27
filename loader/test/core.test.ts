import { expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import * as copies from '../src/core.js'

/** The type and the value of each constant in the Blood sources, as they are written there. */
function bloodConstants(): Map<string, { type: string; value: string }> {
  const constants = new Map<string, { type: string; value: string }>()
  for (const folder of ['core', 'draw']) {
    const path = new URL(`../../${folder}/`, import.meta.url)
    for (const name of readdirSync(path).filter((name) => name.endsWith('.blood') && !name.endsWith('_tests.blood'))) {
      const text = readFileSync(new URL(name, path), 'utf8')
      for (const [, constant, type, value] of text.matchAll(/^(?:pub |priv )?const (\w+): (.+?) = (.+)$/gm)) {
        constants.set(constant!, { type: type!, value: value! })
      }
    }
  }
  return constants
}

const constants = bloodConstants()

/** Every number in the value. The length of an array comes from its type. */
function numbersOf(name: string): number[] {
  const { value } = constants.get(name) ?? { value: '' }
  const array = /^(\w+)\.len\(\)$/.exec(value)?.[1]
  const text = array === undefined ? value : constants.get(array)!.type.replace(/^\[\w+; (\d+)\]$/, '$1')
  return (text.match(/-?\b\d+\b/g) ?? []).map(Number)
}

test.each(Object.entries(copies))('%s in core.ts is the number that the Blood sources have', (name, value) => {
  expect(numbersOf(name)).toEqual([value].flat())
})
