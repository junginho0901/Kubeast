import { createElement } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { mount, type Mounted } from '@/testing/renderTest'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import en from './locales/en.json'
import NotesBar from './NotesBar'
import { handAnnotationsApi, notesRange } from './handAnnotations'

// A note being edited keeps what was typed while the range moves on, and holds the page no longer once it is listed no more.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
let m: Mounted | null = null
afterEach(async () => { await m?.unmount(); m = null; vi.restoreAllMocks() })

const FROM = Date.parse('2026-12-01T00:00:00Z')
const TO = Date.parse('2026-12-01T12:00:00Z')
const note = { id: 'n1', text: 'rolled web', time: '2026-12-01T01:00:00Z', tags: [], author_user_id: 'u', created_at: '2026-12-01T01:00:00Z' }

async function editing(onTyping: (typed: boolean) => void) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  const { from, to } = notesRange(FROM, TO)
  qc.setQueryData(['dashboards', 'notes', 'd1', from, to], { annotations: [note], more: false })
  const bar = (shift: number) => createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n },
    createElement(NotesBar, { dashboardId: 'd1', fromMs: FROM + shift, toMs: TO + shift, mayWrite: true, mayEdit: true, defaultOpen: true, live: false, onTyping })))
  m = await mount(bar(0))
  await m.settle()
  await m.click(m.find('dashboard-note-edit'))
  await m.change(m.find('dashboard-note-edit-text'), 'rolled web twice')
  return { view: m, bar }
}

describe('a note being edited', () => {
  it('keeps the typed text while the next minute is read', async () => {
    vi.spyOn(handAnnotationsApi, 'list').mockReturnValue(new Promise(() => {}))
    const typing = vi.fn()
    const { view, bar } = await editing(typing)
    await view.render(bar(60_000))
    await view.settle()
    expect(view.props(view.find('dashboard-note-edit-text')).value).toBe('rolled web twice')
    expect(typing).toHaveBeenLastCalledWith(true)
  })

  it('holds nothing once the note is listed no more', async () => {
    vi.spyOn(handAnnotationsApi, 'list').mockResolvedValue({ annotations: [], more: false })
    const typing = vi.fn()
    const { view, bar } = await editing(typing)
    expect(typing).toHaveBeenLastCalledWith(true)
    await view.render(bar(60_000))
    await view.settle()
    expect(view.find('dashboard-note-edit-text')).toBeNull()
    expect(typing).toHaveBeenLastCalledWith(false)
  })
})
