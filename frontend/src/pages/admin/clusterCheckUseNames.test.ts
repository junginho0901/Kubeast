import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ask = vi.hoisted(() => vi.fn())
const update = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => ({})))
vi.mock('@/services/api/clusters', async (original) => {
  const real = await original<typeof import('@/services/api/clusters')>()
  return { ...real, clustersApi: { ...real.clustersApi, connectionCheck: ask, updateCluster: update } }
})
vi.mock('@/utils/clipboard', () => ({ copyText: vi.fn(async () => true) }))
vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: (p: { children?: unknown }) => p.children }))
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
import type { CheckRow, ClusterLabelNamesPatch, ConnectionCheck } from '@/services/api/clusters'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'

// "Use for this cluster" of the Connection check window, mounted on the Clusters page's own path with a real i18n instance:
// which rows offer it, who is shown it, what is shown before anything is saved, that the PATCH body is the row's suggestion
// as it came, and that the window asks again 5 seconds after a save whatever Run again says.

let mounted: Mounted | null = null
let i18n: ReturnType<typeof i18next.createInstance>
afterEach(async () => { await mounted?.unmount(); mounted = null; vi.useRealTimers() })
beforeEach(async () => {
  ask.mockReset()
  update.mockReset()
  update.mockResolvedValue({})
  i18n = i18next.createInstance()
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})

const FIX = { kind: 'values' as const, text: 'features:\n  logSearch:\n    labels:\n      namespace: namespace', doc: 'cluster-requirements.md#logs' }
const SUGGEST: ClusterLabelNamesPatch = { logs: { kind: 'loki', namespace: 'namespace', pod: 'pod', container: 'container' } }

const row = (over: Partial<CheckRow> = {}): CheckRow => ({ id: 'log_labels', state: 'warn', detail: 'the store has no k8s_namespace_name; it has namespace', fix: FIX, suggest: SUGGEST, ...over })
const answer = (rows: CheckRow[] = [row()]): ConnectionCheck => ({
  cluster: 'c2',
  checked_at: new Date().toISOString(),
  cached: false,
  fresh_until: new Date(Date.now() + 30_000).toISOString(),
  sections: [{ id: 'stores', rows }],
})

async function page(permissions = ['admin.clusters.list', 'admin.clusters.update']) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const clusters = [{ id: 'c1', display_name: 'one' }, { id: 'c2', display_name: 'two' }]
  qc.setQueryData(['clusters-accessible'], clusters)
  qc.setQueryData(['clusters-all'], clusters)
  qc.setQueryData(['me'], { permissions_matrix: { '*': permissions } })
  mounted = await mount(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: ['/admin/clusters'] },
    createElement(ClusterProvider, null, createElement(PageContextProvider, null, createElement(AdminClusters)))))))
  await mounted.settle()
  await mounted.click(mounted.find('check-cluster-c2'))
  await mounted.settle()
  return mounted
}

const textOf = (m: Mounted, id: string) => m.find(id)?.textContent

