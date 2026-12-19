import fs from 'node:fs'
import path from 'node:path'

import { test, expect } from '@playwright/test'

// The name column of a drawer row (InfoRow, 140px) with the help mark beside it, measured in a browser with the
// console's built CSS and font: no cluster. A class check cannot tell a long field name that overflows from one that
// wraps. Needs the frontend built (E2E_FRONTEND_DIST, default frontend/dist); skips, saying so, when it is not.
// The markup repeats InfoRow's and FieldDocHint's classes; the last test reads FieldDocHint.tsx for the one that matters.

const DIST = process.env.E2E_FRONTEND_DIST || path.join(__dirname, '..', '..', 'frontend', 'dist')
const FONT = path.join(__dirname, '..', '..', 'frontend', 'public', 'fonts', 'InterVariable.woff2')
const cssFile = (): string | null => {
  const dir = path.join(DIST, 'assets')
  if (!fs.existsSync(dir)) return null
  const files = fs.readdirSync(dir).filter((f) => /^index-.*\.css$/.test(f))
  return files.length > 0 ? path.join(dir, files[0]) : null
}

const hint = '<span class="relative ml-1 -mr-1 inline-flex align-middle"><button type="button" class="inline-flex h-4 w-4 items-center justify-center rounded-full text-slate-400"><svg class="h-3 w-3" viewBox="0 0 24 24"></svg></button></span>'
const row = (label: string, id: string) => `<div data-detail-row="" id="${id}" class="grid grid-cols-1 md:grid-cols-[140px_minmax(0,1fr)] gap-1 text-sm text-slate-200"><span class="text-xs text-slate-400 shrink-0 break-words">${label}${hint}</span><span class="min-w-0 text-ink font-medium break-all">Cluster</span></div>`

test.describe('a drawer row with a help mark', () => {
  test.use({ viewport: { width: 1440, height: 900 }, storageState: { cookies: [], origins: [] } })

  const LABELS: [string, string][] = [
    ['External traffic policy', 'one line'],
    ['Internal traffic policy', 'one line'],
    ['serviceMonitorNamespaceSelector', 'wraps'],
    ['persistentVolumeClaimRetentionPolicy', 'wraps'],
    ['enforcedNamespaceLabel', 'wraps'],
  ]

  test('keeps a short name on one line and never lets a long one run over the value', async ({ page }) => {
    const css = cssFile()
    test.skip(css === null, `the frontend is not built (${DIST}/assets/index-*.css): npm run build in frontend/`)
    await page.route('http://guard.test/**', (route) => {
      const url = new URL(route.request().url())
      if (url.pathname === '/app.css') return route.fulfill({ contentType: 'text/css', body: fs.readFileSync(css!) })
      if (url.pathname.endsWith('.woff2')) return route.fulfill({ contentType: 'font/woff2', body: fs.readFileSync(FONT) })
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><link rel="stylesheet" href="/app.css"><style>@font-face{font-family:Inter;src:url(/InterVariable.woff2);font-weight:100 900}</style></head><body class="bg-slate-900"><div style="width:700px">${LABELS.map(([l], i) => row(l, `r${i}`)).join('')}</div></body></html>` })
    })
    await page.goto('http://guard.test/')
    await page.evaluate(() => document.fonts.ready)
    for (const [i, [label, want]] of LABELS.entries()) {
      const m = await page.evaluate((id) => {
        const r = document.getElementById(id)!
        const [name, value] = [r.children[0] as HTMLElement, r.children[1] as HTMLElement]
        const range = document.createRange()
        range.selectNodeContents(name)
        const rects = [...range.getClientRects(), ...[...name.querySelectorAll('button')].map((b) => b.getBoundingClientRect())]
        return { height: name.getBoundingClientRect().height, over: Math.max(...rects.map((x) => x.right)) - value.getBoundingClientRect().left }
      }, `r${i}`)
      expect(m.over, `${label}: how far its text or mark runs past where the value starts`).toBeLessThanOrEqual(0)
      if (want === 'one line') expect(m.height, `${label}: one line is 16px tall`).toBeLessThanOrEqual(20)
    }
  })

  test('the mark gives back the 4px it would take of the column gap, on its own box', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'FieldDocHint.tsx'), 'utf8')
    expect(src).toContain('<span className="relative ml-1 -mr-1 inline-flex align-middle"')
  })
})
