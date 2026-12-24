import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// What a panel shows for a read the metrics store or the query pool stopped as too heavy (HTTP 422): its own quiet line with the
// server's reason, the status, the queries that were sent, and Try again and the AI's fix beside it; a read that failed some other
// way keeps the red line. Run in react-dom with a few DOM parts (panels/fakeDom.ts).

await vi.hoisted(async () => (await import('./panels/fakeDom')).installFakeDom())
vi.mock('uplot', () => ({ default: { sync: () => ({ sub() {}, unsub() {}, pub() {}, plots: [] }) } }))
vi.mock('./panels/bodies', () => ({ PANEL_BODIES: {} }))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from './strings'
import type { Panel } from './model'
import { byTestId, propsOf, type FakeNode } from './panels/fakeDom'
import { ReadNote } from './PanelFrame'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

let root: Root | null = null
let container: FakeNode
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
})

const panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'sum(rate(x[5m]))' }], options: {} } as unknown as Panel
const failure = (status: number, detail: string) => ({ response: { status, data: { detail } } })
async function show(status: number, detail: string, extra: Record<string, unknown> = {}) {
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const read = { error: failure(status, detail), loading: false, retry: vi.fn() }
  await act(async () => {
    root!.render(createElement(I18nextProvider, { i18n }, createElement(ReadNote, { panel, read: read as never, sentQueries: [{ refId: 'A', expr: 'sum(rate(x[5m]))' }], ...extra } as never)))
  })
  return read
}

describe('a read stopped as too heavy (422)', () => {
  it('says so in a quiet line with the server\'s reason and the status', async () => {
    await show(422, 'query processing would load too many samples into memory')
    const line = byTestId(container, 'panel-too-heavy') as FakeNode
    expect(line.textContent).toBe('This query is too heavy to read: query processing would load too many samples into memory')
    expect(line.attributes['data-status']).toBe('422')
    expect(byTestId(container, 'panel-error')).toBeUndefined()
    expect(byTestId(container, 'panel-error-status')?.textContent).toContain('422')
    expect(byTestId(container, 'panel-error-query')?.textContent).toContain('sum(rate(x[5m]))')
  })

  it('has Try again, which reads again, and the AI\'s fix where the panel is given one', async () => {
    const onFix = vi.fn()
    const read = await show(422, 'too heavy', { onFix })
    await act(async () => { propsOf(byTestId(container, 'panel-retry') as FakeNode)['onClick']() })
    expect(read.retry).toHaveBeenCalledTimes(1)
    await act(async () => { propsOf(byTestId(container, 'panel-fix-ai') as FakeNode)['onClick']() })
    expect(onFix).toHaveBeenCalledTimes(1)
  })

  it('has no fix button where the panel is given none', async () => {
    await show(422, 'too heavy')
    expect(byTestId(container, 'panel-fix-ai')).toBeUndefined()
  })

  it('is not what another failure shows: a 500 keeps the red line', async () => {
    await show(500, 'store down')
    expect(byTestId(container, 'panel-too-heavy')).toBeUndefined()
    expect(byTestId(container, 'panel-error')?.textContent).toContain('store down')
  })
})
