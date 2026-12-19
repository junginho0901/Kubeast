import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import { InfoRow } from './DetailCommon'

// The drawer row's name column (140px) with the help mark, measured in Chrome with the console's built CSS and font.
// The markup is what InfoRow and FieldDocHint draw (the mark's description is given from the start, as a read one is).
// Needs frontend/dist (E2E_FRONTEND_DIST) and e2e/node_modules (playwright-core); skips, saying so, without them.

vi.mock('react', async (orig) => {
  const actual = await orig<typeof import('react')>()
  return { ...actual, useState: (((init: unknown) => (init === null ? [{ text: 'what the field is' }, () => {}] : actual.useState(init as never))) as unknown) as typeof actual.useState }
})

const ROOT = path.join(__dirname, '..', '..', '..', '..')
const DIST = process.env.E2E_FRONTEND_DIST || path.join(ROOT, 'frontend', 'dist')
const FONT = path.join(ROOT, 'frontend', 'public', 'fonts', 'InterVariable.woff2')
const assets = path.join(DIST, 'assets')
const css = fs.existsSync(assets) ? fs.readdirSync(assets).find((f) => /^index-.*\.css$/.test(f)) : undefined
const core = path.join(ROOT, 'e2e', 'node_modules', 'playwright-core')
const can = Boolean(css) && fs.existsSync(core)

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', ns: ['translation', 'detail'], defaultNS: 'translation', resources: { en: { translation: en, detail: {} } }, interpolation: { escapeValue: false } })
})
const row = (label: string) =>
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(InfoRow, { label, asIs: true, value: 'Cluster', field: { apiVersion: 'v1', kind: 'Service', path: 'spec.x' } })))

const LABELS: [string, boolean][] = [
  ['External traffic policy', true], ['Internal traffic policy', true],
  ['serviceMonitorNamespaceSelector', false], ['persistentVolumeClaimRetentionPolicy', false], ['enforcedNamespaceLabel', false],
]

describe.skipIf(!can)('a drawer row with a help mark, in Chrome', () => {
  it('keeps a short name on one line and never lets a long one run over the value', async () => {
    expect(row('External traffic policy')).toContain('data-testid="field-doc-hint"')
    // playwright-core is e2e's, not this package's: loaded by path and typed by what is used
    const { chromium } = createRequire(import.meta.url)(core) as { chromium: { launch: () => Promise<any> } }
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
      await page.route('http://guard.test/**', (route: any) => {
        const p = new URL(route.request().url()).pathname
        if (p === '/app.css') return route.fulfill({ contentType: 'text/css', body: fs.readFileSync(path.join(assets, css!)) })
        if (p.endsWith('.woff2')) return route.fulfill({ contentType: 'font/woff2', body: fs.readFileSync(FONT) })
        return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><link rel="stylesheet" href="/app.css"><style>@font-face{font-family:Inter;src:url(/InterVariable.woff2);font-weight:100 900}</style></head><body class="bg-slate-900"><div style="width:700px">${LABELS.map(([l]) => row(l)).join('')}</div></body></html>` })
      })
      await page.goto('http://guard.test/')
      await page.evaluate(() => document.fonts.ready)
      const m = await page.evaluate(() => [...document.querySelectorAll('[data-detail-row]')].map((r) => {
        const [name, value] = [r.children[0] as HTMLElement, r.children[1] as HTMLElement]
        const range = document.createRange()
        range.selectNodeContents(name)
        const rects = [...range.getClientRects(), ...[...name.querySelectorAll('button')].map((b) => b.getBoundingClientRect())]
        return { height: name.getBoundingClientRect().height, over: Math.max(...rects.map((x) => x.right)) - value.getBoundingClientRect().left }
      }))
      LABELS.forEach(([label, oneLine], i) => {
        expect(m[i].over, `${label}: how far its text or mark runs past where the value starts`).toBeLessThanOrEqual(0)
        if (oneLine) expect(m[i].height, `${label}: one line is 16px tall`).toBeLessThanOrEqual(20)
      })
    } finally {
      await browser.close()
    }
  }, 60_000)
})
