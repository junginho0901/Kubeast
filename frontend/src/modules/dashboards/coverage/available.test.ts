import { describe, expect, it } from 'vitest'

import { obsSourcesOf, type ObsInput } from '@/utils/obsSources'
import { availability } from './available'

const C = 'c1'
const feat = (f = {}) => ({ prometheus: { enabled: true }, ...f })
const input = (over: Partial<ObsInput> = {}): ObsInput => ({ cluster: C, features: feat(), prometheus: { available: true }, permissionsReady: true, can: () => true, ...over })
const grant = (clusters: Record<string, string[]> = {}) => ({ permissions_matrix: {}, cluster_namespaces: clusters })

describe('whether the coverage map is drawn', () => {
  it('waits for the sign-in answer and for the sources', () => {
    expect(availability(obsSourcesOf(input()), undefined, C)).toEqual({ kind: 'waiting' })
    expect(availability(obsSourcesOf(input({ features: undefined })), grant(), C)).toEqual({ kind: 'waiting' })
  })

  it('draws no map for a grant held to namespaces, whatever the sources', () => {
    expect(availability(obsSourcesOf(input()), grant({ [C]: ['a'] }), C)).toEqual({ kind: 'off', why: 'limited' })
  })

  it('has the metric columns and the rules read with a Prometheus', () => {
    const a = availability(obsSourcesOf(input()), grant(), C)
    expect(a).toMatchObject({ kind: 'ok', rules: true })
    if (a.kind === 'ok') expect(a.columns).toEqual({ requests: true, errors: true, latency: true, saturation: true, logs: false, dependencies: true })
  })

  it('has the log column only with a readable log store, and reads no rules without a Prometheus', () => {
    const logs = feat({ logSearch: { enabled: true, clusters: [C] } })
    const a = availability(obsSourcesOf(input({ features: logs, prometheus: { available: false, source: 'none' } })), grant(), C)
    expect(a).toMatchObject({ kind: 'ok', rules: false })
    if (a.kind === 'ok') expect(a.columns).toEqual({ requests: false, errors: false, latency: false, saturation: false, logs: true, dependencies: false })
    expect(availability(obsSourcesOf(input({ features: logs, prometheus: { available: false, source: 'none' }, can: () => false })), grant(), C)).toEqual({ kind: 'off', why: 'sources' })
  })

  it('is off with no source, and with a Prometheus held to namespaces', () => {
    expect(availability(obsSourcesOf(input({ prometheus: { available: false, source: 'none' } })), grant(), C)).toEqual({ kind: 'off', why: 'sources' })
    expect(availability(obsSourcesOf(input({ features: feat({ prometheus: { enabled: true, namespaceLimited: true } }) })), grant(), C)).toEqual({ kind: 'off', why: 'sources' })
  })
})
