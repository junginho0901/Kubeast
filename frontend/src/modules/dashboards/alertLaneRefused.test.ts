import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import { refusedDownCache } from '@/services/refusedDown'
import AlertLaneStrip from './AlertLaneStrip'

// The Alert lane after it was seen and then refused (403) or failed again: it is not drawn again, and no refresh failure beside it.
// The reads are made in a query cache of the app's kind, as the browser has it.

vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterSettled: () => true }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => undefined, permissions: {}, clusterNamespaces: undefined }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const err = (status: number) => Object.assign(new Error(`s${status}`), { response: { status, data: { detail: `s${status}` } } })
const client = () => new QueryClient({ queryCache: refusedDownCache(), defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
// what a screen's query holds after these reads, in order: a number is a failure's status, anything else an answer
async function reads(qc: QueryClient, key: unknown[], ...answers: unknown[]) {
  for (const a of answers) await qc.fetchQuery({ queryKey: key, staleTime: 0, queryFn: async () => { if (typeof a === 'number') throw err(a); return a } }).catch(() => undefined)
}

describe('Alert lane', () => {
  const lane = (qc: QueryClient) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(AlertLaneStrip, { on: true, cluster: 'c1', fromMs: 1000, toMs: 2000 })))))
  const open = async (...then: unknown[]) => {
    const qc = client()
    await reads(qc, ['cluster-features', 'c1'], { alertInvestigation: { enabled: true } })
    await reads(qc, ['dashboards', 'alert-lane', 'c1'], { items: [], total: 0, counts: {} }, ...then)
    return lane(qc)
  }
  it('the lane is drawn when it was only read', async () => {
    expect(await open()).toContain('data-testid="dashboard-alert-lane"')
  })
  it.each([[[403]], [[403, 502]]] as const)('%j after the lane was seen: it is not drawn again, and no refresh failure beside it', async (c) => {
    const html = await open(...c)
    expect(html).not.toContain('data-testid="dashboard-alert-lane"')
    expect(html).not.toContain('dashboard-alert-lane-refresh-failed')
  })
})
