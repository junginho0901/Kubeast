import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const update = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => ({})))
vi.mock('@/services/api/clusters', async (original) => {
  const real = await original<typeof import('@/services/api/clusters')>()
  return { ...real, clustersApi: { ...real.clustersApi, updateCluster: update } }
})
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
// the window's own frame (focus, portal) is not what this test holds: the fake page has no focus search
vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: (p: { children?: unknown }) => p.children }))

import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mount, type Mounted } from '@/testing/renderTest'
import EditClusterDialog from '@/pages/admin/EditClusterDialog'
import type { ClusterLabelNames, ClusterMeta } from '@/services/api/clusters'
import { ConfirmContext } from '@/services/confirm'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'

// Edit cluster's "Label names" section mounted on the dialog's own path with a real i18n instance: which groups show, that it
// is folded until the cluster has names, what a save sends (only the groups that changed, a cleared group as null, the log
// store kind the deployment reads when none is picked) and that a name the server would refuse keeps Save off.

let mounted: Mounted | null = null
let i18n: ReturnType<typeof i18next.createInstance>
afterEach(async () => { await mounted?.unmount(); mounted = null })
beforeEach(async () => {
  update.mockClear()
  i18n = i18next.createInstance()
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})

type Features = Record<string, unknown>
const ALL: Features = { prometheus: { enabled: true }, logSearch: { enabled: true, clusters: [] }, traceStore: { enabled: true, clusters: [] }, profileStore: { enabled: true, clusters: [] } }

async function open(labelNames?: ClusterLabelNames, features: Features = ALL, extra: Record<string, unknown> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['cluster-features', 'c1'], features)
  const onSaved = vi.fn()
  const cluster = { id: 'c1', display_name: 'one', mode: 'external', is_self_cluster: false, ...extra, ...(labelNames ? { label_names: labelNames } : {}) } as unknown as ClusterMeta
  mounted = await mount(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(ConfirmContext.Provider, { value: async () => false }, createElement(EditClusterDialog, { cluster, onClose: () => {}, onSaved })))))
  await mounted.settle()
  return { m: mounted, onSaved }
}

const unfold = async (m: Mounted) => { await m.click(m.find('edit-labelnames-toggle')); await m.settle() }
// a text field takes a change; the shared dropdown is opened and its option clicked (value and name differ in case only)
const type = async (m: Mounted, id: string, value: string) => {
  const n = m.find(id)
  if (n?.attributes['aria-haspopup'] === 'listbox') {
    await m.click(n)
    await m.click(m.findAll((o) => o.attributes.role === 'option' && o.textContent.toLowerCase() === value)[0] ?? null)
  } else await m.change(n, value)
  await m.settle()
}
const shown = (m: Mounted, id: string) => m.find(id)?.textContent
const save = async (m: Mounted) => { await m.click(m.find('edit-submit')); await m.settle() }
const sent = () => (update.mock.calls[0] as [string, Record<string, unknown>])[1]

