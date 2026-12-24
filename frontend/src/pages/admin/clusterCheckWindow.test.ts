import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ask = vi.hoisted(() => vi.fn())
const copied = vi.hoisted(() => vi.fn(async (_text: string) => true))
vi.mock('@/services/api/clusters', async (original) => {
  const real = await original<typeof import('@/services/api/clusters')>()
  return { ...real, clustersApi: { ...real.clustersApi, connectionCheck: ask } }
})
vi.mock('@/utils/clipboard', () => ({ copyText: copied }))
// the window's own frame (focus, portal) is not what this test holds: the fake page has no focus search
vi.mock('@/components/ui/DialogOverlay', () => ({
  DialogOverlay: (p: { children?: unknown }) => p.children,
}))
vi.mock('@/hooks/useAdaptiveTable', () => ({
  useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 10 }),
}))

import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mount, type Mounted } from '@/testing/renderTest'
import { ClusterProvider } from '@/contexts/ClusterProvider'
import { PageContextProvider } from '@/components/PageContextProvider'
import AdminClusters from '@/pages/admin/Clusters'
import type { ConnectionCheck } from '@/services/api/clusters'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'

// The window the Check button of Admin > Clusters opens, mounted on the page's own path with a real i18n instance: the
// button, the request it sends for that row's cluster, the rows it draws (a command to ask by hand, a piece to apply with
// its page), the exact summary, the reason of each refusal, the Korean window, Copy's word and Run again opening only once
// the answer has stopped standing.

let mounted: Mounted | null = null
let i18n: ReturnType<typeof i18next.createInstance>
afterEach(async () => { await mounted?.unmount(); mounted = null; vi.useRealTimers() })
beforeEach(async () => {
  ask.mockReset()
  copied.mockClear()
  i18n = i18next.createInstance()
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})

const PROXY_VERIFY = 'kubectl auth can-i get services/prometheus:9090 --subresource=proxy -n monitoring --as-group=kubeast:viewer'
const RBAC_DOC = 'cluster-requirements.md#1-permissions-rbac--every-target-cluster'
const RBAC_DOC_KO = 'cluster-requirements.md#1-rbac-anchor-of-the-korean-page'

const answer = (over: Partial<ConnectionCheck> = {}, fixText = 'kind: Role\nmetadata:\n  name: kubeast:viewer-proxy'): ConnectionCheck => ({
  cluster: 'c2',
  checked_at: new Date().toISOString(),
  cached: false,
  fresh_until: new Date(Date.now() + 30_000).toISOString(),
  sections: [
    { id: 'connection', rows: [{ id: 'api_server', state: 'ok', detail: 'v1.31.2 at https://api.example' }] },
    {
      id: 'rbac',
      rows: [{
        id: 'viewer_proxy_prometheus', store: 'prometheus', state: 'missing', detail: 'the Read group may not reach monitoring/prometheus',
        verify: PROXY_VERIFY,
        fix: { kind: 'yaml', text: fixText, doc: RBAC_DOC, doc_ko: RBAC_DOC_KO },
      }],
    },
    { id: 'stores', rows: [{ id: 'log_store', state: 'off', detail: 'features.logSearch.enabled is off' }] },
  ],
  ...over,
})

const allWell = (): ConnectionCheck => answer({ sections: [{ id: 'connection', rows: [{ id: 'api_server', state: 'ok', detail: 'v1.31.2 at https://api.example' }] }] })

async function page() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const clusters = [{ id: 'c1', display_name: 'one' }, { id: 'c2', display_name: 'two' }]
  qc.setQueryData(['clusters-accessible'], clusters)
  qc.setQueryData(['clusters-all'], clusters)
  qc.setQueryData(['me'], { permissions_matrix: { '*': ['admin.clusters.list', 'admin.clusters.update'] } })
  mounted = await mount(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: ['/admin/clusters'] },
    createElement(ClusterProvider, null, createElement(PageContextProvider, null, createElement(AdminClusters)))))))
  await mounted.settle()
  return mounted
}

