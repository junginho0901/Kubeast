import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { OptimizationModal } from './OptimizationModal'
import { StorageModal } from './StorageModal'

// The optimization table and the storage lists that could not be read or were refused: the window says why, and the
// floating chat is told the same with the status or refusal.

vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: {} }) }))
vi.mock('@/hooks/useCanCreate', () => ({ useWritesRefusedIn: () => () => false }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))
vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: ({ children }: { children: unknown }) => children }))
type Layer = { source?: string; summary?: string; data?: Record<string, any> }
const layers: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input) layers.push(input) } }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => { layers.length = 0 })
const err = (status: number, detail: string) => ({ response: { status, data: { detail } }, message: 'x' })
const render = (el: unknown) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: new QueryClient() }, el as never)))
const noop = () => {}

const optimization = (tableError: string, tableErrorSource: unknown) => createElement(OptimizationModal, {
  open: true, onClose: noop, namespace: 'shop', setNamespace: noop, namespaces: ['shop'], isLoadingNamespaces: false, isDropdownOpen: false, setIsDropdownOpen: noop,
  table: undefined, isTableLoading: false, tableError, tableErrorSource, isStreaming: false, copied: false, copyFailed: false, fullMarkdown: '', observedMarkdown: '',
  answerMarkdown: '', answerMarkdownForStreaming: '', answerContent: '', streamError: '', usage: null, meta: null, onRun: noop, onStop: noop, onCopy: noop,
} as never)

const storage = (tab: 'pvcs' | 'pvs', listErrors: { pvcs: unknown; pvs: unknown }) => createElement(StorageModal, {
  open: true, onClose: noop, sortedPVCs: [], sortedPVs: [], pvcStatusCounts: {}, pvStatusCounts: {}, activeTab: tab, setActiveTab: noop, namespaceFilter: 'all',
  setNamespaceFilter: noop, namespaces: [], isDropdownOpen: false, setIsDropdownOpen: noop, searchQuery: '', setSearchQuery: noop, isLoading: false,
  storageTopology: undefined, isLoadingStorageTopology: false, isStorageTopologyError: false, storageTopologyError: null, listErrors,
} as never)

describe('Optimization window table failure', () => {
  it('a failed read says failed with the status and reason', () => {
    const html = render(optimization('table timed out', err(500, 'table timed out')))
    expect(html).toContain('optimization-table-error')
    expect(layers.at(-1)?.summary).toContain('Could not load the table: table timed out')
    expect(layers.at(-1)?.data).toMatchObject({ failed: { status: 500, reason: 'table timed out' } })
  })

  it('a refusal says refused', () => {
    const html = render(optimization('pods is forbidden', err(403, 'pods is forbidden')))
    expect(html).toContain('optimization-table-refused')
    expect(layers.at(-1)?.summary).toContain('You may not read the table')
    expect(layers.at(-1)?.data).toMatchObject({ refused: 'pods is forbidden' })
  })
})

describe('Optimization window facts for the chat', () => {
  const row = { kind: 'Deployment', api_version: 'apps/v1', name: 'a', namespace: 'shop', container: 'c', pods: 1, flags: [] }
  const table = (n: number) => ({ namespace: 'shop', window_hours: 24, source: 'metrics-server', rows: Array.from({ length: n }, (_, i) => ({ ...row, name: `w${i}` })), totals: {}, resize_kinds: [] })
  const shown = (n: number, answerContent: string, meta: unknown, isStreaming = false) => {
    render(createElement(OptimizationModal, { ...(optimization('', undefined).props as object), table: table(n), answerContent, meta, isStreaming } as never))
    return layers.at(-1)?.data
  }

  it('says when only the first rows are given', () => {
    expect(shown(31, '', null)).toMatchObject({ rows_given: 30, rows_total: 31 })
    expect(shown(30, '', null)).not.toHaveProperty('rows_total')
  })

  it('says when the suggestion is not whole', () => {
    expect(shown(1, 'x'.repeat(2001), { finish_reason: 'stop' })).toMatchObject({ ai_suggestion_incomplete: true })
    expect(shown(1, 'half', { finish_reason: 'length' })).toMatchObject({ ai_suggestion_incomplete: true })
    // stopped by the person or by an error (no finish reason came), and still being written
    expect(shown(1, 'half', null)).toMatchObject({ ai_suggestion_incomplete: true })
    expect(shown(1, 'half', { finish_reason: 'stop' }, true)).toMatchObject({ ai_suggestion_incomplete: true })
    expect(shown(1, 'whole', { finish_reason: 'stop' })).not.toHaveProperty('ai_suggestion_incomplete')
    expect(shown(1, '', null)).not.toHaveProperty('ai_suggestion_incomplete')
  })
})

