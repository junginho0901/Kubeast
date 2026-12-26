import { describe, expect, it } from 'vitest'
import en from '../locales/en.json'
import ko from '../locales/ko.json'
import { toldOf, appMapView } from '../appMap/appMap'
import type { CallsAnswer } from './consoleReads'
import { graphShown, mergedByName } from './nodeGraph'

const UNSCOPED = 'the metric has no namespace dimension: services are placed by name, and a service of the same name in another namespace counts here (matched_by ends in _unscoped)'
const edge = { from: { id: 'Deployment/shop/web', namespace: 'shop', kind: 'Deployment', name: 'web' }, to: { id: 'Deployment/shop/api', namespace: 'shop', kind: 'Deployment', name: 'api' }, sources: ['traces'], requests: 1 }
const calls = (over: Partial<CallsAnswer> = {}): CallsAnswer => ({ available: true, sources: [{ source: 'traces', read: true, detail: UNSCOPED }], paths: [], suspects: [], edges: [edge], edges_total: 1, ...over })

describe('calls placed by name, with no namespace in the metric', () => {
  it('is said only when such a source was read and a call is drawn', () => {
    expect(mergedByName(calls())).toBe(true)
    expect(mergedByName(calls({ sources: [{ source: 'traces', read: true }] }))).toBe(false)
    expect(mergedByName(calls({ edges: [] }))).toBe(false)
    expect(mergedByName(calls({ sources: [{ source: 'traces', read: false, reason: 'failed', detail: UNSCOPED }] }))).toBe(false)
  })

  it('is told to the AI by the Service map and the App map', () => {
    const shown = graphShown({ askable: true, namespace: 'shop', calls: calls(), layout: undefined, active: true, loading: false, error: null })
    expect(shown.graph_merged_by_name).toBe(true)
    const app = { graph: { app: {}, pods: [] }, callers: { peers: [], failing: 0 }, callees: { peers: [], failing: 0 }, calls: calls() } as unknown as ReturnType<typeof appMapView>
    expect(toldOf(app).merged_by_name).toBe(true)
  })

  it('has its sentence in both languages', () => {
    const said = (l: unknown) => (l as { dashboards: { lists: { graph: { mergedByName?: string } } } }).dashboards.lists.graph.mergedByName
    expect(said(en)).toBeTruthy()
    expect(said(ko)).toBeTruthy()
  })
})