describe('the Label names section of Edit cluster', () => {
  it('is not drawn when no feature is on and the cluster has no names', async () => {
    const { m } = await open(undefined, { prometheus: { enabled: false } })
    expect(m.find('edit-labelnames')).toBeNull()
  })

  it('draws the groups of the features that are on, and a group the cluster already has names in', async () => {
    const { m } = await open(undefined, { prometheus: { enabled: true }, logSearch: { enabled: true, clusters: [] } })
    await unfold(m)
    expect(m.find('edit-labelnames-logs')).not.toBeNull()
    expect(m.find('edit-labelnames-metrics')).not.toBeNull()
    expect(m.find('edit-labelnames-traces')).toBeNull()
    expect(m.find('edit-labelnames-profiles')).toBeNull()
    await m.unmount()
    const again = await open({ profiles: { namespace: 'ns' } }, { prometheus: { enabled: false } })
    expect(again.m.find('edit-labelnames-profiles')).not.toBeNull()
  })

  it('is folded until the cluster has names, and open with them when it does', async () => {
    const { m } = await open()
    expect(m.find('edit-labelnames-toggle')?.attributes['aria-expanded']).toBe('false')
    expect(m.find('edit-labelnames-logs')).toBeNull()
    expect(m.text()).toContain('Label names')
    await m.unmount()
    const named = await open({ traces: { namespace: 'k8s_ns' } })
    expect(named.m.find('edit-labelnames-toggle')?.attributes['aria-expanded']).toBe('true')
    expect(named.m.props(named.m.find('edit-labelnames-traces-namespace')).value).toBe('k8s_ns')
    expect(named.m.props(named.m.find('edit-labelnames-traces-cluster')).value).toBe('')
  })

  it('shows "install value" in an empty field and names its guidance', async () => {
    const { m } = await open()
    await unfold(m)
    expect(m.props(m.find('edit-labelnames-logs-namespace')).placeholder).toBe('install value')
    expect(m.text()).toContain("Leave empty to use the install's names. Set them only for a cluster whose collector names things differently.")
  })

  it('sends nothing for an opened section nobody touched', async () => {
    const { m } = await open()
    await unfold(m)
    expect(m.props(m.find('edit-submit')).disabled).toBe(true)
  })

  it('saves only the group that was filled, with the kind of the log store the cluster reads', async () => {
    const { m, onSaved } = await open()
    await unfold(m)
    await type(m, 'edit-labelnames-logs-namespace', ' namespace ')
    await type(m, 'edit-labelnames-logs-pod', 'pod')
    await save(m)
    expect(update).toHaveBeenCalledTimes(1)
    expect(update.mock.calls[0][0]).toBe('c1')
    expect(sent()).toEqual({ label_names: { logs: { kind: 'loki', namespace: 'namespace', pod: 'pod' } } })
    expect(onSaved).toHaveBeenCalledWith('one', ['labelNames'])
  })

  it('takes VictoriaLogs as the kind when the install reads it, and the kind picked when one is', async () => {
    const vl = { ...ALL, logSearch: { enabled: true, clusters: [], defaultBackend: 'victorialogs' } }
    const { m } = await open(undefined, vl)
    await unfold(m)
    await type(m, 'edit-labelnames-logs-cluster', 'k8s.cluster.name')
    await save(m)
    expect(sent()).toEqual({ label_names: { logs: { kind: 'victorialogs', cluster: 'k8s.cluster.name' } } })
    update.mockClear()
    await m.unmount()
    const again = await open(undefined, vl)
    await unfold(again.m)
    await type(again.m, 'edit-labelnames-logs-kind', 'loki')
    await type(again.m, 'edit-labelnames-logs-cluster', 'cluster')
    await save(again.m)
    expect(sent()).toEqual({ label_names: { logs: { kind: 'loki', cluster: 'cluster' } } })
  })

  it("takes the kind of this cluster's own log store, not the deployment's: Loki install, VictoriaLogs store", async () => {
    const { m } = await open(undefined, ALL, { log_search_url: 'victorialogs+https://vl.example.com' })
    await unfold(m)
    expect(shown(m, 'edit-labelnames-logs-kind')).toBe('VictoriaLogs')
    await type(m, 'edit-labelnames-logs-namespace', 'k8s.namespace.name')
    expect(m.find('edit-labelnames-logs-namespace-problem')).toBeNull()
    await save(m)
    expect(sent()).toEqual({ label_names: { logs: { kind: 'victorialogs', namespace: 'k8s.namespace.name' } } })
  })

  it("takes Loki for a Loki store of a cluster whose install reads VictoriaLogs", async () => {
    const vl = { ...ALL, logSearch: { enabled: true, clusters: [], defaultBackend: 'victorialogs' } }
    const { m } = await open(undefined, vl, { log_search_service: 'loki+logging/loki:3100' })
    await unfold(m)
    expect(shown(m, 'edit-labelnames-logs-kind')).toBe('Loki')
    await type(m, 'edit-labelnames-logs-namespace', 'namespace')
    await save(m)
    expect(sent()).toEqual({ label_names: { logs: { kind: 'loki', namespace: 'namespace' } } })
  })

  it('follows the Log store kind picked in the same window', async () => {
    const { m } = await open(undefined, ALL, { log_search_url: 'https://logs.example.com' })
    await unfold(m)
    expect(shown(m, 'edit-labelnames-logs-kind')).toBe('Loki')
    await type(m, 'edit-logsearch-kind', 'victorialogs')
    expect(shown(m, 'edit-labelnames-logs-kind')).toBe('VictoriaLogs')
    await type(m, 'edit-labelnames-logs-namespace', 'k8s.namespace.name')
    expect(m.find('edit-labelnames-logs-namespace-problem')).toBeNull()
  })

  it('draws the Logs group for a cluster that names a log store of its own, whatever the deployment says', async () => {
    const { m } = await open(undefined, { prometheus: { enabled: false } }, { log_search_url: 'https://logs.example.com' })
    await unfold(m)
    expect(m.find('edit-labelnames-logs')).not.toBeNull()
  })

  it('sends the pod-in-metadata choice as a boolean and leaves Install out', async () => {
    const { m } = await open()
    await unfold(m)
    await type(m, 'edit-labelnames-logs-podInMetadata', 'on')
    await save(m)
    expect(sent()).toEqual({ label_names: { logs: { kind: 'loki', pod_in_metadata: true } } })
  })

  it('sends a group Clear pressed on as null, and leaves the groups it did not touch out', async () => {
    const stored: ClusterLabelNames = { traces: { namespace: 'k8s_ns' }, metrics: { cluster: 'k8s_cluster_name' } }
    const { m } = await open(stored)
    expect(m.props(m.find('edit-labelnames-traces-clear')).disabled).toBe(false)
    await m.click(m.find('edit-labelnames-traces-clear'))
    await m.settle()
    expect(m.props(m.find('edit-labelnames-traces-namespace')).value).toBe('')
    await save(m)
    expect(sent()).toEqual({ label_names: { traces: null } })
  })

  it('does not send label_names when only another field changed', async () => {
    const { m } = await open({ metrics: { cluster: 'k8s_cluster_name' } })
    await type(m, 'edit-name', 'renamed')
    await save(m)
    expect(sent()).toEqual({ display_name: 'renamed' })
  })

  it('keeps Save off for a name the server would refuse, says why under the field and in the footer', async () => {
    const { m } = await open()
    await unfold(m)
    await type(m, 'edit-labelnames-logs-namespace', 'ns"}')
    expect(m.props(m.find('edit-submit')).disabled).toBe(true)
    expect(m.find('edit-labelnames-logs-namespace-problem')?.textContent).toContain('letters, digits and _ only')
    expect(m.find('edit-blocked')?.textContent).toBe('Not saved yet: a name under Label names is not valid (see its hint).')
    await type(m, 'edit-labelnames-logs-namespace', '__name__')
    expect(m.find('edit-labelnames-logs-namespace-problem')?.textContent).toBe('Names starting with __ are reserved.')
    await type(m, 'edit-labelnames-logs-namespace', 'namespace')
    await type(m, 'edit-labelnames-logs-pod', 'namespace')
    expect(m.find('edit-labelnames-logs-pod-problem')?.textContent).toBe('Another field here has the same name.')
    await type(m, 'edit-labelnames-logs-pod', 'pod')
    expect(m.find('edit-labelnames-logs-pod-problem')).toBeNull()
    expect(m.props(m.find('edit-submit')).disabled).toBe(false)
  })

  it('has a Korean section: the screen names stay English, the sentences are Korean', async () => {
    await i18n.changeLanguage('ko')
    const { m } = await open()
    await unfold(m)
    expect(m.find('edit-labelnames-toggle')?.textContent).toBe('Label names')
    expect(m.find('edit-labelnames-logs')?.textContent).toContain('Logs')
    expect(m.find('edit-labelnames-logs')?.textContent).toContain('Cluster label')
    expect(m.find('edit-labelnames')?.textContent).toContain(ko.cluster.edit.labelNames.hint)
    expect(m.props(m.find('edit-labelnames-logs-namespace')).placeholder).toBe(ko.cluster.edit.labelNames.placeholder)
    await type(m, 'edit-labelnames-logs-namespace', 'a b')
    expect(m.find('edit-labelnames-logs-namespace-problem')?.textContent).toBe(ko.cluster.edit.labelNames.problem.chars)
  })
})
