import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import DashboardLinks, { LINKS_INLINE_MAX } from './DashboardLinks'
import NotesBar from './NotesBar'
import { addDashboardsStrings } from './strings'

// The dashboard's top is a title row and one control row: variables at the left; notes, alerts and links at the right.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const link = (n: number) => ({ url: `https://example.com/${n}`, title: `link ${n}` })
const draw = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(I18nextProvider, { i18n }, node)))

describe('the dashboard links', () => {
  it('sit side by side up to three and are one menu from four', () => {
    const three = draw(createElement(DashboardLinks, { links: Array.from({ length: LINKS_INLINE_MAX }, (_, i) => link(i)) }))
    expect(three).toContain('<nav')
    expect(three).not.toContain('dashboard-links-menu')
    const four = draw(createElement(DashboardLinks, { links: Array.from({ length: LINKS_INLINE_MAX + 1 }, (_, i) => link(i)) }))
    expect(four).toContain('dashboard-links-menu')
    expect(four).toContain('link 3')
    expect(draw(createElement(DashboardLinks, { links: [] }))).toBe('')
  })
})

describe('the notes button', () => {
  const ID = '00000000-0000-4000-8000-000000000007'
  const FROM = Date.parse('2026-12-01T00:00:00Z')
  const TO = Date.parse('2026-12-01T12:00:00Z')
  const note = (id: string) => ({ id, text: 'x', time: '2026-12-01T01:00:00Z', author_user_id: 'u' })
  const drawNotes = (annotations: unknown[]) => {
    const qc = new QueryClient()
    qc.setQueryData(['dashboards', 'notes', ID, FROM, TO], { annotations, more: false })
    return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n }, createElement(NotesBar, { dashboardId: ID, fromMs: FROM, toMs: TO, mayWrite: true }))))
  }
  it('is the word and no number for no notes, with the sentence only for a screen reader', () => {
    const out = drawNotes([])
    expect(out).toMatch(/>Notes<span class="sr-only" data-testid="dashboard-notes-count">No notes in this time range.</)
    expect(out).not.toContain('dashboard-notes-panel')
  })
  it('carries the number of notes', () => {
    expect(drawNotes([note('a'), note('b'), note('c')])).toContain('>Notes 3<span class="sr-only"')
  })
})

describe('the page', () => {
  const src = readFileSync(join(__dirname, 'DashboardViewPage.tsx'), 'utf8')
  it('puts the range in the title row and keeps the control row in one place', () => {
    expect(src).toContain('<span data-testid="dashboard-range">')
    expect(src).toContain('data-testid="dashboard-controls"')
    expect(src).toContain('text-fg-neutral-muted empty:sr-only" data-testid="dashboard-clip-note"')
    expect(src.match(/<NotesBar /g)).toHaveLength(1)
  })
})
