import { describe, expect, it } from 'vitest'
import type { ClusterFeatures, PrometheusStatus, StoreFeature } from '@/services/api/types'
import { obsMenuSwitches } from './obsMenu'
import { OBS_SOURCE_IDS, cardinalityOffered, obsSourcesOf, signalOfStore, storeAvailable, type ObsInput, type ObsSourceId, type Presence } from './obsSources'

const C = 'c1'
const all = () => true
const none = () => false

function input(over: Partial<ObsInput> = {}): ObsInput {
  return { cluster: C, features: undefined, prometheus: undefined, permissionsReady: true, can: all, ...over }
}

const feat = (f: Partial<ClusterFeatures> = {}): ClusterFeatures => ({ prometheus: { enabled: true }, ...f })
const up: PrometheusStatus = { available: true }
const down: PrometheusStatus = { available: false, source: 'none' }

// For each source: an input that has it, one that has not, one that cannot say.
const cases: Record<ObsSourceId, { on: ObsInput; off: ObsInput; unknown: ObsInput }> = {
  prometheus: {
    on: input({ features: feat(), prometheus: up }),
    off: input({ features: feat(), prometheus: down }),
    unknown: input({ features: feat(), prometheus: undefined }),
  },
  loki: {
    on: input({ features: feat({ logSearch: { enabled: true, clusters: [C] } }) }),
    off: input({ features: feat({ logSearch: { enabled: true, clusters: ['other'] } }) }),
    unknown: input({ features: undefined }),
  },
  victorialogs: {
    on: input({ features: feat({ logSearch: { enabled: true, clusters: [C], backend: 'victorialogs' } }) }),
    off: input({ features: feat({ logSearch: { enabled: true, clusters: [C] } }) }),
    unknown: input({ features: undefined, featuresFailed: true }),
  },
  tempo: {
    on: input({ features: feat({ traceStore: { enabled: true, clusters: [C] } }) }),
    off: input({ features: feat() }),
    unknown: input({ features: undefined }),
  },
  jaeger: {
    on: input({ features: feat({ traceStore: { enabled: true, clusters: [C], backend: 'jaeger' } }) }),
    off: input({ features: feat({ traceStore: { enabled: true, clusters: [C] } }) }),
    unknown: input({ features: undefined }),
  },
  victoriatraces: {
    on: input({ features: feat({ traceStore: { enabled: true, clusters: [C], backend: 'victoriatraces' } }) }),
    off: input({ features: feat({ traceStore: { enabled: false, clusters: [C] } }) }),
    unknown: input({ features: undefined }),
  },
  pyroscope: {
    on: input({ features: feat({ profileStore: { enabled: true, clusters: [C] } }) }),
    off: input({ features: feat() }),
    unknown: input({ features: undefined }),
  },
  parca: {
    on: input({ features: feat({ profileStore: { enabled: true, clusters: [C], stores: [{ name: 'p', kind: 'parca', default: true, shared: false, nodeGraph: false }] } }) }),
    off: input({ features: feat({ profileStore: { enabled: true, clusters: [C] } }) }),
    unknown: input({ features: undefined }),
  },
  ai: {
    on: input({ features: feat({ ai: { enabled: true } }) }),
    off: input({ features: feat({ ai: { enabled: false } }) }),
    unknown: input({ features: undefined }),
  },
  write: {
    on: input({ can: all }),
    off: input({ can: none }),
    unknown: input({ permissionsReady: false }),
  },
}

