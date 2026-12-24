import { act, createElement } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { mount, type Mounted } from '@/testing/renderTest'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import en from './locales/en.json'
import NotesBar from './NotesBar'
import VariablesBar from './VariablesBar'
import { notesRange } from './handAnnotations'
import type { ResolvedVariable } from './variableState'

// The dates a person types (components/DateTextInput): a value is taken only once it names a time, and a half-typed one is
// neither taken nor read as an emptied field.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
let m: Mounted
afterEach(async () => { await m.unmount() })

const type = async (id: string, value: string) => { await m.change(m.find(id), value); await m.settle() }

describe('a date variable', () => {
  const variable = { name: 'day', label: 'Day', kind: 'date', hide: 0, multi: false, includeAll: false, options: [], value: ['2026-12-03'], text: ['2026-12-03'], day: '2026-12-03' } as unknown as ResolvedVariable

  it('takes a whole day only, as YYYY-MM-DD', async () => {
    const onChange = vi.fn()
    m = await mount(createElement(I18nextProvider, { i18n }, createElement(VariablesBar, { variables: [variable], onChange })))
    for (const half of ['', '2026-12-0', '2026-02-31']) await type('dashboard-variable-day', half)
    expect(onChange).not.toHaveBeenCalled()
    await type('dashboard-variable-day', '2026-12-04')
    expect(onChange.mock.calls).toEqual([['day', ['2026-12-04']]])
  })

  it('shows its day again when the field is left with no day in it', async () => {
    m = await mount(createElement(I18nextProvider, { i18n }, createElement(VariablesBar, { variables: [variable], onChange: vi.fn() })))
    const value = () => m.props(m.find('dashboard-variable-day')).value
    for (const half of ['', '2026-12-0']) {
      await type('dashboard-variable-day', half)
      expect(value()).toBe(half)
      const [label] = m.findAll((n) => n.nodeName === 'LABEL')
      await act(async () => { (m.props(label).onBlur as () => void)() })
      expect(value(), half).toBe('2026-12-03')
    }
  })
})

describe('the end of a note', () => {
  const FROM = Date.parse('2026-12-01T00:00:00Z')
  const TO = Date.parse('2026-12-01T12:00:00Z')

  async function open() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    const { from, to } = notesRange(FROM, TO)
    qc.setQueryData(['dashboards', 'notes', 'd1', from, to], { annotations: [], more: false })
    m = await mount(createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n },
      createElement(NotesBar, { dashboardId: 'd1', fromMs: FROM, toMs: TO, mayWrite: true, defaultOpen: true, live: false }))))
    await m.settle()
    await type('dashboard-note-time', '2026-12-01 10:00')
  }
  const addOff = () => m.props(m.find('dashboard-note-add')).disabled

  it('keeps Add off while the end is half typed or before the start, and says why', async () => {
    await open()
    await type('dashboard-note-text', 'deploy')
    expect(addOff()).toBe(false)
    for (const end of ['2026-12', '2026-12-01 09:00']) {
      await type('dashboard-note-end', end)
      expect(addOff(), end).toBe(true)
      expect(m.find('dashboard-note-end-invalid'), end).not.toBeNull()
    }
    await type('dashboard-note-end', '2026-12-01 11:00')
    expect(addOff()).toBe(false)
    expect(m.find('dashboard-note-end-invalid')).toBeNull()
  })

  it('says the end is before the start before the note has a text', async () => {
    await open()
    await type('dashboard-note-end', '2026-12-01 09:00')
    expect(m.find('dashboard-note-end-invalid')).not.toBeNull()
  })
})
