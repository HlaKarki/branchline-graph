import { $ } from 'bun'
import { expect, test } from 'bun:test'
import { readFileSync, statSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PORTED_COMMIT, PORTED_FILES } from './ported.js'

const root = fileURLToPath(new URL('../..', import.meta.url))
const read = (path: string): string => readFileSync(join(root, path), 'utf8')
const isFile = (path: string): boolean => statSync(join(root, path), { throwIfNoEntry: false })?.isFile() ?? false

test('the files with a "Ported from" line are the files in the list', () => {
  const listed = Bun.spawnSync(['git', '-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'])
  expect(listed.exitCode).toBe(0)
  const paths = listed.stdout.toString().split('\0').filter((path) => path !== '' && isFile(path))
  const ported = paths.filter((path) => /^\W*ported from/im.test(read(path)))
  expect(ported.sort()).toEqual(Object.keys(PORTED_FILES).sort())
}, 60_000)

test.each(Object.entries(PORTED_FILES))('%s starts with its notices and its original paths', (path, { notices, sources }) => {
  const language = extname(path) === '.blood' ? 'Blood' : 'TypeScript'
  const origin = `Ported from JetBrains intellij-community, ${sources} at ${PORTED_COMMIT}. Translated to ${language} and changed.`
  const header = [...notices, origin].map((line) => `// ${line}`)
  expect(read(path).split('\n').slice(0, header.length)).toEqual(header)
})

test('NOTICE names the commit, the folders and the authors of the files in the list', () => {
  const notice = read('NOTICE')
  for (const text of [notice, read('fixtures/data/NOTICE')]) {
    expect(text.match(/^Commit: .+$/gm)).toEqual([`Commit: ${PORTED_COMMIT}`])
  }

  const sources = Object.values(PORTED_FILES).flatMap(({ sources }) => sources.split(/, | and /).flatMap((path) => $.braces(path)))
  const folders = [...notice.matchAll(/^  (\w+\/\S+)$/gm)].map(([, folder]) => folder!)
  expect(sources.filter((path) => !folders.some((folder) => path.startsWith(`${folder}/`)))).toEqual([])
  expect(folders.filter((folder) => !sources.some((path) => path.startsWith(`${folder}/`)))).toEqual([])

  const credited = [...notice.matchAll(/^  (\w+\.\w+.*): .+$/gm)].flatMap(([, names]) => names!.split(' and '))
  expect(credited).not.toEqual([])
  expect(credited.filter((name) => !sources.some((path) => basename(path) === name))).toEqual([])
})
