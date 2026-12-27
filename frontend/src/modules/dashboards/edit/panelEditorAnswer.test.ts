import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'

import { mount, type Mounted } from '@/testing/renderTest'

// The real panel editor: what its preview reads reaches the answer card of the query the AI wrote, and only that.

const net = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }))
const store = vi.hoisted(() => ({ source: { metrics: vi.fn(async () => ({ items: [{ name: 'http_requests_total', type: 'counter', help: 'H.' }], truncated: false })), labelNames: vi.fn(async () => ({ items: ['pod'], truncated: false })), labelValues: vi.fn(), reads: () => 0 } }))
const preview = vi.hoisted(() => ({
  frame: null as null | { onRead?: (r: unknown) => void; tell?: (n: string, s: unknown) => void },
  status: {} as Record<string, unknown>,
  ctx: { ctx: { cluster: 'kind-a', fromMs: 1_700_000_000_000, toMs: 1_700_003_600_000, scope: { variables: [], fromMs: 1_700_000_000_000, toMs: 1_700_003_600_000 }, utcOffsetSec: 0 }, cluster: 'kind-a', refresh: () => undefined },
}))
vi.mock('@/services/api/client', async (orig) => ({ ...(await orig<object>()), client: net, default: net }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => vi.fn() }))
vi.mock('@/modules/dashboards/PanelFrame', () => ({ default: (p: typeof preview.frame) => { preview.frame = p; return null } }))
vi.mock('@/modules/dashboards/edit/panel/QueryCards', () => ({ default: () => null }))
vi.mock('@/modules/dashboards/edit/panel/OptionsPane', () => ({ default: () => null }))
vi.mock('@/modules/dashboards/edit/panel/usePreview', () => ({ usePreview: () => preview.ctx }))
vi.mock('@/modules/dashboards/edit/panel/usePreviewReads', () => ({ usePreviewReads: () => ({ status: preview.status, reading: false, stop: () => undefined }) }))
vi.mock('@/modules/dashboards/edit/panel/useSources', async (o) => ({ ...(await o<object>()), useBuilderSources: () => ({ source: store.source, completion: {} }) }))

import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '@/modules/dashboards/strings'
import { ClusterContext } from '@/contexts/ClusterContext'
import { PageContextCtx } from '@/components/PageContext'
import PanelEditor from './PanelEditor'

const pageContext = { pageType: 'other', pageTitle: '', path: '/', registerLayer: () => {}, unregisterLayer: () => {}, consumeContextChanged: () => false, getSnapshot: () => ({ overlays: [] }) }
const reply = () => ({ data: { say: 'I set it.', actions: [{ id: 'set_query', args: { ref_id: 'A', expr: 'sum(http_requests_total)' } }], ask: [], dropped: [], tries: 1, model: 'm' } })
const A = (expr: string) => ({ refId: 'A', store: 'prometheus', expr })
let m: Mounted | undefined

async function open(queries: object[]) {
  const i18n = i18next.createInstance()
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { permissions_matrix: { 'kind-a': ['resource.dashboard.read', 'resource.dashboard.write', 'resource.prometheus.read', 'resource.pod.read', 'ai.tool.dashboards_assist'] }, cluster_namespaces: {} })
  qc.setQueryData(['clusters-accessible'], [{ id: 'kind-a', display_name: 'Kind A' }])
  qc.setQueryData(['cluster-features', 'kind-a'], { ai: { enabled: true } })
  qc.setQueryData(['obs-prometheus-status', 'kind-a'], { available: true })
  m = await mount(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n },
    createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } as never },
      createElement(PageContextCtx.Provider, { value: pageContext as never }, createElement(PanelEditor, {
        panelKey: 'k', panel: { kind: 'timeseries', queries } as never, place: { section: '', x: '0', y: '0', w: '12', h: '8' } as never, sections: [],
        context: { variables: [], time: { from: 'now-1h', to: 'now' }, scopeCluster: 'kind-a', title: 'D' } as never, onApply: () => {}, onClose: () => {},
      })))))))
  await settle()
}
const settle = async () => { for (let i = 0; i < 4; i++) await m!.settle() }
const ask = async (words: string, id: string) => {
  await m!.change(m!.find('ai-text')!, words)
  const button = m!.find(id)!
  if (m!.props(button).type === 'submit') {
    const form = m!.findAll((n) => n.nodeName === 'FORM').find((f) => f.textContent.includes(button.textContent))!
    await act(async () => { (m!.props(form) as { onSubmit: (e: unknown) => void }).onSubmit({ preventDefault() {} }) })
  } else await m!.click(button)
  await settle()
}
// what the panel frame tells of the read it made
const told = async (state: object, result: unknown) => { await act(async () => { preview.frame!.onRead?.(result); preview.frame!.tell?.('preview', { title: '', kind: 'timeseries', ...state }) }) }
const frame = (refId: string, value: number) => ({ refId, name: refId, labels: {}, times: [0], values: [value] })
const answer = (frames: unknown[], over: object = {}) => ({ frames, moreSeries: 0, logs: [], logsTruncated: false, ...over })
const line = () => m!.find('ai-card-result')?.textContent ?? null
const facts = () => net.post.mock.calls.at(-1)![1].facts

