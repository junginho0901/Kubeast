import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

vi.hoisted(() => { const w = ((globalThis as any).window ??= new EventTarget()); (w as any).location ??= { search: '', pathname: '/' } })
const ai = vi.hoisted(() => ({ layers: [] as any[] }))
const watches = vi.hoisted(() => ({ asked: [] as any[] }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (s: any) => { if (s) ai.layers.push(s) } }))
vi.mock('@/services/useKubeWatchList', async (o) => ({ ...(await o() as any), useKubeWatchList: (w: any) => { watches.asked.push(w) } }))
vi.mock('@/components/resource-detail/useDrawerFollowsObject', () => ({ useDrawerFollowsObject: () => {} }))
import i18n from '@/i18n'
import { PageContextProvider } from '@/components/PageContextProvider'
import { appQueryClient } from '@/services/refusedDown'
import { dropClusterQueries } from '@/utils/clusterQueryScope'
import { EventsSection } from '@/components/resource-detail/DetailCommon'
import GenericInfo from '@/components/resource-detail/GenericInfo'
import LeaseInfo from '@/components/resource-detail/LeaseInfo'
import NamespaceInfo from '@/components/resource-detail/NamespaceInfo'
import NodeInfo from '@/components/resource-detail/NodeInfo'
import PodInfo from '@/components/resource-detail/PodInfo'
import WorkloadInfo from '@/components/resource-detail/WorkloadInfo'
import { applyEventFrame, drawerEventSelector } from '@/components/resource-detail/useDrawerFollowsEvents'
import { diagnosePod, diagnosisLayer } from '@/components/resource-detail/diagnosis/diagnose'
import { PodDescribeTab } from '@/pages/cluster-view/PodDescribeTab'
import { podWindowLayer } from '@/pages/cluster-view/podWindowLayer'
import { applyNetworkPolicyToDrawer } from '@/pages/network/networkpolicies/networkPolicyWatchNormalize'

// Events a drawer already shows stay when the next read of the same object could not read them in time, and are said to be
// the ones read before; a refusal, another object, another cluster or another person keeps none.

const why = 'reading the events took too long; open this again in a moment'
const forbidden = 'events is forbidden: User "u" cannot list resource "events" in API group "" in the namespace "ns"'
const note = 'Could not read the events again'
const ev = { type: 'Warning', reason: 'BackOff', message: 'restarting it', count: 2, first_timestamp: '2026-01-01T00:00:00Z', source: 'kubelet' }
const KEY = ['pod-describe', 'ns', 'p']
const answer = (extra: object) => ({ name: 'p', namespace: 'ns', uid: 'u1', status: 'Running', ...extra })
const read = async (qc: QueryClient, what: unknown, key: unknown[] = KEY) => {
  await qc.fetchQuery({ queryKey: key, queryFn: async () => { if (what instanceof Error) throw what; return structuredClone(what) }, staleTime: 0, retry: false }).catch(() => null)
  return qc.getQueryData(key) as any
}
const http = (s: number, detail: string) => Object.assign(new Error('HTTP ' + s), { response: { status: s, data: { detail } } })
const text = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
const draw = (qc: QueryClient, el: any) => { ai.layers = []; watches.asked = []; return text(renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(PageContextProvider, null, el))))) }
const layerOf = (source: string) => ai.layers.filter((l) => l.source === source).pop()

