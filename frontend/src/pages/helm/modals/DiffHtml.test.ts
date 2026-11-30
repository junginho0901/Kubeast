import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { html as diffToHtml, parse, type Diff2HtmlConfig } from 'diff2html'
import { ColorSchemeType, OutputFormatType } from 'diff2html/lib/types'
import { describe, expect, it, vi } from 'vitest'

import DiffHtml from './DiffHtml'
import DiffView from './DiffView'
import { revisionFiles } from './diffFiles'

// A Helm diff is drawn from the HTML string diff2html writes. The release's file names and lines are written by whoever
// writes the release, so what reaches the page is only what diff2html writes for these views, whatever the string holds.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_key: string, fallback: string) => fallback }) }))

const OPTIONS: Diff2HtmlConfig = { drawFileList: false, matching: 'lines', outputFormat: OutputFormatType.SIDE_BY_SIDE, colorScheme: ColorSchemeType.DARK }
const written = (diff: string) => diffToHtml(revisionFiles(parse(diff)), OPTIONS)
const draw = (html: string) => renderToStaticMarkup(createElement(DiffHtml, { html }))

// each element in order, with its classes
const shape = (html: string) =>
  [...html.matchAll(/<([a-zA-Z]+)\b([^>]*)>/g)].map(([, tag, attrs]) => [tag.toLowerCase(), ...(/class="([^"]*)"/.exec(attrs)?.[1].trim().split(/\s+/) ?? [])].join('.'))
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ' }
// the text, each element's apart (between: what separates them, '' for the letters of one line across its highlights)
const words = (html: string, between = ' ') =>
  html.replace(/<[^>]+>/g, between)
    .replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : ENTITIES[name] ?? all))
    .replace(/\s+/g, ' ')
    .trim()
const withoutViewedBox = (html: string) => html.replace(/<label\b[\s\S]*?<\/label>/g, '')

const DIFFS: [string, string][] = [
  ['a release revision against another', [
    '--- kubeast/kubeast@3.manifest',
    '+++ kubeast/kubeast@4.manifest',
    '@@ -1,4 +1,4 @@',
    ' apiVersion: apps/v1',
    '-kind: Deployment # <b>old</b> & "quoted" \'one\'',
    '+kind: StatefulSet # <b>new</b> & "quoted" \'one\'',
    ' metadata:',
    '   name: web',
  ].join('\n') + '\n'],
  ['a file added and one deleted', [
    'diff --git a/templates/new.yaml b/templates/new.yaml',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/templates/new.yaml',
    '@@ -0,0 +1,2 @@',
    '+kind: ConfigMap',
    '+data: {}',
    'diff --git a/templates/old.yaml b/templates/old.yaml',
    'deleted file mode 100644',
    '--- a/templates/old.yaml',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-kind: Secret',
  ].join('\n') + '\n'],
  ['a file renamed with no lines changed', 'diff --git a/a.yaml b/b.yaml\nsimilarity index 100%\nrename from a.yaml\nrename to b.yaml\n'],
  ['lines with no newline at the end', '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file\n'],
]

