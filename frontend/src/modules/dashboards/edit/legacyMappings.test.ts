import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
// the AI button needs the query client and the cluster list: it is drawn in ../ai/AskNoteButton.test.ts
vi.mock('../ai/AskNote', () => ({ default: () => null, AskNoteScope: ({ children }: { children: unknown }) => children }))

import en from '@/i18n/locales/en.json'
import type { Panel } from '../model'
import { addDashboardsStrings } from '../strings'
import { applyPanelForm, mappingRows, mappingsOf, panelForm, panelFormProblems } from './draft'
import OptionsPane from './panel/OptionsPane'

// Dashboards written before the editor (imported from Grafana, or by hand) hold mappings the table did not make: a
// value keyed by a word, a range whose ends are text or missing. They open without a problem, and a title changed on
// them applies; the mappings come back as they were.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const legacy: Panel = {
  kind: 'stat', title: 'Up', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }],
  fieldDefaults: {
    mappings: [
      { type: 'value', options: { up: { text: 'Up', index: 0 }, '1': { text: 'One', index: 1 } } },
      { type: 'range', options: { from: '10', to: '20', result: { text: 'Mid' } } },
      { type: 'range', options: { from: null, to: null, result: { text: 'Any' } } },
      { type: 'special', options: { match: 'null', result: { text: 'n/a' } } },
    ],
  },
}

describe('an old panel with mappings the table did not make', () => {
  it('opens with no problem, the text keys and the quoted range ends read as written', () => {
    const f = panelForm(legacy)
    expect(f.mappings.map((r) => [r.kind, r.from, r.to])).toEqual([['value', '1', ''], ['value', 'up', ''], ['range', '10', '20'], ['range', '', ''], ['null', '', '']])
    expect(panelFormProblems(f, f)).toEqual([])
  })

  it('takes a new title and gives back the same mappings', () => {
    const f = { ...panelForm(legacy), title: 'Up now' }
    expect(panelFormProblems(f, panelForm(legacy))).toEqual([])
    const out = applyPanelForm(legacy, f)
    expect(out.title).toBe('Up now')
    expect(out.fieldDefaults?.mappings).toEqual(legacy.fieldDefaults?.mappings)
  })

  it('writes an edited, a new and a removed mapping into the panel that Apply hands on', () => {
    const f = panelForm(legacy)
    const edited = applyPanelForm(legacy, { ...f, mappings: f.mappings.map((r) => (r.from === 'up' ? { ...r, text: 'Healthy' } : r)) })
    expect((edited.fieldDefaults?.mappings?.[0] as { options: Record<string, { text: string }> }).options.up.text).toBe('Healthy')
    const added = applyPanelForm(legacy, { ...f, mappings: [...f.mappings, { kind: 'value', from: '2', to: '', text: 'Two', color: '' }] })
    expect(mappingRows(added.fieldDefaults?.mappings).map((r) => r.from)).toContain('2')
    const none = applyPanelForm(legacy, { ...f, mappings: [] })
    expect(none.fieldDefaults?.mappings).toBeUndefined()
  })

  it('still judges a row that is changed or new: a blank key, a key twice, a range backwards', () => {
    const saved = panelForm(legacy)
    const f = { ...saved, mappings: [...saved.mappings, { kind: 'value' as const, from: '', to: '', text: 'x', color: '' }, { kind: 'value' as const, from: 'up', to: '', text: 'y', color: '' }, { kind: 'range' as const, from: '5', to: '2', text: '', color: '' }] }
    expect(panelFormProblems(f, saved).map((p) => `${p.field}:${p.code}`)).toEqual(['mappings.5.from:required', 'mappings.6.from:taken', 'mappings.7.to:order'])
  })

  it('keeps the order the first match is taken in when a row is edited', () => {
    const original = [
      { type: 'range', options: { from: 0, to: 10, result: { text: 'low' } } },
      { type: 'regex', options: { pattern: 'x', result: { text: 'X' } } },
      { type: 'value', options: { '5': { text: 'five', index: 0 } } },
    ]
    const rows = mappingRows(original).map((r) => (r.kind === 'range' ? { ...r, text: 'lower' } : r))
    const out = mappingsOf(original, rows) as { type: string }[]
    expect(out.map((m) => m.type)).toEqual(['range', 'regex', 'value'])
  })

  it('opens the group that holds a problem, and only that one', () => {
    const f = panelForm(legacy)
    const draw = (fields: string[]) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(OptionsPane, {
      form: f, update: () => {}, problem: () => 'Fix this', problemFields: fields, autoTitle: '', autoUnit: null, autoRange: null,
      place: { section: '', x: '', y: '', w: '', h: '' } as never, setPlace: () => {}, placeNumbers: false, sections: [],
    })))
    const opened = (html: string, id: string) => (html.match(/<details[^>]*>/g) ?? []).some((tag) => tag.includes(`data-testid="panel-group-${id}"`) && tag.includes(' open=""'))
    expect(opened(draw([]), 'mappings')).toBe(false)
    expect(opened(draw(['mappings.0.from']), 'mappings')).toBe(true)
    expect(opened(draw(['mappings.0.from']), 'thresholds')).toBe(false)
  })
})
