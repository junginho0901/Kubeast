import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => { const w = ((globalThis as any).window ??= new EventTarget()); (w as any).location ??= { search: '', pathname: '/' } })
const ai = vi.hoisted(() => ({ layers: [] as any[] }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (s: any) => { if (s) ai.layers.push(s) } }))
vi.mock('@/services/useKubeWatchList', async (o) => ({ ...(await o() as any), useKubeWatchList: () => undefined }))
vi.mock('@/components/resource-detail/useDrawerFollowsObject', () => ({ useDrawerFollowsObject: () => {} }))
vi.mock('@/components/resource-detail/useDrawerFollowsEvents', () => ({ useDrawerFollowsEvents: () => {} }))
import i18n from '@/i18n'
import PVDetail from '@/components/resource-detail/config-storage-info/PVDetail'
import { PageContextProvider } from '@/components/PageContextProvider'
import { appQueryClient } from '@/services/refusedDown'
import WorkloadInfo from '@/components/resource-detail/WorkloadInfo'
import NodeInfo from '@/components/resource-detail/NodeInfo'
import { useDrainStatusRead } from '@/components/resource-detail/node-info/useDrainStatusRead'
import { failureText } from '@/utils/failureText'
import NamespaceInfo from '@/components/resource-detail/NamespaceInfo'
import PodInfo from '@/components/resource-detail/PodInfo'
import NetworkPolicies from '@/components/resource-detail/NetworkPolicies'
import VolumeAttachmentDetail from '@/components/resource-detail/config-storage-info/VolumeAttachmentDetail'
import StorageClassDetail from '@/components/resource-detail/config-storage-info/StorageClassDetail'

// What a drawer says of a read it could not make: a refusal stays until a pod read answers, a claim described without its
// pods says why, a failure behind rows held reaches the floating chat, and a failed metrics read is no "not installed".

const http = (s: number) => Object.assign(new Error('HTTP ' + s), { response: { status: s, data: { detail: 'said ' + s } } })
const text = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
const client = () => { const qc = appQueryClient(); qc.setDefaultOptions({ queries: { retryOnMount: false, retry: false, staleTime: Infinity } }); return qc }
const put = async (qc: QueryClient, key: unknown[], what: unknown) => { await qc.fetchQuery({ queryKey: key, queryFn: async () => { if (typeof what === 'number') throw http(what); return what }, staleTime: 0, retry: false }).catch(() => null) }
const drawHtml = (qc: QueryClient, el: any) => { ai.layers = []; return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(PageContextProvider, null, el)))) }
const draw = (qc: QueryClient, el: any) => text(drawHtml(qc, el))
const pod = (name: string) => ({ name, namespace: 'ns', status: 'Running', phase: 'Running', ready: '1/1', restart_count: 0, node_name: 'n1' })
const sel = { app: 'web' }
const raw = (kind: string) => ({ kind, metadata: { name: 'web', namespace: 'ns', labels: sel }, spec: { selector: { matchLabels: sel }, replicas: 2, template: { spec: { containers: [] } } }, status: {} })
const describeOf = (pods: any[]) => ({ name: 'web', namespace: 'ns', selector: sel, conditions: [], events: [], replicas_status: { desired: 2, current: 2, ready: 2 }, owned_pods: pods })
const chatPods = () => ai.layers.filter((l) => l.source === 'WorkloadInfo').flatMap((l) => (l.data.pods?.map?.((p: any) => p.name) ?? []))
const keyOf = (qc: QueryClient, name: string) => qc.getQueryCache().getAll().map((q) => q.queryKey as any[]).find((k) => k[0] === name)!