describe('the answer of a read that could not read the events', () => {
  const held = async (first: object, key = KEY) => { const qc = appQueryClient(); await read(qc, answer(first), key); return qc }

  it('keeps the events held, with the rest of the new answer and why', async () => {
    const qc = await held({ events: [ev] })
    const next = await read(qc, answer({ status: 'Failed', events_error: why }))
    expect(next).toEqual(answer({ status: 'Failed', events_error: why, events: [ev] }))
    expect(await read(qc, answer({ status: 'Failed', events_error: why }))).toBe(next)
  })

  it('takes the events of the next read that has them, and drops the reason', async () => {
    const qc = await held({ events: [ev] })
    await read(qc, answer({ events_error: why }))
    expect(await read(qc, answer({ events: [] }))).toEqual(answer({ events: [] }))
  })

  it('keeps a list of none as none', async () => {
    const qc = await held({ events: [] })
    expect((await read(qc, answer({ events_error: why }))).events).toEqual([])
  })

  it('has only the reason when no events were read before', async () => {
    const qc = appQueryClient()
    expect((await read(qc, answer({ events_error: why }))).events).toBeUndefined()
    expect((await read(qc, answer({ events_error: why }))).events).toBeUndefined()
  })

  it('keeps the references of equal parts of any answer, as TanStack Query does', async () => {
    const qc = appQueryClient()
    const rows = [{ name: 'a' }, { name: 'b' }]
    const first = await read(qc, rows, ['pods', 'ns'])
    expect(await read(qc, rows, ['pods', 'ns'])).toBe(first)
    expect((await read(qc, [{ name: 'a' }, { name: 'c' }], ['pods', 'ns']))[0]).toBe(first[0])
  })

  it.each([forbidden, 'Unauthorized', 'events could not be listed: Forbidden', 'the server has asked for the client to provide credentials (get events)'])('keeps nothing after a refusal: %s', async (reason) => {
    const qc = await held({ events: [ev] })
    expect((await read(qc, answer({ events_error: reason }))).events).toBeUndefined()
    expect((await read(qc, answer({ events_error: why }))).events).toBeUndefined()
  })

  it('keeps nothing of an object made again under the same name', async () => {
    const qc = await held({ events: [ev] })
    expect((await read(qc, answer({ uid: 'u2', events_error: why }))).events).toBeUndefined()
  })

  it('keeps nothing of the old object when a watch frame brought the new uid first', async () => {
    const qc = await held({ events: [ev] })
    qc.setQueryData(KEY, { ...(qc.getQueryData(KEY) as object), uid: 'u2' })
    expect((await read(qc, answer({ uid: 'u2', events_error: why }))).events).toBeUndefined()
  })

  it('tells an object without a uid in its answer by when it was created', async () => {
    const at = (created_at: string, extra: object) => ({ name: 'i', created_at, ...extra })
    const qc = appQueryClient()
    await read(qc, at('2026-01-01T00:00:00Z', { events: [ev] }))
    expect((await read(qc, at('2026-01-01T00:00:00Z', { events_error: why }))).events).toEqual([ev])
    expect((await read(qc, at('2026-01-02T00:00:00Z', { events_error: why }))).events).toBeUndefined()
    const bare = appQueryClient()
    await read(bare, { name: 'i', events: [ev] })
    expect((await read(bare, { name: 'i', events_error: why })).events).toBeUndefined()
  })

  it('keeps nothing of another object, after a cluster switch or after a sign-out', async () => {
    const qc = await held({ events: [ev] })
    expect((await read(qc, answer({ events_error: why }), ['pod-describe', 'ns', 'other'])).events).toBeUndefined()
    dropClusterQueries(qc)
    expect((await read(qc, answer({ events_error: why }))).events).toBeUndefined()
    const again = await held({ events: [ev] })
    again.clear()
    expect((await read(again, answer({ events_error: why }))).events).toBeUndefined()
  })

  it('goes on taking the frames of the events watch, without a second row', async () => {
    const qc = await held({ events: [ev] })
    const kept = await read(qc, answer({ events_error: why }))
    const next = applyEventFrame(kept, { type: 'MODIFIED', object: { ...ev, count: 3 } })
    expect(next.events).toHaveLength(1)
    expect(next.events_error).toBe(why)
  })
})