async function open(m: Mounted, id = 'c2') {
  await m.click(m.find(`check-cluster-${id}`))
  await m.settle()
}

const textOf = (m: Mounted, id: string) => m.find(id)?.textContent

describe('the Connection check window', () => {
  it('asks nothing until Check is pressed, then asks for that row\'s cluster once', async () => {
    ask.mockResolvedValue(answer())
    const m = await page()
    expect(ask).not.toHaveBeenCalled()
    expect(m.find('cluster-check')).toBeNull()
    await open(m)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(ask).toHaveBeenCalledWith('c2')
    expect(m.find('cluster-check')).not.toBeNull()
  })

  it('draws each row with its state, the command to ask by hand and the piece to apply with its page', async () => {
    ask.mockResolvedValue(answer())
    const m = await page()
    await open(m)
    expect(m.find('check-row-api_server')?.attributes['data-state']).toBe('ok')
    expect(m.find('check-row-viewer_proxy_prometheus')?.attributes['data-state']).toBe('missing')
    expect(m.find('check-row-log_store')?.attributes['data-state']).toBe('off')
    expect(textOf(m, 'check-verify-viewer_proxy_prometheus')).toBe(PROXY_VERIFY)
    expect(textOf(m, 'check-fix-text-viewer_proxy_prometheus')).toBe('kind: Role\nmetadata:\n  name: kubeast:viewer-proxy')
    expect(m.find('check-fix-doc-viewer_proxy_prometheus')?.attributes.href).toBe(`https://github.com/junginho0901/Kubeast/blob/main/docs/${RBAC_DOC}`)
    expect(m.find('check-verify-viewer_proxy_prometheus-copy')).not.toBeNull()
    expect(m.find('check-fix-text-viewer_proxy_prometheus-copy')).not.toBeNull()
    expect(textOf(m, 'check-row-viewer_proxy_prometheus')).toContain('Read proxy to Prometheus')
    expect(textOf(m, 'check-state-viewer_proxy_prometheus')).toBe('Missing')
    expect(textOf(m, 'check-state-api_server')).toBe('OK')
  })

  it('says exactly what needs a fix, and says when nothing does', async () => {
    ask.mockResolvedValueOnce(answer())
    const m = await page()
    await open(m)
    expect(textOf(m, 'cluster-check-summary')).toBe('1 to fix')
    await m.unmount()
    ask.mockResolvedValueOnce(allWell())
    const again = await page()
    await open(again)
    expect(textOf(again, 'cluster-check-summary')).toBe('Nothing to fix')
  })

  it.each([
    ['without registration rights', 'forbidden: requires admin.clusters.create or admin.clusters.update permission'],
    ['for a grant limited to namespaces', 'forbidden: your grant on cluster c1 spans the cluster; it is limited to namespaces'],
  ])('shows the server\'s own reason for a 403 %s, and draws no rows', async (_name, detail) => {
    ask.mockRejectedValue({ response: { status: 403, data: { detail } }, message: 'Request failed with status code 403' })
    const m = await page()
    await open(m, 'c1')
    expect(textOf(m, 'cluster-check-error')).toBe(`The check did not run: ${detail}`)
    expect(m.find('cluster-check-error')?.attributes.role).toBe('alert')
    expect(m.find('check-row-api_server')).toBeNull()
  })

  it('keeps Run again shut while the answer stands and opens it afterwards, asking again once pressed', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    ask.mockResolvedValue(answer({ fresh_until: new Date(Date.now() + 1_500).toISOString() }))
    const m = await page()
    await open(m)
    expect(m.props(m.find('cluster-check-again')).disabled).toBe(true)
    expect(textOf(m, 'cluster-check-again')).toBe('Run again in 2 s')
    await vi.advanceTimersByTimeAsync(2_100)
    await m.settle()
    expect(m.props(m.find('cluster-check-again')).disabled).toBe(false)
    expect(textOf(m, 'cluster-check-again')).toBe('Run again')
    await m.click(m.find('cluster-check-again'))
    await m.settle()
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('says an answer from the server\'s memory is one', async () => {
    ask.mockResolvedValue(answer({ cached: true }))
    const m = await page()
    await open(m)
    expect(textOf(m, 'cluster-check-age')).toMatch(/^Answer from \d+ s ago$/)
  })

  it('has a Korean window: the screen names stay English, the sentences and the page of the fix are Korean', async () => {
    await i18n.changeLanguage('ko')
    ask.mockResolvedValue(answer({ fresh_until: new Date(Date.now() - 1_000).toISOString() }))
    const m = await page()
    expect(textOf(m, 'check-cluster-c2')).toBe('Check')
    await open(m)
    expect(textOf(m, 'cluster-check')).toContain('Connection check')
    expect(textOf(m, 'cluster-check-summary')).toBe(ko.cluster.check.attention.replace('{{n}}', '1'))
    expect(m.find('check-fix-doc-viewer_proxy_prometheus')?.attributes.href).toBe(`https://github.com/junginho0901/Kubeast/blob/main/docs/ko/${RBAC_DOC_KO}`)
    expect(textOf(m, 'check-state-viewer_proxy_prometheus')).toBe(ko.cluster.check.state.missing)
    expect(textOf(m, 'check-row-viewer_proxy_prometheus')).toContain(ko.cluster.check.row.viewer_proxy.replace('{{store}}', 'Prometheus'))
    // Run again is a verb, in the same language as its wait
    expect(textOf(m, 'cluster-check-again')).toBe(ko.cluster.check.again)
  })

  it('names Run again\'s wait in Korean too', async () => {
    await i18n.changeLanguage('ko')
    ask.mockResolvedValue(answer())
    const m = await page()
    await open(m)
    expect(textOf(m, 'cluster-check-again')).toMatch(new RegExp(`^${ko.cluster.check.againWait.replace('{{s}}', '\\d+')}$`))
  })

  it('shows Copied after a press and drops it when the text it copies is another', async () => {
    ask.mockResolvedValueOnce(answer({ fresh_until: new Date(Date.now() - 1_000).toISOString() }, 'kind: Role\nname: first'))
    ask.mockResolvedValueOnce(answer({ fresh_until: new Date(Date.now() - 1_000).toISOString() }, 'kind: Role\nname: second'))
    const m = await page()
    await open(m)
    const copy = 'check-fix-text-viewer_proxy_prometheus-copy'
    expect(textOf(m, copy)).toBe('Copy')
    await m.click(m.find(copy))
    await m.settle()
    expect(copied).toHaveBeenCalledWith('kind: Role\nname: first')
    expect(textOf(m, copy)).toBe('Copied')
    // the next answer holds another piece to apply
    await m.click(m.find('cluster-check-again'))
    await m.settle()
    expect(textOf(m, 'check-fix-text-viewer_proxy_prometheus')).toBe('kind: Role\nname: second')
    expect(textOf(m, copy)).toBe('Copy')
  })

  it('keeps Copied while the same text comes back in a new answer', async () => {
    ask.mockResolvedValue(answer({ fresh_until: new Date(Date.now() - 1_000).toISOString() }))
    const m = await page()
    await open(m)
    const copy = 'check-verify-viewer_proxy_prometheus-copy'
    await m.click(m.find(copy))
    await m.settle()
    expect(textOf(m, copy)).toBe('Copied')
    await m.click(m.find('cluster-check-again'))
    await m.settle()
    expect(textOf(m, copy)).toBe('Copied')
  })

  it('says Not copied when the copy was refused', async () => {
    copied.mockResolvedValueOnce(false)
    ask.mockResolvedValue(answer())
    const m = await page()
    await open(m)
    await m.click(m.find('check-verify-viewer_proxy_prometheus-copy'))
    await m.settle()
    expect(textOf(m, 'check-verify-viewer_proxy_prometheus-copy')).toBe('Not copied')
  })
})
