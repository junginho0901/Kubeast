import { createElement, type FC } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import { ClusterContext } from '@/contexts/ClusterContext'
import { PageContextCtx } from '@/components/PageContext'

// What Explore tells the AI line of the last run, and what its choice of a time range does.

const seen = vi.hoisted(() => ({ props: undefined as undefined | { empty?: boolean; onRange?: (from: string) => void }, set: vi.fn(), result: null as unknown }))
vi.mock('./ExploreAssist', () => ({ default: (p: typeof seen.props) => { seen.props = p; return null }, ExploreQuestions: () => null }))
vi.mock('../usePanelResult', () => ({ usePanelResult: () => ({ result: seen.result, loading: false, refreshing: false, error: undefined, refetch: () => {}, cancel: () => {} }) }))
vi.mock('react-router-dom', async (original) => ({
  ...(await original<typeof import('react-router-dom')>()),
  useSearchParams: () => [new URLSearchParams('cluster=kind-a&expr=up'), seen.set],
  useNavigate: () => () => {},
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'en' } }), Trans: () => null, initReactI18next: { type: '3rdParty', init: () => {} } }))

import ExplorePage from './ExplorePage'
import { drawnRun, emptyRun } from './resultEmpty'

const nothing = { frames: [], logs: [] } as never

function draw() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { permissions_matrix: { 'kind-a': ['resource.dashboard.read', 'resource.prometheus.read'] }, cluster_namespaces: {} })
  qc.setQueryData(['clusters-accessible'], [{ id: 'kind-a', display_name: 'Kind A' }])
  qc.setQueryData(['obs-prometheus-status', 'kind-a'], { available: true })
  renderToStaticMarkup(
    createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc },
      createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
        createElement(PageContextCtx.Provider, { value: { pageType: 'other', pageTitle: '', path: '/explore', registerLayer: () => {}, unregisterLayer: () => {}, consumeContextChanged: () => false, getSnapshot: () => ({ pageType: 'other', pageTitle: '', path: '/explore', snapshotAt: '', contextChanged: false, overlays: [] }) } },
          createElement(ExplorePage as FC))))))
  return seen.props!
}

describe('Explore and its AI line', () => {
  it('is told of a run that drew nothing', () => {
    seen.result = nothing
    expect(draw().empty).toBe(true)
    seen.result = { frames: [], logs: [{ ts: '1', line: 'x' }] }
    expect(draw().empty).toBe(false)
  })

  it('counts a run as empty only when it ran, ended, did not fail, is of the box\'s query and drew nothing', () => {
    const ran = { expr: 'up' }
    const read = { loading: false, refreshing: false, result: nothing }
    expect(emptyRun(ran, read, ' up ')).toBe(true)
    expect(emptyRun(null, read, 'up')).toBe(false)
    expect(emptyRun(ran, { ...read, loading: true }, 'up')).toBe(false)
    expect(emptyRun(ran, { ...read, refreshing: true }, 'up')).toBe(false)
    expect(emptyRun(ran, { ...read, error: new Error('x') }, 'up')).toBe(false)
    expect(emptyRun(ran, read, 'up2')).toBe(false)
  })

  it('is told the zone, both names of each cluster and what the run drew', () => {
    seen.result = { frames: [], logs: [{ ts: '1', line: 'x' }] }
    const told = draw() as unknown as Record<string, unknown>
    expect(told.timeZone).toBeTypeOf('string')
    expect(told.clusters).toEqual([{ id: 'kind-a', display_name: 'Kind A' }])
    expect(told.drawn).toEqual({ log_lines: 1 })
  })

  it('says the counts of a run only of the query in the box, of an answer read now, and never a zero', () => {
    const ran = { expr: 'up' }
    const read = { loading: false, refreshing: false, result: { frames: [{ values: [1] }], logs: [] } as never }
    expect(drawnRun(ran, read, ' up ')).toEqual({ series: 1, min: 1, max: 1 })
    expect(drawnRun(null, read, 'up')).toBeUndefined()
    expect(drawnRun(ran, read, 'down')).toBeUndefined()
    expect(drawnRun(ran, { ...read, refreshing: true }, 'up')).toBeUndefined()
    // a run again that failed leaves the answer before it on screen
    expect(drawnRun(ran, { ...read, error: new Error('x') }, 'up')).toBeUndefined()
    expect(drawnRun(ran, { ...read, result: nothing }, 'up')).toBeUndefined()
    expect(drawnRun(ran, { ...read, result: { frames: [], logs: [], trace: { traceId: 't', spans: [{}, {}], hidden: 0 } } as never }, 'up')).toEqual({ spans: 2 })
  })

  it('counts nothing of a run made on a cluster the person has left', () => {
    const ran = { expr: 'up', cluster: 'east' }
    const read = { loading: false, refreshing: false, result: nothing }
    expect(emptyRun(ran, read, 'up', 'east')).toBe(true)
    expect(emptyRun(ran, read, 'up', 'west')).toBe(false)
    const drew = { ...read, result: { frames: [{ values: [1] }], logs: [] } as never }
    expect(drawnRun(ran, drew, 'up', 'east')).toEqual({ series: 1, min: 1, max: 1 })
    expect(drawnRun(ran, drew, 'up', 'west')).toBeUndefined()
  })

  it('sets the range on screen to the one chosen for the model\'s question', () => {
    seen.set.mockClear()
    draw().onRange!('now-6h')
    const next = (seen.set.mock.calls[0][0] as (p: URLSearchParams) => URLSearchParams)(new URLSearchParams())
    expect([next.get('from'), next.get('to')]).toEqual(['now-6h', 'now'])
  })
})
