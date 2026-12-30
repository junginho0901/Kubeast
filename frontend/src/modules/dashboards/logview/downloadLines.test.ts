import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The download of the lines shown: the file holds what the list shows, and the panel says how many folded repeats it left out.

await vi.hoisted(async () => (await import('../panels/fakeDom')).installFakeDom())

const saveBlob = vi.hoisted(() => vi.fn())
vi.mock('@/services/api/client', () => ({ client: { get: vi.fn() } }))
vi.mock('../ai/AskNote', () => ({ default: () => null, AskNoteScope: ({ children }: { children: unknown }) => children }))
vi.mock('@/utils/signalLinks', async (orig) => ({ ...(await orig<typeof import('@/utils/signalLinks')>()), readLineLinks: async () => ({ mode: 'off' }) }))
vi.mock('@/hooks/useDownload', () => ({ saveBlob }))
vi.mock('@/components/ui/Menu', async () => {
  const { createElement } = await import('react')
  return {
    Menu: ({ children }: { children: never }) => createElement('div', null, children),
    MenuItem: ({ onSelect, testId, children }: { onSelect: () => void; testId: string; children: never }) => createElement('button', { 'data-testid': testId, onClick: onSelect }, children),
  }
})

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import { byTestId, propsOf, type FakeNode } from '../panels/fakeDom'
import type { Panel } from '../model'
import LogsPanel from '../panels/LogsPanel'
import DownloadLines from './DownloadLines'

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
  saveBlob.mockReset()
})

async function show(shown: number, folded: number) {
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const lines = () => [{ ts: '2026-12-01T00:00:00Z', line: 'a', namespace: 'n', pod: 'p', container: 'c' }]
  await act(async () => { root!.render(createElement(I18nextProvider, { i18n }, createElement(DownloadLines, { title: 'x', lines, shown, folded }))) })
}
const press = (id: string) => act(async () => { propsOf(byTestId(container, id) as FakeNode).onClick({}) })

describe('the download of the lines', () => {
  it('says how many folded repeats are not in the file', async () => {
    await show(1, 99)
    await press('logs-download')
    await press('logs-download-txt')
    expect(saveBlob).toHaveBeenCalledTimes(1)
    expect((byTestId(container, 'logs-download-folded') as FakeNode).textContent).toBe('99 folded repeats are not in the file.')
  })

  it('says nothing where nothing was folded, and has nothing to save where no line is shown', async () => {
    await show(1, 0)
    await press('logs-download')
    await press('logs-download-json')
    expect(byTestId(container, 'logs-download-folded') ?? undefined).toBeUndefined()
    await act(async () => root!.unmount())
    root = null
    await show(0, 0)
    expect((byTestId(container, 'logs-download') as FakeNode).attributes).toHaveProperty('disabled')
  })
})

describe('what the logs panel hands to the download', () => {
  const line = (sec: number, text: string) => ({ ts: `2026-12-01T00:00:0${sec}Z`, line: text, namespace: 'n', pod: 'p', container: 'c' })

  it('counts the folded repeats, and no line once the filter keeps none', async () => {
    container = (document as unknown as { container: () => FakeNode }).container()
    root = createRoot(container as unknown as Element)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const draw = (logs: ReturnType<typeof line>[]) => act(async () => {
      const el = createElement(LogsPanel, { panel: { kind: 'logs', options: { dedupStrategy: 'exact' } } as Panel, title: 'x', result: { frames: [], moreSeries: 0, logs, logsTruncated: false } as never, fromMs: Date.parse('2026-12-01T00:00:00Z'), toMs: Date.parse('2026-12-01T00:10:00Z') })
      root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, el))))
    })
    await draw([line(1, 'level=error same'), line(2, 'level=error same'), line(3, 'level=error same')])
    await press('logs-download')
    await press('logs-download-txt')
    expect((byTestId(container, 'logs-download-folded') as FakeNode).textContent).toContain('2 folded')
    await press('logs-density-error')
    await draw([line(4, 'level=info other')])
    expect((byTestId(container, 'logs-download') as FakeNode).attributes).toHaveProperty('disabled')
  })
})