beforeEach(() => {
  net.post.mockReset()
  net.get.mockReset()
  net.get.mockResolvedValue({ data: [{ name: 'web' }] })
  net.post.mockResolvedValue(reply())
  preview.status = {}
})
afterEach(async () => { await m?.unmount(); m = undefined })

describe('the answer card in the panel editor', () => {
  it('says what the preview read of its query', async () => {
    await open([A('up')])
    await ask('requests', 'ai-refine')
    expect(facts().made_from).toBe('')
    await told({ state: 'shown' }, answer([frame('A', 3)]))
    expect(line()).toContain('1 series')
    await told({ state: 'no_prometheus' }, answer([]))
    expect(line()).toContain('no Prometheus')
    await told({ state: 'refused', reason: 'you may not read it' }, null)
    expect(line()).toBe('The read was refused: you may not read it')
  })

  it('keeps the words that made a query after the AI corrects it', async () => {
    await open([A('')])
    await ask('requests', 'ai-write-query')
    await told({ state: 'no_data' }, answer([]))
    net.post.mockResolvedValue({ data: { ...reply().data, actions: [{ id: 'set_query', args: { ref_id: 'A', expr: 'sum(rate(http_requests_total[5m]))' } }] } })
    await m!.click(m!.find('ai-fix')!)
    await settle()
    expect(facts().made_from).toBe('requests')
    expect(m!.find('ai-said')!.textContent).toContain('requests')
  })

  it('says nothing of no rows where the panel is missing a part of its answer', async () => {
    await open([A(''), { refId: 'B', store: 'prometheus', expr: '' }])
    await ask('requests', 'ai-write-query')
    preview.status = { A: { refId: 'A', reading: false, series: 0 }, B: { refId: 'B', reading: false, series: 1 } }
    await told({ state: 'shown' }, answer([frame('B', 9)], { outOfScope: ['http_requests_total'] }))
    expect(line()).toBe('')
    await told({ state: 'shown' }, answer([frame('B', 9)], { warnings: ['No StoreAPIs matched for this query'] }))
    expect(line()).toBe('')
    await told({ state: 'shown' }, answer([frame('B', 9)]))
    expect(line()).toContain('Nothing matched')
  })

  it('keeps the words typed while the answer was awaited', async () => {
    let done: (v: unknown) => void = () => undefined
    net.post.mockReturnValue(new Promise((r) => { done = r }))
    await open([A('up')])
    await ask('requests', 'ai-write-query')
    await m!.change(m!.find('ai-text')!, 'the next words')
    done(reply())
    await settle()
    expect(m!.props(m!.find('ai-text')!).value).toBe('the next words')
  })

  it('says nothing of another query’s failure or series on the card of one, and names no words for a new query of several', async () => {
    await open([A(''), { refId: 'B', store: 'prometheus', expr: '' }])
    await ask('requests', 'ai-write-query')
    await ask('requests again', 'ai-write-query')
    expect(facts()).not.toHaveProperty('made_from')
    preview.status = { A: { refId: 'A', reading: false, series: 1 }, B: { refId: 'B', reading: false, error: 'bad B' } }
    await told({ state: 'failed', reason: 'bad B' }, null)
    expect(line()).toBe('')
    await told({ state: 'shown' }, answer([frame('A', 1), frame('B', 9)], { moreSeries: 40 }))
    expect(line()).toContain('1 series')
    expect(line()).not.toContain('40')
  })
})