describe('Storage window list failure', () => {
  it('PVCs that could not be read say so, not "No PVCs to display"', () => {
    const html = render(storage('pvcs', { pvcs: err(500, 'pvc list timed out'), pvs: null }))
    expect(html).toContain('storage-pvcs-failed')
    expect(html).not.toContain('No PVCs to display')
    expect(layers.at(-1)?.summary).toContain('Could not read the PVCs: pvc list timed out')
    expect(layers.at(-1)?.data).toMatchObject({ failed: { status: 500, reason: 'pvc list timed out' } })
  })

  it('PVs refused say refused', () => {
    const html = render(storage('pvs', { pvcs: null, pvs: err(403, 'persistentvolumes is forbidden') }))
    expect(html).toContain('storage-pvs-refused')
    expect(layers.at(-1)?.data).toMatchObject({ refused: 'persistentvolumes is forbidden' })
  })
})

describe('Storage window: the list that could not be read is no zero', () => {
  it('the PV list failing on the PVC tab says "-" and a failed PV in the layer, never PV 0', () => {
    const html = render(createElement(StorageModal, {
      open: true, onClose: noop, sortedPVCs: [{ name: 'c1', namespace: 'a', status: 'Bound' }], sortedPVs: [], pvcStatusCounts: { Bound: 1 }, pvStatusCounts: {}, activeTab: 'pvcs', setActiveTab: noop, namespaceFilter: 'all',
      setNamespaceFilter: noop, namespaces: [], isDropdownOpen: false, setIsDropdownOpen: noop, searchQuery: '', setSearchQuery: noop, isLoading: false,
      storageTopology: undefined, isLoadingStorageTopology: false, isStorageTopologyError: false, storageTopologyError: null, listErrors: { pvcs: null, pvs: err(500, 'pv list timed out') },
    } as never))
    expect(html).toContain('PV -')
    expect(html).not.toContain('PV 0')
    expect(layers.at(-1)?.summary).toContain('PV: not read')
    expect(layers.at(-1)?.data).toMatchObject({ pvs_failed: { status: 500, reason: 'pv list timed out' } })
  })
})