describe('a workload window whose pods were refused', () => {
  const open = async () => {
    const qc = client()
    await put(qc, ['workload-describe', 'StatefulSet', 'ns', 'web'], describeOf([pod('web-0')]))
    const el = createElement(WorkloadInfo as any, { kind: 'StatefulSet', name: 'web', namespace: 'ns', rawJson: raw('StatefulSet') })
    draw(qc, el)
    return { qc, el }
  }
  const noPods = (qc: QueryClient, el: any) => {
    expect(draw(qc, el)).not.toContain('web-0')
    expect(chatPods()).not.toContain('web-0')
  }

  it('control: pods in the describe show while no pod read has failed', async () => {
    const { qc, el } = await open()
    expect(draw(qc, el)).toContain('web-0')
  })

  it('a 502 after the 403 of the same read does not bring the describe pods back', async () => {
    const { qc, el } = await open()
    const page = keyOf(qc, 'drawer-pods')
    await put(qc, page, 403); noPods(qc, el)
    await put(qc, page, 502); noPods(qc, el)
  })

  it('a 403 of the page read stays while the whole read is on its way and after it fails with 502', async () => {
    const { qc, el } = await open()
    await put(qc, keyOf(qc, 'drawer-pods'), 403)
    noPods(qc, el)
    await put(qc, keyOf(qc, 'owned-watched-pods'), 502); noPods(qc, el)
  })
})