describe('obsSourcesOf: ten sources, on, off or unknown', () => {
  for (const id of OBS_SOURCE_IDS) {
    for (const want of ['on', 'off', 'unknown'] as Presence[]) {
      it(`${id} is ${want}`, () => {
        expect(obsSourcesOf(cases[id][want]).sources[id]).toBe(want)
      })
    }
  }

  it('has the profile kinds of the stores listed, and Pyroscope alone where none is', () => {
    const store = (name: string, kind: string) => ({ name, kind, default: false, shared: false, nodeGraph: false })
    const kinds = (stores?: StoreFeature[]) => obsSourcesOf(input({ features: feat({ profileStore: { enabled: true, clusters: [C], stores } }) })).profiles.stores
    expect(kinds()).toEqual(['pyroscope'])
    expect(kinds([store('a', 'parca')])).toEqual(['parca'])
    expect(kinds([store('a', 'parca'), store('b', 'pyroscope'), store('c', 'parca')])).toEqual(['pyroscope', 'parca'])
  })

  it('lists ten sources', () => {
    expect(OBS_SOURCE_IDS).toHaveLength(10)
    expect(Object.keys(obsSourcesOf(input()).sources).sort()).toEqual([...OBS_SOURCE_IDS].sort())
  })

  it('has a profile store only where the features name this cluster in profileStore', () => {
    expect(obsSourcesOf(input({ features: feat(), prometheus: up })).sources.pyroscope).toBe('off')
    expect(obsSourcesOf(input({ features: feat({ profileStore: { enabled: true, clusters: ['other'] } }) })).profiles.state).toBe('off')
    expect(obsSourcesOf(input({ features: feat({ profileStore: { enabled: false, clusters: [C] } }) })).profiles.state).toBe('off')
    expect(obsSourcesOf(input()).profiles).toEqual({ state: 'unknown', stores: [], readable: true, choices: [] })
    expect(obsSourcesOf(input({ features: feat({ profileStore: { enabled: true, clusters: [C] } }) })).profiles).toEqual({ state: 'on', stores: ['pyroscope'], readable: true, choices: [] })
  })
})

describe('obsSourcesOf: rules', () => {
  it('does not read the placeholder: no answer is unknown, never on', () => {
    const s = obsSourcesOf(input({ features: undefined }))
    expect(s.metrics.state).toBe('unknown')
    expect(s.any).toBe('unknown')
  })

  it('an install with Prometheus switched off needs no status read', () => {
    const s = obsSourcesOf(input({ features: { prometheus: { enabled: false } }, prometheus: undefined }))
    expect(s.metrics.state).toBe('off')
  })

  it('a status that could not be read leaves metrics unknown', () => {
    expect(obsSourcesOf(input({ features: feat(), prometheusFailed: true })).metrics.state).toBe('unknown')
  })

  it('keeps namespaceLimited beside a Prometheus that is there', () => {
    const s = obsSourcesOf(input({ features: { prometheus: { enabled: true, namespaceLimited: true } }, prometheus: up }))
    expect(s.metrics).toEqual({ state: 'on', namespaceLimited: true, shared: false, choices: [] })
  })

  it('names the stores of a signal as a list and tells which can run TraceQL metrics', () => {
    const t = obsSourcesOf(input({ features: feat({ traceStore: { enabled: true, clusters: [C], backend: 'jaeger' } }) })).traces
    expect(t.stores).toEqual(['jaeger'])
    expect(t.metricsQuery).toBe(false)
    expect(obsSourcesOf(input({ features: feat({ traceStore: { enabled: true, clusters: [C] } }) })).traces.metricsQuery).toBe(true)
  })

  it('any is on with one signal, off only when all answered off', () => {
    expect(obsSourcesOf(input({ features: feat({ logSearch: { enabled: true, clusters: [C] } }), prometheus: down })).any).toBe('on')
    expect(obsSourcesOf(input({ features: feat(), prometheus: down })).any).toBe('off')
    expect(obsSourcesOf(input({ features: feat() })).any).toBe('unknown')
  })

  it('log and trace reads follow the pod grant', () => {
    const s = obsSourcesOf(input({ features: feat(), can: (p) => p !== 'resource.pod.read' }))
    expect(s.logs.readable).toBe(false)
    expect(s.traces.readable).toBe(false)
  })

  it('AI is off without its grant even when the install has it', () => {
    expect(obsSourcesOf(input({ features: feat({ ai: { enabled: true } }), can: none })).ai).toBe('off')
  })

  it('alerts follow the alert store of the cluster', () => {
    expect(obsSourcesOf(input({ features: feat({ alertStore: { enabled: true, clusters: [C] } }) })).alerts).toBe('on')
    expect(obsSourcesOf(input({ features: feat() })).alerts).toBe('off')
    expect(obsSourcesOf(input()).alerts).toBe('unknown')
  })
})

const store = (name: string, over: Partial<StoreFeature> = {}): StoreFeature => ({ name, kind: 'x', default: false, shared: false, nodeGraph: false, ...over })