describe('a Helm diff drawn from diff2html\'s HTML', () => {
  it.each(DIFFS)('%s keeps every element, class and word diff2html writes (its hidden Viewed box aside)', (_name, diff) => {
    const html = written(diff)
    const drawn = draw(html)
    expect(shape(drawn)).toEqual(shape(withoutViewedBox(html)))
    expect(words(drawn)).toBe(words(withoutViewedBox(html)))
    expect(drawn).toMatch(/<svg aria-hidden="true" class="d2h-icon" height="16" viewBox="0 0 12 16" width="12">\s*<path d="M\d/)
  })

  it('keeps nothing else that a string holds', () => {
    const planted = [
      '<div class="d2h-wrapper fixed inset-0" id="approve" style="position:fixed" onmouseover="globalThis.ran=1">',
      '<script>globalThis.ran = 1</script><style>body{display:none}</style>',
      '<img src="x" onerror="globalThis.ran=1"><iframe src="https://example.test/"></iframe><object data="https://example.test/o"></object>',
      '<span class="d2h-code-line-ctn" onclick="globalThis.ran=1" tabindex="1">kept</span>',
      '<a href="javascript:globalThis.ran=1">link words</a><a href="https://example.test/">other words</a>',
      '<form action="https://example.test/"><input name="q" autofocus onfocus="globalThis.ran=1"><button formaction="https://example.test/">go</button></form>',
      '<svg onload="globalThis.ran=1"><script>globalThis.ran=1</script><foreignObject><div>inside</div></foreignObject>',
      '<a xlink:href="javascript:globalThis.ran=1"><path d="M0 0" onclick="globalThis.ran=1"/></a><use href="#approve"/><animate attributeName="href" to="javascript:x"/></svg>',
      '<math><mi xlink:href="javascript:globalThis.ran=1">m</mi></math><template><img src="x" onerror="globalThis.ran=1"></template>',
      '<meta http-equiv="refresh" content="0;url=https://example.test/"><base href="https://example.test/"><link rel="stylesheet" href="https://example.test/a.css">',
      '</div>',
    ].join('')
    const drawn = draw(planted)
    expect([...new Set(shape(drawn).map((s) => s.split('.')[0]))].sort()).toEqual(['div', 'path', 'span', 'svg'])
    expect(drawn).not.toMatch(/<[^>]*\s(?:on[a-z]+|style|id|href|xlink:href|src|action|formaction|tabindex|autofocus|data|content)=/i)
    expect(drawn).not.toContain('javascript:')
    expect(drawn).toContain('<div class="d2h-wrapper">')
    expect(drawn).toContain('<span class="d2h-code-line-ctn">kept</span>')
    expect(drawn).toContain('link words')
    expect(drawn).not.toContain('globalThis.ran')
    expect(drawn).not.toContain('display:none')
  })

  it('markup in a file name or a line stays its words, in the window that draws it', () => {
    const diff = [
      '--- a/<img src=x onerror=alert(1)>.yaml',
      '+++ b/<img src=x onerror=alert(1)>.yaml',
      '@@ -1 +1 @@',
      '-<script>alert(1)</script>',
      '+<svg onload=alert(1)><a href="javascript:alert(1)">x</a></svg>',
    ].join('\n') + '\n'
    const drawn = renderToStaticMarkup(createElement(DiffView, { diff }))
    expect(drawn).toMatch(/^<div class="helm-diff2html [^"]*"><div class="d2h-wrapper d2h-dark-color-scheme">/)
    expect([...new Set(shape(drawn).map((s) => s.split('.')[0]))].sort()).toEqual(['del', 'div', 'ins', 'path', 'span', 'svg', 'table', 'tbody', 'td', 'tr'])
    expect(words(drawn)).toContain('<img src=x onerror=alert(1)>.yaml')
    expect(words(drawn, '')).toContain('<script>alert(1)</script>')
    expect(words(drawn, '')).toContain('<svg onload=alert(1)><a href="javascript:alert(1)">x</a></svg>')
    expect(drawn).not.toMatch(/<[^>]*\s(?:on[a-z]+|href)=/)
  })
})

// A chart upgrade that changes one label of every document: hunks of nine lines, each change in its own.
const upgradeDiff = (lines: number) => {
  const hunks = Array.from({ length: Math.ceil(lines / 9) }, (_, i) => [
    `@@ -${i * 40 + 1},7 +${i * 40 + 1},7 @@`,
    ' apiVersion: v1',
    ' kind: ConfigMap',
    ' metadata:',
    `-    helm.sh/chart: "web-3.${i}"`,
    `+    helm.sh/chart: "web-4.${i}"`,
    `     app.kubernetes.io/instance: web-${i}`,
    '     app.kubernetes.io/managed-by: Helm',
    ' data: {}',
  ].join('\n'))
  return `--- shop/web@3.manifest\n+++ shop/web@4.manifest\n${hunks.join('\n')}\n`
}

describe('a big Helm diff', () => {
  it('is drawn whole', () => {
    const html = written(upgradeDiff(360))
    const drawn = draw(html)
    expect(shape(drawn)).toEqual(shape(withoutViewedBox(html)))
    for (let i = 0; i < 40; i += 1) expect(words(drawn, '')).toContain(`helm.sh/chart: "web-4.${i}"`)
  })

  it('what drawing one costs, measured when DIFF_BENCH names its lines (DIFF_BENCH=5000,20000)', () => {
    if (!process.env.DIFF_BENCH) return
    for (const lines of process.env.DIFF_BENCH.split(',').map(Number)) {
      const diff = upgradeDiff(lines)
      const t0 = performance.now()
      const html = written(diff)
      const t1 = performance.now()
      const drawn = draw(html)
      const t2 = performance.now()
      console.info(`bench a Helm diff lines=${diff.split('\n').length} html=${(html.length / 1024).toFixed(0)}KiB elements=${shape(drawn).length} diff2html=${(t1 - t0).toFixed(0)}ms read-and-drawn=${(t2 - t1).toFixed(0)}ms`)
    }
  }, 600_000)
})

describe('the frontend', () => {
  it('sets no element\'s HTML from a string', () => {
    const src = join(process.cwd(), 'src')
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []))
    const setters = files(src).filter((f) => /dangerouslySetInnerHTML|\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML|document\.write\b/.test(readFileSync(f, 'utf8')))
    expect(setters.map((f) => relative(src, f))).toEqual([])
  })
})
