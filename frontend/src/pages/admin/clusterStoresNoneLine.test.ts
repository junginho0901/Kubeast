import { createElement, type ReactNode } from 'react'
import { mount, type Mounted } from '@/testing/renderTest'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import ko from '@/i18n/locales/ko.json'
import { ClusterProvider } from '@/contexts/ClusterProvider'
import type { ClusterFeatures } from '@/services/api'
import ClusterStores from './ClusterStores'
import { installStoreOf, noStoreText } from './clusterStoresService'

// the window's layer needs a real DOM to move focus into; the test reads what the window holds
vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: ({ children }: { children: ReactNode }) => children }))

// The line under a signal with no store of the cluster's own says what is read in its place from the features the
// screens already hold: the install-wide store when the cluster has one, "no store connected" when it has none, and the
// old line while the answer is not in.

const cluster = { id: 'c1', display_name: 'one' } as never

let mounted: Mounted | null = null
afterEach(async () => { await mounted?.unmount(); mounted = null })

async function draw(features: Partial<ClusterFeatures> | null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['cluster-stores', 'c1'], { items: [], maxPerSignal: 5 })
  qc.setQueryData(['me'], { permissions_matrix: { '*': ['admin.clusters.list'] } })
  if (features) qc.setQueryData(['cluster-features', 'c1'], { prometheus: { enabled: true }, ...features })
  mounted = await mount(createElement(MemoryRouter, null,
    createElement(QueryClientProvider, { client: qc }, createElement(ClusterProvider, null, createElement(ClusterStores, { cluster, onClose: () => undefined })))))
  await mounted.settle()
  return mounted
}
const lineOf = (m: Mounted, signal: string) => m.find(`cluster-stores-none-${signal}`)?.textContent ?? ''

describe('the line of a signal with no store of its own', () => {
  it('names the install-wide store when the cluster reads one', async () => {
    // the shape the server sends for a cluster that reads the install's store: no stores[] when the cluster has none of its own
    const html = await draw({ logSearch: { enabled: true, clusters: ['c1'], backend: 'loki' }, traceStore: { enabled: true, clusters: ['c1'] } })
    expect(lineOf(html, 'logs')).toContain('reads the install-wide store')
    expect(lineOf(html, 'traces')).toContain('reads the install-wide store')
  })

  it('says a store added here turns the signal on when only this cluster is missing', async () => {
    const html = await draw({ logSearch: { enabled: true, clusters: ['c2'] }, traceStore: { enabled: true, clusters: ['c1'] } })
    expect(lineOf(html, 'logs')).toContain('No store connected')
    expect(lineOf(html, 'logs')).toContain('turn it on for this cluster only')
    expect(lineOf(html, 'logs')).not.toContain('whole install')
    expect(lineOf(html, 'traces')).toContain('reads the install-wide store')
  })

  it('says a store added here changes nothing when the install turns the signal off', async () => {
    const html = await draw({ logSearch: { enabled: false, clusters: [] }, traceStore: { enabled: false, clusters: [] } })
    for (const signal of ['logs', 'traces']) {
      expect(lineOf(html, signal)).toContain('switched off for the whole install')
      expect(lineOf(html, signal)).not.toContain('turn it on for this cluster only')
    }
  })

  it('says the same in the subtitle: metrics and profiles are not refused here', async () => {
    const html = await draw(null)
    expect(html.text()).not.toContain('neither is added here')
    expect(html.text()).toContain('Metrics are listed once this cluster has a store for them')
  })

  it('keeps the old line while the features are not in', async () => {
    expect(lineOf(await draw(null), 'logs')).toContain("the install's store is read")
  })
})

describe('what the install-wide store is called', () => {
  const store = (kind: string, name: string) => ({ name, kind, default: true, shared: false, nodeGraph: false, install: true })
  const obs = (logs: object, traces: object, profiles?: object) => ({ logs, traces, profiles }) as never
  const say = (_key: string, d: string, o?: Record<string, unknown>) => d.replace('{{store}}', String(o?.store ?? '')).replace('{{key}}', String(o?.key ?? ''))

  it('is the install store the features list, else the kind of the backend', () => {
    const on = { state: 'on', stores: ['loki'], choices: [store('loki', 'main')] }
    const bare = { state: 'on', stores: ['tempo'], choices: [] }
    expect(installStoreOf('logs', obs(on, bare))).toEqual({ state: 'reads', store: 'loki/main' })
    expect(installStoreOf('traces', obs(on, bare))).toEqual({ state: 'reads', store: 'tempo' })
    expect(noStoreText(say, installStoreOf('logs', obs(on, bare)))).toContain('install-wide store (loki/main)')
  })

  it('says of profiles that the install switched them off when the features name no profile store', () => {
    const off = { state: 'off', stores: [], choices: [] }
    expect(installStoreOf('profiles', obs(off, off, off), {})).toEqual({ state: 'installOff', key: 'features.profileStore.enabled' })
    expect(installStoreOf('profiles', obs(off, off, off), { profileStore: { enabled: true, clusters: ['c2'] } })).toEqual({ state: 'none' })
    // the dashboards module off hides the key too, whatever the profile switch is set to: both are named
    expect(installStoreOf('profiles', obs(off, off, off), { modules: { enabled: [] } })).toEqual({ state: 'installOff', key: 'modules.dashboards.enabled, features.profileStore.enabled' })
    expect(installStoreOf('profiles', obs(off, off, off), { modules: { enabled: ['dashboards'] } })).toEqual({ state: 'installOff', key: 'features.profileStore.enabled' })
    expect(installStoreOf('profiles', obs(off, off, { state: 'on', stores: ['pyroscope'], choices: [] }))).toEqual({ state: 'reads', store: 'pyroscope' })
  })

  it('is none when the signal is off and unknown before the features are in', () => {
    const off = { state: 'off', stores: [], choices: [] }
    const unknown = { state: 'unknown', stores: [], choices: [] }
    expect(installStoreOf('logs', obs(off, unknown))).toEqual({ state: 'none' })
    expect(installStoreOf('traces', obs(off, unknown))).toEqual({ state: 'unknown' })
    // the install-wide switch off (features say enabled false) is told apart from this cluster alone missing
    const features = { logSearch: { enabled: false, clusters: [] }, traceStore: { enabled: true, clusters: ['c2'] } }
    expect(installStoreOf('logs', obs(off, off), features)).toEqual({ state: 'installOff', key: 'features.logSearch.enabled' })
    expect(installStoreOf('traces', obs(off, off), features)).toEqual({ state: 'none' })
    expect(noStoreText(say, { state: 'installOff', key: 'features.traceStore.enabled' })).toContain('helm value features.traceStore.enabled')
    expect(installStoreOf('metrics', obs(off, unknown))).toEqual({ state: 'unknown' })
  })
})

describe('the Korean lines', () => {
  it('has the new keys, and the line with a store holds its name', () => {
    const s = (ko as unknown as { cluster: { stores: Record<string, string> } }).cluster.stores
    expect(s.noneReads).toContain('{{store}}')
    expect(s.noneOff).toBeTruthy()
    expect(s.noneInstallOff).toContain('{{key}}')
    expect((s as { subtitle: string }).subtitle).not.toContain('추가하지 않습니다')
    expect(s.none).toBeTruthy()
  })
})