describe('Use for this cluster in the Connection check window', () => {
  it('is on a row that carries a suggestion, beside the piece for every cluster, and on no other row', async () => {
    ask.mockResolvedValue(answer([row(), row({ id: 'trace_attributes', suggest: undefined, state: 'warn' })]))
    const m = await page()
    expect(textOf(m, 'check-suggest-use-log_labels')).toBe('Use for this cluster')
    expect(m.find('check-suggest-use-trace_attributes')).toBeNull()
    expect(textOf(m, 'check-fix-log_labels')).toContain('Or for every cluster (chart values)')
    expect(textOf(m, 'check-fix-text-log_labels')).toBe(FIX.text)
    expect(textOf(m, 'check-fix-trace_attributes') ?? '').not.toContain('Or for every cluster')
  })

  it('is not shown to a person who may only register clusters, who keeps the piece to apply', async () => {
    ask.mockResolvedValue(answer())
    const m = await page(['admin.clusters.list', 'admin.clusters.create'])
    expect(m.find('check-suggest-use-log_labels')).toBeNull()
    expect(textOf(m, 'check-fix-text-log_labels')).toBe(FIX.text)
    expect(textOf(m, 'check-fix-log_labels') ?? '').not.toContain('Or for every cluster')
  })

  it('shows the names it would save before it saves anything', async () => {
    ask.mockResolvedValue(answer())
    const m = await page()
    await m.click(m.find('check-suggest-use-log_labels'))
    await m.settle()
    expect(update).not.toHaveBeenCalled()
    expect(textOf(m, 'check-suggest-names-log_labels')).toBe('Logs (Loki): namespace → namespace, pod → pod, container → container')
    expect(textOf(m, 'check-suggest-confirm-log_labels')).toBe('Save these names')
  })

  it('says it clears the names when the suggestion is null', async () => {
    ask.mockResolvedValue(answer([row({ suggest: { logs: null } })]))
    const m = await page()
    await m.click(m.find('check-suggest-use-log_labels'))
    await m.settle()
    expect(textOf(m, 'check-suggest-names-log_labels')).toBe("Clear this cluster's names for Logs")
  })

  it('goes back without saving when cancelled', async () => {
    ask.mockResolvedValue(answer())
    const m = await page()
    await m.click(m.find('check-suggest-use-log_labels'))
    await m.settle()
    await m.click(m.find('check-suggest-cancel-log_labels'))
    await m.settle()
    expect(update).not.toHaveBeenCalled()
    expect(m.find('check-suggest-names-log_labels')).toBeNull()
    expect(m.find('check-suggest-use-log_labels')).not.toBeNull()
  })

  it('sends the suggestion as the label_names of the PATCH, as it came, then asks again after 5 seconds past Run again', async () => {
    ask.mockResolvedValue(answer())
    const m = await page()
    expect(m.props(m.find('cluster-check-again')).disabled).toBe(true)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await m.click(m.find('check-suggest-use-log_labels'))
    await act(async () => { await vi.advanceTimersByTimeAsync(30) })
    await m.click(m.find('check-suggest-confirm-log_labels'))
    await act(async () => { await vi.advanceTimersByTimeAsync(30) })
    expect(update).toHaveBeenCalledTimes(1)
    expect(update).toHaveBeenCalledWith('c2', { label_names: SUGGEST })
    expect(textOf(m, 'check-suggest-status-log_labels')).toBe('Saved. Checking again in 5 seconds.')
    expect(ask).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(4_900) })
    expect(ask).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('keeps saying Saved while the answers come back unchanged, asks twice more at most, then lets the row say what it finds', async () => {
    ask.mockResolvedValue(answer())
    const m = await page()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await m.click(m.find('check-suggest-use-log_labels'))
    await act(async () => { await vi.advanceTimersByTimeAsync(30) })
    await m.click(m.find('check-suggest-confirm-log_labels'))
    await act(async () => { await vi.advanceTimersByTimeAsync(5_100) })
    expect(ask).toHaveBeenCalledTimes(2)
    expect(textOf(m, 'check-suggest-status-log_labels')).toBe('Saved. Checking again in 5 seconds.')
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(ask).toHaveBeenCalledTimes(3)
    expect(textOf(m, 'check-suggest-status-log_labels')).toBe('Saved. Checking again in 5 seconds.')
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(ask).toHaveBeenCalledTimes(4)
    expect(m.find('check-suggest-status-log_labels')).toBeNull()
    expect(m.find('check-suggest-use-log_labels')).not.toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(ask).toHaveBeenCalledTimes(4)
  })

  it('asks no more once the window is closed', async () => {
    ask.mockResolvedValue(answer())
    const m = await page()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await m.click(m.find('check-suggest-use-log_labels'))
    await act(async () => { await vi.advanceTimersByTimeAsync(30) })
    await m.click(m.find('check-suggest-confirm-log_labels'))
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    await m.unmount()
    mounted = null
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('keeps the title of a piece that is not chart values', async () => {
    ask.mockResolvedValue(answer([row({ fix: { kind: 'yaml', text: 'kind: Role' } })]))
    const m = await page()
    expect(textOf(m, 'check-fix-log_labels')).toContain('Apply this YAML to the cluster')
    expect(textOf(m, 'check-fix-log_labels') ?? '').not.toContain('Or for every cluster')
  })

  it('does not offer a suggestion with a part the window cannot show', async () => {
    ask.mockResolvedValue(answer([row({ suggest: { logs: { kind: 'loki', namespace: 'namespace', mystery: 'x' } } as never })]))
    const m = await page()
    expect(m.find('check-suggest-use-log_labels')).toBeNull()
    expect(textOf(m, 'check-fix-text-log_labels')).toBe(FIX.text)
  })

  it('shows the refusal in the row and asks nothing again when the save is refused', async () => {
    ask.mockResolvedValue(answer())
    update.mockRejectedValue({ response: { status: 400, data: { detail: 'label_names.logs.namespace: "k-8" is not a Loki label name' } }, message: 'Request failed with status code 400' })
    const m = await page()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await m.click(m.find('check-suggest-use-log_labels'))
    await act(async () => { await vi.advanceTimersByTimeAsync(30) })
    await m.click(m.find('check-suggest-confirm-log_labels'))
    await act(async () => { await vi.advanceTimersByTimeAsync(30) })
    expect(textOf(m, 'check-suggest-status-log_labels')).toContain('is not a Loki label name')
    expect(m.find('check-suggest-status-log_labels')?.attributes.role).toBe('alert')
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('has a Korean window: the button and group names stay English, the sentences are Korean', async () => {
    await i18n.changeLanguage('ko')
    ask.mockResolvedValue(answer())
    const m = await page()
    expect(textOf(m, 'check-suggest-use-log_labels')).toBe('Use for this cluster')
    await m.click(m.find('check-suggest-use-log_labels'))
    await m.settle()
    expect(textOf(m, 'check-suggest-names-log_labels')).toBe('Logs (Loki): namespace → namespace, pod → pod, container → container')
    expect(textOf(m, 'check-suggest-confirm-log_labels')).toBe('Save these names')
    expect(textOf(m, 'check-fix-log_labels')).toContain(ko.cluster.check.suggest.orEvery)
  })
})
