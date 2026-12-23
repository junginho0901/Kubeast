import { act, createElement } from 'react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { mount, type Mounted } from '@/testing/renderTest'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import en from './locales/en.json'
import NotesBar from './NotesBar'
import { handAnnotationsApi, notesRange } from './handAnnotations'

// A dashboard that draws in a zone of its own (here UTC, for a viewer in Seoul) reads and shows the times of a note in
// that zone, the one its time axis is in.

const i18n = i18next.createInstance()
const before = process.env.TZ
beforeAll(async () => {
  process.env.TZ = 'Asia/Seoul'
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
afterAll(() => { process.env.TZ = before })
let m: Mounted | null = null
afterEach(async () => { await m?.unmount(); m = null; vi.restoreAllMocks() })

const FROM = Date.parse('2026-12-01T00:00:00Z')
const TO = Date.parse('2026-12-01T12:00:00Z')

async function open(timezone: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  const { from, to } = notesRange(FROM, TO)
  qc.setQueryData(['dashboards', 'notes', 'd1', from, to], { annotations: [{ id: 'n1', text: 'rolled web', time: '2026-12-01T01:00:00Z', author_user_id: 'u' }], more: false })
  m = await mount(createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n },
    createElement(NotesBar, { dashboardId: 'd1', fromMs: FROM, toMs: TO, mayWrite: true, defaultOpen: true, live: false, timezone }))))
  await m.settle()
  return m
}

describe('the notes of a UTC dashboard seen from Seoul', () => {
  it('lists a note at its UTC time and names the zone beside the fields', async () => {
    const view = await open('utc')
    expect(view.text()).toContain('2026-12-01 01:00:00')
    expect(view.find('dashboard-note-zone')?.textContent).toBe('UTC (UTC)')
  })

  it('reads a typed time and end as UTC', async () => {
    const create = vi.spyOn(handAnnotationsApi, 'create').mockResolvedValue({} as never)
    const view = await open('utc')
    for (const [id, value] of [['dashboard-note-text', 'deploy'], ['dashboard-note-time', '2026-12-01 10:00'], ['dashboard-note-end', '2026-12-01 11:00']]) {
      await view.change(view.find(id), value)
      await view.settle()
    }
    const submit = view.props(view.find('dashboard-note-form')).onSubmit as (e: { preventDefault: () => void }) => void
    await act(async () => { submit({ preventDefault() {} }) })
    await view.settle()
    expect(create.mock.calls[0]?.[1]).toEqual({ text: 'deploy', time: '2026-12-01T10:00:00.000Z', time_end: '2026-12-01T11:00:00.000Z' })
  })

  it('starts the time field at the moment as UTC shows it', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-01T10:30:00Z'))
    const view = await open('utc')
    expect(view.props(view.find('dashboard-note-time')).value).toBe('2026-12-01 10:30')
  })

  it("keeps the viewer's own clock on a dashboard that sets no zone", async () => {
    const view = await open('')
    expect(view.text()).toContain('2026-12-01 10:00:00')
  })

  it('adds nothing while the end is typed in part', async () => {
    const view = await open('utc')
    await view.change(view.find('dashboard-note-text'), 'deploy')
    for (const end of ['2026-12-02', '2026-12-02 9:00', '2027']) {
      await view.change(view.find('dashboard-note-end'), end)
      await view.settle()
      expect(view.props(view.find('dashboard-note-add')).disabled, end).toBe(true)
      expect(view.find('dashboard-note-end-invalid'), end).not.toBeNull()
      expect(view.text(), end).toContain('Write the end as YYYY-MM-DD HH:mm')
    }
  })

  it('says why a time the zone skips is refused', async () => {
    const view = await open('Europe/Berlin')
    await view.change(view.find('dashboard-note-text'), 'deploy')
    await view.change(view.find('dashboard-note-time'), '2026-03-29 02:30')
    await view.settle()
    expect(view.props(view.find('dashboard-note-add')).disabled).toBe(true)
    expect(view.find('dashboard-note-time-skipped')?.textContent).toContain('Europe/Berlin')
  })

  it('sends the moment itself for an untouched field in a doubled hour, and the earlier one for a typed time', async () => {
    // 02:30 in Berlin on 2026-10-25 comes at 00:30Z and again at 01:30Z
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-25T01:30:20Z'))
    const create = vi.spyOn(handAnnotationsApi, 'create').mockResolvedValue({} as never)
    const view = await open('Europe/Berlin')
    expect(view.props(view.find('dashboard-note-time')).value).toBe('2026-10-25 02:30')
    const send = async () => {
      await view.change(view.find('dashboard-note-text'), 'deploy')
      await view.settle()
      const submit = view.props(view.find('dashboard-note-form')).onSubmit as (e: { preventDefault: () => void }) => void
      await act(async () => { submit({ preventDefault() {} }) })
      await view.settle()
    }
    await send()
    expect(create.mock.calls[0]?.[1]).toMatchObject({ time: '2026-10-25T01:30:00.000Z' })
    await view.change(view.find('dashboard-note-time'), '2026-10-25 02:30')
    await send()
    expect(create.mock.calls[1]?.[1]).toMatchObject({ time: '2026-10-25T00:30:00.000Z' })
  })
})
