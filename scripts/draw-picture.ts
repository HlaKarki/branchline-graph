// Draws the picture of the README: GIT_DIR=<clone of git/git>/.git node scripts/draw-picture.ts
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { colorOf, Graph, unpackRows } from '../loader/dist/index.js'

const TAG = 'v2.31.7'
const ROWS = 14

const WIDTH = 860
const ROW_HEIGHT = 30
const LANE_WIDTH = 20
const PADDING = 16
const FONT = `-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif`
const MONO = `ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace`

const THEMES = {
  light: { page: '#ffffff', border: '#d1d9e0', text: '#1f2328', quiet: '#59636e' },
  dark: { page: '#0d1117', border: '#3d444d', text: '#f0f6fc', quiet: '#9198a1' },
}
type Theme = (typeof THEMES)['light']

const git = (...args: string[]): Buffer => execFileSync('git', args, { maxBuffer: 2 ** 30 })
const refs = git('for-each-ref', '--format=%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end) %(refname)')
const tags = new Map(
  refs.toString().trimEnd().split('\n').flatMap((line) => {
    const [hash, name] = line.split(' ') as [string, string]
    return name.startsWith('refs/tags/') ? [[hash, name.slice('refs/tags/'.length)]] : []
  }),
)

const loader = Graph.begin()
loader.push(git('log', '--date-order', '--no-show-signature', '--format=%H %ct %P', TAG))
const graph = loader.finish(refs)
const rows = unpackRows(graph.view().rows(0, ROWS)).map((row) => {
  const hash = graph.hashOf(row.commit)!
  return { ...row, hash, tag: tags.get(hash), subject: git('log', '-1', '--no-show-signature', '--format=%s', hash).toString().trimEnd() }
})

const lanes = 1 + Math.max(...rows.flatMap(({ dot, lines }) => [dot.column, ...lines.map((line) => line.column)]))
const x = (column: number): number => PADDING + LANE_WIDTH * (column + 0.5)
const y = (row: number): number => PADDING + ROW_HEIGHT * (row + 0.5)
const height = 2 * PADDING + ROW_HEIGHT * ROWS
const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')

function draw(theme: Theme): string {
  const paint = (color: number): string => {
    const rgb = colorOf(color)
    return rgb ? `rgb(${rgb.join(' ')})` : theme.text
  }
  const lines = rows.flatMap((row, index) =>
    row.lines.filter((line) => line.direction === 'down').map((line) => {
      const [fromX, fromY, toX, toY] = [x(line.column), y(index), x(line.otherColumn), y(index + 1)]
      const middle = (fromY + toY) / 2
      return `<path d="M${fromX} ${fromY}C${fromX} ${middle} ${toX} ${middle} ${toX} ${toY}" stroke="${paint(line.color)}"/>`
    }),
  )
  const dots = rows.map((row, index) => `<circle cx="${x(row.dot.column)}" cy="${y(index)}" r="5" fill="${paint(row.dot.color)}"/>`)
  const start = PADDING + LANE_WIDTH * lanes + 12
  const texts = rows.map((row, index) => {
    const base = y(index) + 5
    const tagWidth = row.tag ? 16 + 7.3 * row.tag.length : 0
    const tag = row.tag
      ? `<rect x="${start}" y="${y(index) - 10}" width="${tagWidth}" height="20" rx="4" fill="${paint(row.dot.color)}" fill-opacity="0.16" stroke="${paint(row.dot.color)}" stroke-opacity="0.7"/>` +
        `<text x="${start + tagWidth / 2}" y="${base - 0.5}" text-anchor="middle" font-family="${MONO}" font-size="12" fill="${theme.text}">${escape(row.tag)}</text>`
      : ''
    return `${tag}<text x="${start + (tagWidth && tagWidth + 10)}" y="${base}" font-size="14" fill="${theme.text}">${escape(row.subject)}</text>` +
      `<text x="${WIDTH - PADDING}" y="${base}" text-anchor="end" font-family="${MONO}" font-size="12" fill="${theme.quiet}">${row.hash.slice(0, 7)}</text>`
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${height}" width="${WIDTH}" height="${height}" font-family="${FONT}">
<clipPath id="card"><rect x="1" y="1" width="${WIDTH - 2}" height="${height - 2}" rx="8"/></clipPath>
<rect x="0.5" y="0.5" width="${WIDTH - 1}" height="${height - 1}" rx="8" fill="${theme.page}" stroke="${theme.border}"/>
<g clip-path="url(#card)" fill="none" stroke-width="2" stroke-linecap="round">
${lines.join('\n')}
</g>
${dots.join('\n')}
${texts.join('\n')}
</svg>
`
}

for (const [name, theme] of Object.entries(THEMES)) {
  writeFileSync(new URL(`../docs/graph-${name}.svg`, import.meta.url), draw(theme))
}
graph.free()