describe('a NetworkPolicy made again under an open drawer', () => {
  const t1 = '2026-01-01T00:00:00Z'
  const t2 = '2026-01-02T00:00:00Z'
  const old = { ...ev, reason: 'Old', last_timestamp: t1 }
  // its writer's clock is behind the API server's: seen last before the new policy was made
  const made = { ...ev, reason: 'New', first_timestamp: t1, last_timestamp: '2026-01-01T23:59:58Z' }
  const key = ['networkpolicy-describe', 'ns', 'web']
  const row = (uid: string) => ({ type: 'ADDED', object: { name: 'web', namespace: 'ns', uid, pod_selector: {}, policy_types: [], ingress: [], egress: [], created_at: uid === 'u1' ? t1 : t2 } })
  const open = async (extra: object = {}) => {
    const qc = appQueryClient()
    await read(qc, { name: 'web', namespace: 'ns', uid: 'u1', created_at: t1, events: [old] }, key)
    if (Object.keys(extra).length) await read(qc, { name: 'web', namespace: 'ns', uid: 'u1', created_at: t1, ...extra }, key)
    const policy = (uid: string) => qc.setQueryData(key, (held) => applyNetworkPolicyToDrawer(held, row(uid), 'web'))
    const event = (object: object) => qc.setQueryData(key, (held) => applyEventFrame(held, { type: 'ADDED', object }))
    const data = () => qc.getQueryData(key) as any
    const reasons = () => data().events?.map((e: any) => e.reason)
    return { qc, policy, event, data, reasons }
  }

  it('shows the events of the new object, whatever time they say, and none of the old one\'s', async () => {
    const { qc, policy, event, reasons, data } = await open()
    policy('u2')
    expect(reasons()).toEqual([])
    expect(data().uid).toBe('u2')
    event(made)
    expect(reasons()).toEqual(['New'])
    await read(qc, { name: 'web', namespace: 'ns', uid: 'u2', created_at: t2, events_error: why }, key)
    expect(reasons()).toEqual(['New'])
  })

  it('does not say there are none when the old object\'s could not be read', async () => {
    const { policy, data } = await open({ events_error: why })
    policy('u2')
    expect(data().events).toBeUndefined()
    expect(data().events_error).toBe(why)
    const html = renderToStaticMarkup(createElement(EventsSection, { events: data().events, error: data().events_error }))
    expect(html).toContain(why)
    expect(html).not.toContain('None')
  })

  it('leaves the events of the same object', async () => {
    const { policy, reasons } = await open()
    policy('u1')
    expect(reasons()).toEqual(['Old'])
  })

  it('follows a watched object\'s uid, also one given as the API object', () => {
    const answer = applyNetworkPolicyToDrawer(undefined, { type: 'ADDED', object: { metadata: { name: 'web', namespace: 'ns', uid: 'u9' }, spec: {} } }, 'web') as any
    expect(answer.uid).toBe('u9')
    expect(drawerEventSelector('NetworkPolicy', 'web', answer.uid)).toContain('involvedObject.uid=u9')
  })
})

describe('whether a reason is a refusal, as the server says', () => {
  const after = async (extra: object) => {
    const qc = appQueryClient()
    await read(qc, answer({ events: [ev] }))
    return (await read(qc, answer(extra))).events
  }

  it('keeps nothing after a refusal in any words', async () => {
    expect(await after({ events_error: 'unknown (get events)', events_refused: true })).toBeUndefined()
  })

  it('keeps the events when the server says it was no refusal', async () => {
    expect(await after({ events_error: 'the proxy said: unauthorized upstream', events_refused: false })).toEqual([ev])
  })

  it('reads the words of a server that does not say', async () => {
    expect(await after({ events_error: forbidden })).toBeUndefined()
    expect(await after({ events_error: why })).toEqual([ev])
  })
})