describe('other windows', () => {
  const va = { name: 'va', rawJson: { pv_name: 'pv1', persistent_volume_name: 'pv1', source: { persistentVolumeName: 'pv1' }, spec: { source: { persistentVolumeName: 'pv1' } } } }
  const nodeDescribe = { name: 'n1', conditions: [], addresses: [], system_info: {} }
  const notes = () => ai.layers.filter((l) => l.source === 'ListReadFailure').map((l) => l.data)

  it('VolumeAttachment: a claim described without its pods says why, not Loading... for good', async () => {
    const qc = client()
    await put(qc, ['va-chain-pv', 'pv1'], { bound_claim: { name: 'c', namespace: 'ns' } })
    await put(qc, ['va-chain-pvc', 'ns', 'c'], { name: 'c', namespace: 'ns', used_by_pods_error: 'pods is forbidden: cannot list' })
    const html = drawHtml(qc, createElement(VolumeAttachmentDetail as any, va))
    const t = text(html)
    const chain = t.slice(t.indexOf('Bound chain'), t.indexOf('Events'))
    expect(html.slice(html.indexOf('Bound chain'), html.indexOf('Events'))).not.toContain('data-testid="section-loading"')
    expect(chain).toContain('Could not read the list: pods is forbidden: cannot list')
    expect(chain).not.toContain('No pod currently mounts')
    expect(notes().map((n) => n.reason)).toContain('pods is forbidden: cannot list')
  })

  it('PersistentVolume: why its claim and pods were not read is said in the screen\'s language', async () => {
    const qc = client()
    const outside = 'the claim is in a namespace outside yours'
    await put(qc, ['pv-describe', 'pv1'], { name: 'pv1', events: [], bound_claim_error: outside, used_by_pods_error: outside })
    await i18n.changeLanguage('ko')
    try {
      const t = draw(qc, createElement(PVDetail, { name: 'pv1' }))
      expect(t).not.toContain(outside)
      expect(t).toContain('권한 밖의 Namespace')
    } finally {
      await i18n.changeLanguage('en')
    }
    expect(draw(qc, createElement(PVDetail, { name: 'pv1' }))).toContain(outside)
  })

  it('CronJob: a failed read of its Jobs says why where the Jobs would be, to the screen and the chat', async () => {
    const qc = client()
    await put(qc, ['workload-describe', 'CronJob', 'ns', 'nightly'], { name: 'nightly', namespace: 'ns', conditions: [], events: [], owned_pods: [] })
    await put(qc, ['cronjob-owned-jobs', 'ns', 'nightly'], 502)
    const t = draw(qc, createElement(WorkloadInfo as any, { kind: 'CronJob', name: 'nightly', namespace: 'ns', rawJson: raw('CronJob') }))
    expect(t).toContain('Could not read the list: said 502')
    expect(notes().map((n) => n.list)).toContain('Jobs')
  })

  it('CronJob: the live Jobs read answering none is not contradicted by a failed fallback read', async () => {
    const qc = client()
    await put(qc, ['workload-describe', 'CronJob', 'ns', 'nightly'], { name: 'nightly', namespace: 'ns', conditions: [], events: [], owned_pods: [] })
    await put(qc, ['owned-watched-jobs', 'ns', 'nightly'], [])
    await put(qc, ['cronjob-owned-jobs', 'ns', 'nightly'], 502)
    const t = draw(qc, createElement(WorkloadInfo as any, { kind: 'CronJob', name: 'nightly', namespace: 'ns', rawJson: raw('CronJob') }))
    expect(t).not.toContain('Could not read the list')
    expect(notes().map((n) => n.list)).not.toContain('Jobs')
  })

  it('VolumeAttachment: the claim answering with its pods (none) still says none', async () => {
    const qc = client()
    await put(qc, ['va-chain-pv', 'pv1'], { bound_claim: { name: 'c', namespace: 'ns' } })
    await put(qc, ['va-chain-pvc', 'ns', 'c'], { used_by_pods: [] })
    expect(draw(qc, createElement(VolumeAttachmentDetail as any, va))).toContain('No pod currently mounts this PVC.')
  })

  it('Node: a failure behind pods held reaches the chat, and pods not read are no 0 not running', async () => {
    const held = client()
    await put(held, ['cluster', 'nodes', 'describe', 'n1'], nodeDescribe)
    await put(held, ['cluster', 'nodes', 'pods', 'n1'], [pod('web-0')])
    await put(held, ['cluster', 'nodes', 'pods', 'n1'], 502)
    draw(held, createElement(NodeInfo as any, { name: 'n1' }))
    const layer = ai.layers.filter((l) => l.source === 'NodeInfo').pop()
    expect(layer.data.pods_error).toContain('said 502')
    const unread = client()
    await put(unread, ['cluster', 'nodes', 'describe', 'n1'], nodeDescribe)
    await put(unread, ['cluster', 'nodes', 'pods', 'n1'], 403)
    draw(unread, createElement(NodeInfo as any, { name: 'n1' }))
    const refused = ai.layers.filter((l) => l.source === 'NodeInfo').pop()
    expect(refused.data.pods_total).toBeNull()
    expect(refused.data.pods_not_running).toBeNull()
  })

  it('Node: a namespace-limited grant is said above the pods, so no rows is not an empty node, and the chat has it', async () => {
    const qc = client()
    await put(qc, ['cluster', 'nodes', 'describe', 'n1'], { ...nodeDescribe, allocated_resources: [], allocated_scope: ['team-a'] })
    await put(qc, ['cluster', 'nodes', 'pods', 'n1'], [])
    expect(draw(qc, createElement(NodeInfo as any, { name: 'n1' }))).toContain('Counts only the pods in your namespaces (team-a).')
    expect(ai.layers.filter((l) => l.source === 'NodeInfo').pop().data.allocated.scope).toEqual(['team-a'])
    await put(qc, ['cluster', 'nodes', 'describe', 'n1'], nodeDescribe)
    expect(draw(qc, createElement(NodeInfo as any, { name: 'n1' }))).not.toContain('Counts only the pods')
  })

  it('StorageClass: volumes not listed are said as not counted, not shown as a class nothing uses, and the chat has it', async () => {
    const draw1 = async (answer: Record<string, unknown>) => {
      const qc = client()
      await put(qc, ['storageclass-describe', 'fast'], { name: 'fast', events: [], ...answer })
      return draw(qc, createElement(StorageClassDetail, { name: 'fast' }))
    }
    expect(await draw1({ usage_error: 'persistentvolumes is forbidden' })).toContain('Could not count the volumes and claims of this StorageClass: persistentvolumes is forbidden')
    expect(ai.layers.filter((l) => l.source === 'StorageClassInfo').pop().data.usage_error).toBe('persistentvolumes is forbidden')
    expect(await draw1({ usage_error: 'persistentvolumes is forbidden' })).toContain('Bound PVs / Total PVs —')
    expect(await draw1({ usage: { pv_count: 0, pv_bound_count: 0, pvc_count: 0, pvc_bound_count: 0 } })).toContain('Bound PVs / Total PVs -')
    // the volumes were counted and there are none: not the dash of a failed read
    expect(await draw1({ usage_error: 'persistentvolumeclaims is forbidden', usage: { pv_count: 0, pv_bound_count: 0, pvc_count: 0, pvc_bound_count: 0 } })).toContain('Bound PVs / Total PVs -')
    // an answer without the field (an older server) stays as it was
    expect(await draw1({})).not.toContain('Could not count')
  })

  // the same read the screen makes once a drain has an id: the key holds the drainId
  const drainRead = (qc: QueryClient) => {
    const Probe = () => { const r = useDrainStatusRead('n1', 'd1'); return createElement('p', null, r.readError ? failureText(r.readError) : 'no failure') }
    return draw(qc, createElement(Probe))
  }
  const drainKey = ['cluster', 'nodes', 'drain-status', 'd1']

  it('Node: a drain status read that failed is said in the drain status, not left as a drain going', async () => {
    const qc = client()
    await put(qc, ['cluster', 'nodes', 'describe', 'n1'], nodeDescribe)
    await put(qc, drainKey, 502)
    expect(drainRead(qc)).toContain('said 502')
  })

  it('Node: a drain status that answered after a failure says no failure', async () => {
    const qc = client()
    await put(qc, drainKey, 502)
    await new Promise((r) => setTimeout(r, 5))
    await put(qc, drainKey, { status: 'draining' })
    expect(drainRead(qc)).toContain('no failure')
  })

  it('Node: metrics that were refused or failed say so, only a metrics-server that is not served says "not installed"', async () => {
    for (const status of [403, 502]) {
      const qc = client()
      await put(qc, ['cluster', 'nodes', 'describe', 'n1'], nodeDescribe)
      await put(qc, ['cluster', 'node-metrics'], status)
      const t = draw(qc, createElement(NodeInfo as any, { name: 'n1' }))
      expect(t, `status ${status}`).toContain(`said ${status}`)
      expect(t).not.toContain('CPU usage No metrics')
    }
    const none = client()
    await put(none, ['cluster', 'nodes', 'describe', 'n1'], nodeDescribe)
    await put(none, ['cluster', 'node-metrics'], [])
    expect(draw(none, createElement(NodeInfo as any, { name: 'n1' }))).toContain('CPU usage No metrics')
  })

  it('Namespace: pods not read are no 0 not running in the chat', async () => {
    const qc = client()
    await put(qc, ['namespace-describe', 'ns'], { name: 'ns', status: 'Active' })
    await put(qc, ['namespace-pods', 'ns'], 403)
    draw(qc, createElement(NamespaceInfo as any, { name: 'ns' }))
    const layer = ai.layers.filter((l) => l.source === 'NamespaceInfo').pop()
    expect(layer.data.pods_total).toBeNull()
    expect(layer.data.pods_not_running).toBeNull()
  })

  it('NetworkPolicies: the check button is off when the section was refused, on when it answered', async () => {
    const refused = client()
    await put(refused, ['cluster', 'networkpolicies', 'effective', 'ns', 'Pod', 'web-1'], 403)
    const html = drawHtml(refused, createElement(NetworkPolicies, { kind: 'Pod', namespace: 'ns', name: 'web-1' }))
    expect(html).toMatch(/disabled=""[^>]*data-testid="netpol-check-open"|data-testid="netpol-check-open"[^>]*disabled=""/)
    const failed = client()
    await put(failed, ['cluster', 'networkpolicies', 'effective', 'ns', 'Pod', 'web-1'], 502)
    expect(drawHtml(failed, createElement(NetworkPolicies, { kind: 'Pod', namespace: 'ns', name: 'web-1' }))).not.toMatch(/disabled=""/)
  })
})