describe('a table with no usage data', () => {
  const table = { namespace: 'shop', window_hours: 24, source: 'none', generated_at: '', rows: [], totals: {}, resize_kinds: [] }
  const shown = async (lng: 'en' | 'ko', over: object) => {
    const instance = i18next.createInstance()
    await instance.use(initReactI18next).init({ lng, resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
    const modal = createElement(OptimizationModal, { ...(optimization('', null).props as object), table: { ...table, ...over } } as never)
    return renderToStaticMarkup(createElement(I18nextProvider, { i18n: instance }, createElement(QueryClientProvider, { client: new QueryClient() }, modal)))
  }

  it('does not say the cluster has no Prometheus: its store may only lack this namespace', async () => {
    expect(await shown('en', {})).toContain('No usage data (no series for this namespace in Prometheus, or no Prometheus, and metrics-server gave none)')
    expect(await shown('ko', {})).toContain('사용량 데이터 없음(Prometheus에 이 Namespace의 시리즈가 없거나 Prometheus가 없고, metrics-server도 값을 주지 않음)')
  })

  it('says a store that is not read is not read, not that it has no series', async () => {
    const html = await shown('en', { store_refused: true })
    expect(html).toContain('No usage data (the metrics store is not read here, and metrics-server gave none)')
    expect(html).not.toContain('no series for this namespace')
    const korean = await shown('ko', { store_refused: true })
    expect(korean).toContain('사용량 데이터 없음(메트릭 저장소를 여기서 읽지 않고, metrics-server도 값을 주지 않음)')
    expect(korean).not.toContain('시리즈가 없거나')
  })
})

describe('a metrics store that did not answer', () => {
  const table = { namespace: 'shop', window_hours: 24, source: 'none', generated_at: '', rows: [], totals: {}, resize_kinds: [], store_failed: true, store_failed_reason: 'too many samples' }

  it('is said on screen and to the floating chat, not as a cluster without Prometheus', () => {
    layers.length = 0
    const html = render(createElement(OptimizationModal, { ...(optimization('', null).props as object), table } as never))
    expect(html).toContain('The metrics store could not be read, so its history is not used here: too many samples')
    expect(html).not.toContain('no Prometheus or metrics-server')
    expect(layers.at(-1)?.data).toMatchObject({ store_failed: true, store_failed_reason: 'too many samples' })
  })
})

describe('OpenCost prices that could not be read', () => {
  const table = { namespace: 'shop', window_hours: 24, source: 'metrics-server', generated_at: '', rows: [], totals: {}, resize_kinds: [], pricing_unread: true }

  it('are said to the floating chat with the table', () => {
    render(createElement(OptimizationModal, { ...(optimization('', null).props as object), table } as never))
    expect(layers.at(-1)?.summary).toContain('OpenCost prices could not be read')
    expect(layers.at(-1)?.data).toMatchObject({ pricing_unread: true })
  })
})

describe('a metrics store that holds several clusters', () => {
  const table = { namespace: 'shop', window_hours: 24, source: 'prometheus', generated_at: '', rows: [], totals: {}, resize_kinds: [], store_mixes_clusters: true }

  it('does not say earlier Pods are counted, on screen or to the floating chat', async () => {
    for (const [lng, said, unsaid] of [['en', 'of the Pods running now only; earlier Pods are not counted', 'earlier Pods counted'], ['ko', '모두 지금 도는 Pod만, 이전 Pod는 세지 않음', '이전 Pod까지']]) {
      const instance = i18next.createInstance()
      await instance.use(initReactI18next).init({ lng, resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
      layers.length = 0
      const modal = createElement(OptimizationModal, { ...(optimization('', null).props as object), table } as never)
      const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n: instance }, createElement(QueryClientProvider, { client: new QueryClient() }, modal)))
      expect(html).toContain(said)
      expect(html).not.toContain(unsaid)
      expect(layers.at(-1)?.data?.usage_covers).toBe('memory peak and CPU p95: the Pods running now only; earlier Pods are not counted')
    }
  })
})

describe('a metrics store refused to this person', () => {
  // the line holds for both reasons: a grant limited to namespaces, and a shared store with no value for the cluster
  const line = 'This metrics store is not read here until an admin fixes this cluster'
  const table = (store_refused: boolean) => ({ namespace: 'shop', window_hours: 24, source: 'metrics-server', generated_at: '', rows: [], totals: {}, resize_kinds: [], store_refused })

  it('is said beside the Optimization source', () => {
    expect(render(createElement(OptimizationModal, { ...(optimization('', null).props as object), table: table(true) } as never))).toContain(line)
    expect(render(createElement(OptimizationModal, { ...(optimization('', null).props as object), table: table(false) } as never))).not.toContain(line)
  })

  it('is told to the floating chat with the table', () => {
    const chat = (store_refused: boolean) => {
      layers.length = 0
      render(createElement(OptimizationModal, { ...(optimization('', null).props as object), table: table(store_refused) } as never))
      return layers.at(-1)!
    }
    expect(chat(true).summary).toContain('the metrics store is not read until an admin fixes')
    expect(chat(true).data).toMatchObject({ store_refused: true })
    expect(chat(false).summary).not.toContain('metrics store')
    expect(chat(false).data).not.toHaveProperty('store_refused')
  })

  it('says a refused or failed usage read, not a driver or scrape gap', () => {
    for (const [usage_unread, said] of [['refused', 'not allowed to read'], ['failed', 'could not be read']]) {
      const claim = { namespace: 'shop', name: 'a', status: 'Bound', usage: null, usage_unread }
      const html = render(createElement(StorageModal, { ...(storage('pvcs', { pvcs: null, pvs: null }).props as object), sortedPVCs: [claim] } as never))
      expect(html).toContain(said)
      expect(html).not.toContain('CSI driver')
      expect(html).not.toContain('viewerProxyServices')
    }
  })

  it('tells the floating chat a full claim from a refused read', () => {
    const chat = (extra: Record<string, unknown>) => {
      layers.length = 0
      const claim = { namespace: 'shop', name: 'a', status: 'Bound', ...extra }
      render(createElement(StorageModal, { ...(storage('pvcs', { pvcs: null, pvs: null }).props as object), sortedPVCs: [claim] } as never))
      return layers.at(-1)!.data!
    }
    const full = chat({ usage: { percent: 97, used_bytes: 97, capacity_bytes: 100 } })
    expect(full.visible_items[0]).toMatchObject({ usage_percent: 97 })
    expect(full).not.toHaveProperty('usage_unread')
    expect(chat({ usage: null, usage_unread: 'refused' })).toMatchObject({ usage_unread: 'refused' })
    expect(chat({ usage: null, usage_blocked: true })).toMatchObject({ usage_blocked: true })
  })

  it('is said once above the claims, however many', () => {
    const claim = (name: string) => ({ namespace: 'shop', name, status: 'Bound', usage: null, usage_blocked: true })
    const html = render(createElement(StorageModal, { ...(storage('pvcs', { pvcs: null, pvs: null }).props as object), sortedPVCs: [claim('a'), claim('b')] } as never))
    expect(html.split(line)).toHaveLength(2)
  })
})

describe('the Optimization window\'s usage from Prometheus', () => {
  const table = { namespace: 'shop', window_hours: 24, source: 'prometheus', generated_at: '', rows: [], totals: {}, resize_kinds: [] }

  it('says it counts earlier Pods, on screen and to the floating chat', () => {
    const html = render(createElement(OptimizationModal, { ...(optimization('', null).props as object), table } as never))
    expect(html).toContain('earlier Pods counted')
    expect(layers.at(-1)?.data?.usage_covers).toContain('CPU p95: the Pods running now only')
    // the long source line breaks inside its badge on a narrow screen
    expect(html).toMatch(/class="[^"]*badge-wrap[^"]*" data-testid="optimization-source"|data-testid="optimization-source"[^>]*class="[^"]*badge-wrap/)
  })
})

