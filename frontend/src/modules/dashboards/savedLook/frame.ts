// The title row of a panel's frame, for the eight ways a saved panel can write it. The body and the read are stood in
// for (frameMocks.ts): the other documents draw those.

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'

import { byTestId, type FakeNode } from '@/testing/fakeDom'
import en from '@/i18n/locales/en.json'
import PanelFrame from '../PanelFrame'
import type { Panel } from '../model'
import { addDashboardsStrings } from '../strings'
import { renumber, serialize, settle } from './render'

const CASES: [string, Partial<Panel>, string, string?][] = [
  ['no link key', {}, 'CPU'],
  ['links empty', { ext: { links: [] } }, 'CPU'],
  ['one link', { ext: { links: [{ title: 'Runbook', url: 'https://example.com/run', targetBlank: true }] } }, 'CPU'],
  ['no title', {}, ''],
  ['description', {}, 'CPU', 'Per pod'],
  ['description as subtitle', { ext: { descriptionAsSubtitle: true } }, 'CPU', 'Per pod'],
  ['own time', { ext: { timeFrom: '6h' } }, 'CPU'],
  ['own time hidden', { ext: { timeFrom: '6h', hideTimeOverride: true } }, 'CPU'],
]

export async function frameText(): Promise<string> {
  const i18n = i18next.createInstance()
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
  const out: string[] = []
  for (const [name, panel, title, description] of CASES) {
    const container = (document as unknown as { createElement: (t: string) => FakeNode }).createElement('div')
    const root = createRoot(container as unknown as Element)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } } })
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(PanelFrame, {
        name: 'p1', panel: { kind: 'gauge', queries: [{ refId: 'A', expr: 'up' }], ...panel }, title, ...(description ? { description } : {}),
        ctx: { cluster: 'kind-a', fromMs: 0, toMs: 3_600_000, scope: { variables: [], fromMs: 0, toMs: 3_600_000 } },
      } as never)))))
    })
    await settle()
    const section = byTestId(container, 'dashboard-panel')
    if (!section) throw new Error(`no panel drawn: ${name}`)
    const lines: string[] = []
    serialize(section, 0, lines)
    out.push(`### ${name}`, ...lines)
    await act(async () => { root.unmount() })
    client.clear()
  }
  return renumber(out.join('\n')) + '\n'
}