// Events a describe could not read (events_error, or the node events' 503) are told to the floating chat as not read, with
// why, and never as none.
describe('events that were not read', () => {
  const why = 'reading the events took too long; open this again in a moment'
  const layerOf = (source: string) => ai.layers.filter((l) => l.source === source).pop()
  const unread = (layer: any, counted = true) => {
    if (counted) {
      expect(layer.summary).toContain('events ?')
      expect(layer.summary).not.toContain('events 0')
    }
    expect(layer.data).not.toHaveProperty('recent_events')
    expect(layer.data.events_error).toContain(why)
  }
  const none = (layer: any) => {
    expect(layer.summary).toContain('events 0')
    expect(layer.data.recent_events).toEqual([])
    expect(layer.data).not.toHaveProperty('events_error')
  }

  it.each([
    ['NamespaceInfo', ['namespace-describe', 'ns'], () => createElement(NamespaceInfo as any, { name: 'ns' })],
    ['PodInfo', ['pod-describe', 'ns', 'p'], () => createElement(PodInfo as any, { name: 'p', namespace: 'ns' })],
  ])('%s: unread is not 0, and 0 is 0', async (source, key, el) => {
    const qc = client()
    await put(qc, key, { name: 'x', events_error: why })
    draw(qc, el())
    unread(layerOf(source))
    const quiet = client()
    await put(quiet, key, { name: 'x', events: [] })
    draw(quiet, el())
    none(layerOf(source))
  })

  it('NodeInfo: unread is not 0, and 0 is 0', async () => {
    const qc = client()
    await qc.fetchQuery({ queryKey: ['cluster', 'nodes', 'events', 'n1'], retry: false, queryFn: async () => { throw Object.assign(new Error('HTTP 503'), { response: { status: 503, data: { detail: why } } }) } }).catch(() => null)
    draw(qc, createElement(NodeInfo as any, { name: 'n1' }))
    unread(layerOf('NodeInfo'))
    const quiet = client()
    await put(quiet, ['cluster', 'nodes', 'events', 'n1'], [])
    draw(quiet, createElement(NodeInfo as any, { name: 'n1' }))
    none(layerOf('NodeInfo'))
  })

  it('WorkloadInfo: unread is no empty list', async () => {
    const qc = client()
    await put(qc, ['workload-describe', 'StatefulSet', 'ns', 'web'], { ...describeOf([]), events: undefined, events_error: why })
    draw(qc, createElement(WorkloadInfo as any, { kind: 'StatefulSet', name: 'web', namespace: 'ns', rawJson: raw('StatefulSet') }))
    unread(layerOf('WorkloadInfo'), false)
  })

  it('NodeInfo: a 503 of the events is not asked again by itself, another failure once more', () => {
    const qc = client()
    draw(qc, createElement(NodeInfo as any, { name: 'n1' }))
    const retry = qc.getQueryCache().find({ queryKey: ['cluster', 'nodes', 'events', 'n1'] })!.options.retry as (n: number, e: unknown) => boolean
    expect(retry(0, http(503))).toBe(false)
    expect(retry(0, http(502))).toBe(true)
    expect(retry(1, http(502))).toBe(false)
  })
})

// Beside windows that read pods of their own (the connection check's pickers, an alert's Job pods) say the read is theirs:
// `ofWindow` (4th argument of getPods) keeps their refusal and failure out of the Pods list's.
describe('reads of pods beside a window', () => {
  it.each([
    ['components/resource-detail/NetworkPolicyCheckModal.tsx', /api\.getPods\(namespace, undefined, false, true\)/],
    ['modules/dashboards/alerts/enrich/useEnrich.ts', /api\.getPods\(jt!\.namespace, `job-name=\$\{jt!\.job\}`, false, true\)/],
  ])('%s reads the pods as a window of its own', (file, call) => {
    expect(readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')).toMatch(call)
  })
})

beforeEach(() => { ai.layers = [] })