describe('the drawer with events kept', () => {
  const stale = async (key: unknown[], extra: object = {}) => {
    const qc = appQueryClient()
    await read(qc, { name: 'p', uid: 'u1', events: [ev], ...extra }, key)
    await read(qc, { name: 'p', uid: 'u1', events_error: why, ...extra }, key)
    return qc
  }

  it('the Events section shows them with why they were not read again', () => {
    const shown = draw(appQueryClient(), createElement(EventsSection, { events: [ev], error: why }))
    expect(shown).toContain(`${note}: ${why}. Showing the events read before.`)
    expect(shown).toContain('restarting it')
    expect(draw(appQueryClient(), createElement(EventsSection, { events: [], error: why }))).toContain(note)
    expect(draw(appQueryClient(), createElement(EventsSection, { events: [ev] }))).not.toContain(note)
  })

  it('says it in Korean', async () => {
    await i18n.changeLanguage('ko')
    try {
      expect(draw(appQueryClient(), createElement(EventsSection, { events: [ev], error: why }))).toContain('이벤트를 새로 읽지 못했습니다')
    } finally {
      await i18n.changeLanguage('en')
    }
  })

  const marked = (layer: any, counted: boolean) => {
    if (counted) expect(layer.summary).toContain('events 1 (read before)')
    expect(layer.data.events_note).toContain(note)
    expect(layer.data.events_error).toBe(why)
  }

  it.each([
    ['NamespaceInfo', ['namespace-describe', 'p'], () => createElement(NamespaceInfo as any, { name: 'p' }), true],
    ['PodInfo', KEY, () => createElement(PodInfo as any, { name: 'p', namespace: 'ns' }), true],
    ['WorkloadInfo', ['workload-describe', 'StatefulSet', 'ns', 'web'], () => createElement(WorkloadInfo as any, { kind: 'StatefulSet', name: 'web', namespace: 'ns', rawJson: { metadata: {}, spec: {}, status: {} } }), false],
    ['LeaseInfo', ['lease-describe', 'ns', 'p'], () => createElement(LeaseInfo as any, { name: 'p', namespace: 'ns' }), false],
  ])('%s tells the floating chat they are the ones read before, and keeps its watch', async (source, key, el, counted) => {
    const shown = draw(await stale(key as unknown[]), el())
    expect(shown).toContain(note)
    marked(layerOf(source), counted)
    if (source !== 'LeaseInfo') expect(watches.asked.filter((w) => String(w.path).endsWith('/events')).map((w) => w.enabled)).toContain(true)
    const fresh = appQueryClient()
    await read(fresh, { name: 'p', uid: 'u1', events: [ev] }, key as unknown[])
    expect(draw(fresh, el())).not.toContain(note)
    expect(layerOf(source).data).not.toHaveProperty('events_note')
    expect(layerOf(source).summary).not.toContain('read before')
  })

  const EVENTS = ['cluster', 'nodes', 'events', 'n1']
  const node = async (uid: string, qc: QueryClient) => read(qc, { name: 'n1', uid, conditions: [], addresses: [], system_info: {} }, ['cluster', 'nodes', 'describe', 'n1'])
  const nodeHeld = async (failure: Error) => {
    const qc = appQueryClient()
    await node('n-1', qc)
    await read(qc, [ev], EVENTS)
    draw(qc, createElement(NodeInfo as any, { name: 'n1' }))
    await read(qc, failure, EVENTS)
    return qc
  }

  it('NodeInfo: a 503 leaves the events, said to be the ones read before', async () => {
    const qc = await nodeHeld(http(503, why))
    const shown = draw(qc, createElement(NodeInfo as any, { name: 'n1' }))
    expect(shown).toContain(note)
    expect(shown).toContain('restarting it')
    marked(layerOf('NodeInfo'), true)
  })

  it('NodeInfo: a 403 leaves none', async () => {
    const qc = await nodeHeld(http(403, forbidden))
    const shown = draw(qc, createElement(NodeInfo as any, { name: 'n1' }))
    expect(shown).not.toContain('restarting it')
    expect(layerOf('NodeInfo').data).not.toHaveProperty('recent_events')
    expect(layerOf('NodeInfo').data).not.toHaveProperty('events_note')
  })

  it('NodeInfo: a Node made again under the same name keeps none of the old events', async () => {
    const qc = await nodeHeld(http(503, why))
    await node('n-2', qc)
    const shown = draw(qc, createElement(NodeInfo as any, { name: 'n1' }))
    expect(shown).not.toContain('restarting it')
    expect(shown).toContain(why)
    expect(layerOf('NodeInfo').data).not.toHaveProperty('recent_events')
    expect(layerOf('NodeInfo').summary).toContain('events ?')
  })

  it('the Pod findings say their events are from before', () => {
    const now = Date.now()
    const lines = (d: object) => diagnosisLayer(diagnosePod(d, { now }))
    expect(JSON.stringify(lines({ events: [ev], events_error: why }))).toContain(`${note}: ${why}`)
    expect(JSON.stringify(lines({ events_error: why }))).toContain(`Could not read the events: ${why}`)
  })

  it('the drawer of another kind says nothing of its events for a later read that failed as a whole', async () => {
    const qc = appQueryClient()
    const key = ['generic-describe', 'Widget', 'ns', 'w', 'example.com']
    await read(qc, { name: 'w', events: [ev] }, key)
    await read(qc, http(502, 'bad gateway'), key)
    expect(draw(qc, createElement(GenericInfo, { name: 'w', namespace: 'ns', kind: 'Widget', apiVersion: 'example.com/v1' }))).not.toContain(note)
  })

  it('the Cluster View pod window tells the floating chat its events are the ones read before', () => {
    const pod = { name: 'p', namespace: 'ns', containersKnown: false } as any
    const said = (describe: object) => podWindowLayer(pod, 'describe', { describe, reading: false }).data as Record<string, unknown>
    expect(said({ events: [ev], events_error: why }).events_note).toContain(note)
    expect(said({ events: [ev] })).not.toHaveProperty('events_note')
    expect(said({ events_error: why })).not.toHaveProperty('events_note')
  })

  it('the Cluster View pod window says why beside the events it keeps', () => {
    const tr = (key: string, fallback: string, options?: any) => String(i18n.t(key, { defaultValue: fallback, ...options }))
    const data = { name: 'p', namespace: 'ns', containers: [], events: [ev], events_error: why }
    const shown = draw(appQueryClient(), createElement(PodDescribeTab as any, { data, emptyValue: '-', tr }))
    expect(shown).toContain(note)
    expect(shown).toContain('restarting it')
  })
})