describe('obsSourcesOf: store lists, shared and call graph (W-51)', () => {
  it('carries the registered stores of each signal as choices, none when the server named none', () => {
    const s = obsSourcesOf(input({
      features: feat({
        prometheus: { enabled: true, stores: [store('default', { default: true }), store('mimir', { shared: true })] },
        logSearch: { enabled: true, clusters: [C], stores: [store('loki')] },
        traceStore: { enabled: true, clusters: [C], stores: [store('tempo', { nodeGraph: true })] },
        profileStore: { enabled: true, clusters: [C], stores: [store('pyro')] },
      }),
      prometheus: up,
    }))
    expect(s.metrics.choices.map((c) => c.name)).toEqual(['default', 'mimir'])
    expect(s.logs.choices.map((c) => c.name)).toEqual(['loki'])
    expect(s.traces.choices.map((c) => c.name)).toEqual(['tempo'])
    expect(s.profiles.choices.map((c) => c.name)).toEqual(['pyro'])
    const bare = obsSourcesOf(input({ features: feat({ logSearch: { enabled: true, clusters: [C] } }), prometheus: up }))
    expect([bare.metrics.choices, bare.logs.choices, bare.traces.choices, bare.profiles.choices]).toEqual([[], [], [], []])
  })

  it('reads shared only from a status that says true, and hides Cardinality for it', () => {
    const own = obsSourcesOf(input({ features: feat(), prometheus: { available: true, shared: false } }))
    const shared = obsSourcesOf(input({ features: feat(), prometheus: { available: true, shared: true } }))
    const silent = obsSourcesOf(input({ features: feat(), prometheus: up }))
    expect([own.metrics.shared, shared.metrics.shared, silent.metrics.shared]).toEqual([false, true, false])
    expect([cardinalityOffered(own), cardinalityOffered(shared), cardinalityOffered(silent)]).toEqual([true, false, true])
  })

  it('tells the call graph on, off or unknown, and the trace node graph only with a trace store', () => {
    expect(obsSourcesOf(input()).callGraph).toBe('unknown')
    expect(obsSourcesOf(input({ features: feat() })).callGraph).toBe('off')
    expect(obsSourcesOf(input({ features: feat({ callGraph: { enabled: true } }) })).callGraph).toBe('on')
    const withStore = obsSourcesOf(input({ features: feat({ callGraph: { enabled: true }, traceStore: { enabled: true, clusters: [C] } }) }))
    expect(withStore.traces.nodeGraph).toBe(true)
    expect(obsSourcesOf(input({ features: feat({ callGraph: { enabled: true } }) })).traces.nodeGraph).toBe(false)
  })

  it('shows the profiles menu line with a profile store and the right to read it', () => {
    const f = feat({ profileStore: { enabled: true, clusters: [C] } })
    expect(obsSourcesOf(input({ features: f })).profiles.state).toBe('on')
    expect(obsMenuSwitches(obsSourcesOf(input({ features: f }))).obsProfiles).toBe(true)
    expect(obsMenuSwitches(obsSourcesOf(input({ features: f, can: none }))).obsProfiles).toBe(false)
    expect(obsMenuSwitches(obsSourcesOf(input({ features: feat() }))).obsProfiles).toBe(false)
    expect(obsMenuSwitches(obsSourcesOf(input({ features: f }))).obsAny).toBe(false)
  })
})

describe('store helpers', () => {
  const s = obsSourcesOf(input({ features: feat({ logSearch: { enabled: true, clusters: [C], backend: 'victorialogs' } }), prometheus: up }))
  it('offers only stores that are there', () => {
    expect(storeAvailable(s, 'prometheus')).toBe(true)
    expect(storeAvailable(s, 'victorialogs')).toBe(true)
    expect(storeAvailable(s, 'loki')).toBe(false)
    expect(storeAvailable(s, 'tempo')).toBe(false)
    expect(storeAvailable(s, '-- Mixed --')).toBe(false)
  })
  it('places a store in its signal', () => {
    expect(signalOfStore('prometheus')).toBe('metrics')
    expect(signalOfStore('loki')).toBe('logs')
    expect(signalOfStore('jaeger')).toBe('traces')
    expect(signalOfStore(undefined)).toBeNull()
  })
  it('offers Cardinality for a whole-cluster Prometheus only', () => {
    expect(cardinalityOffered(s)).toBe(true)
    expect(cardinalityOffered(obsSourcesOf(input({ features: { prometheus: { enabled: true, namespaceLimited: true } }, prometheus: up })))).toBe(false)
    expect(cardinalityOffered(obsSourcesOf(input({ features: feat(), prometheus: down })))).toBe(false)
    expect(cardinalityOffered(obsSourcesOf(input({ features: feat() })))).toBe(false)
  })
})