describe('Storage window PVC usage', () => {
  const usage = (claim: Record<string, unknown>) => createElement(StorageModal, {
    open: true, onClose: noop, sortedPVCs: [{ name: 'data', namespace: 'shop', status: 'Bound', ...claim }], sortedPVs: [], pvcStatusCounts: {}, pvStatusCounts: {}, activeTab: 'pvcs', setActiveTab: noop, namespaceFilter: 'all',
    setNamespaceFilter: noop, namespaces: [], isDropdownOpen: false, setIsDropdownOpen: noop, searchQuery: '', setSearchQuery: noop, isLoading: false,
    storageTopology: undefined, isLoadingStorageTopology: false, isStorageTopologyError: false, storageTopologyError: null, listErrors: { pvcs: null, pvs: null },
  } as never)

  it('says no Prometheus is read, not that the read failed', () => {
    const html = render(usage({ usage_unread: 'off' }))
    expect(html).toContain('No Prometheus is set up or found for this cluster')
    expect(html).not.toContain('could not be read from Prometheus')
    expect(layers.at(-1)?.data).toMatchObject({ usage_unread: 'off' })
  })

  it('says the growth trend was not read', () => {
    const html = render(usage({ usage_trend_unread: true }))
    expect(html).toContain('data-testid="pvc-usage-trend-unread"')
    expect(layers.at(-1)?.data).toMatchObject({ usage_trend_unread: true })
  })
})

describe('the Optimization window priced in another currency', () => {
  const row = { kind: 'Deployment', name: 'web', namespace: 'shop', container: 'app', pods: 1, flags: [], cpu_request_m: 500, mem_request_bytes: 1, cost_month_usd: 12000, saving_month_usd: 3000 }
  const table = {
    namespace: 'shop', window_hours: 24, source: 'prometheus', generated_at: '', rows: [row], resize_kinds: [],
    totals: { pods: 1, cost_month_usd: 12000, saving_month_usd: 3000 }, pricing: { cpu_core_hour_usd: 40, ram_byte_hour_usd: 0, currency: 'KRW' },
  }

  it('labels the amounts with it on screen and names it to the floating chat', () => {
    const html = render(createElement(OptimizationModal, { ...(optimization('', null).props as object), table } as never))
    expect(html).toContain('₩')
    expect(html).not.toContain('$')
    expect(layers.at(-1)?.data?.currency).toBe('KRW')
    expect(layers.at(-1)?.data?.amounts).toBe('the *_usd fields are in this currency, not US dollars')
  })
})
