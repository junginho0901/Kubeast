import { describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount, textsOf } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key) }) }))
vi.mock('react-router-dom', () => ({ Link: 'Link', useNavigate: () => vi.fn() }))
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({}) }))
vi.mock('@/services/api', () => ({ api: {} }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({}) }))
vi.mock('../strings', () => ({}))
vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 50 }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: vi.fn() }))

import { CoverageView } from './CoveragePage'
import { coverageLayer, coverageStateLayer } from './layer'
import { readCoverage, type CoverageData, type CoverageReads, type RulesWhy } from './read'
import type { SignalColumns } from './model'

// Why the alerting rules or the Deployments were not read: the server's own reason and which of four ways it failed, on
// the screen and in what the floating chat is told, never a query or a value.

const refusal = (status: number, detail: string) => ({ response: { status, data: { detail } }, message: `Request failed with status code ${status}` })
const reads = (rules: CoverageReads['rules'], deployments: CoverageReads['deployments'] = async () => [{ namespace: 'shop', name: 'web' }]): CoverageReads => ({
  list: async () => ({ items: [], total: 0, more: false }),
  get: async () => { throw new Error('none') },
  deployments,
  rules,
})
const why = async (rules: CoverageReads['rules']): Promise<RulesWhy | null | undefined> => (await readCoverage('c1', reads(rules))).rulesWhy

describe('why the alerting rules were not read', () => {
  it('says a refusal, with the server\'s reason', async () => {
    expect(await why(async () => { throw refusal(403, 'forbidden: services/proxy') })).toEqual({ kind: 'refused', reason: 'forbidden: services/proxy', status: 403 })
  })

  it('says the store did not answer for a 5xx with its reason and for no answer at all', async () => {
    expect(await why(async () => { throw refusal(502, 'prometheus: connection refused') })).toEqual({ kind: 'notAnswering', reason: 'prometheus: connection refused', status: 502 })
    expect(await why(async () => { throw new Error('Network Error') })).toEqual({ kind: 'notAnswering', reason: 'Network Error' })
  })

  it('says no store when the server answers available false', async () => {
    expect(await why(async () => ({ available: false }))).toEqual({ kind: 'noStore', reason: '' })
  })

  it('keeps the server\'s reason for any other failure, and says nothing when they were read or not asked for', async () => {
    expect(await why(async () => { throw refusal(400, 'type must be alert or record') })).toEqual({ kind: 'failed', reason: 'type must be alert or record', status: 400 })
    expect(await why(async () => ({ available: true, rules: [] }))).toBeNull()
    expect((await readCoverage('c1', reads(async () => ({})), undefined, false)).rulesWhy).toBeNull()
  })

  it('lets the Deployments\' failure through with its own reason', async () => {
    await expect(readCoverage('c1', reads(async () => ({}), async () => { throw refusal(403, 'deployments is forbidden') }))).rejects.toMatchObject({ response: { status: 403 } })
  })
})

describe('what the map and the chat say of it', () => {
  const columns: SignalColumns = { requests: true, errors: true, latency: false, saturation: false, logs: false, dependencies: false }
  const data = (over: Partial<CoverageData> = {}): CoverageData => ({ workloads: [{ namespace: 'shop', name: 'web' }], panels: [], rules: [], rulesRead: false, rulesAsked: true, listRead: true, rulesShared: false, dashboardsRead: 0, dashboardsLeftOut: false, dashboardsFailed: 0, ...over })
  const said = (d: CoverageData) => { fakeUnmount(); return textsOf(fakeRender(() => CoverageView({ cluster: 'c1', data: d, columns, aiOn: false }))).join('|') }

  it('never writes an empty reason: with none given it says so, and a read with no reason recorded still reads', () => {
    expect(said(data({ rulesWhy: { kind: 'failed', reason: '' } }))).toContain('dashboards.coverage.noRules{"reason":"dashboards.coverage.noReason"}')
    expect(said(data({ rulesWhy: undefined }))).toContain('dashboards.coverage.noRules{"reason":"dashboards.coverage.noReason"}')
  })

  it('writes a line for each way, with the reason', () => {
    expect(said(data({ rulesWhy: { kind: 'refused', reason: 'forbidden', status: 403 } }))).toContain('dashboards.coverage.noRulesRefused{"reason":"forbidden"}')
    expect(said(data({ rulesWhy: { kind: 'notAnswering', reason: 'connection refused', status: 502 } }))).toContain('dashboards.coverage.noRulesNotAnswering{"reason":"connection refused"}')
    expect(said(data({ rulesWhy: { kind: 'noStore', reason: '' } }))).toContain('dashboards.coverage.noRulesNoStore')
    expect(said(data({ rulesWhy: { kind: 'failed', reason: 'bad type', status: 400 } }))).toContain('dashboards.coverage.noRules{"reason":"bad type"}')
  })

  it('tells the chat the same reason, none of a value', () => {
    const f = (rulesWhy: RulesWhy) => coverageLayer('c1', [], columns, data({ rulesWhy })).data
    expect(f({ kind: 'refused', reason: 'forbidden', status: 403 })).toMatchObject({ rules_refused: 'forbidden' })
    expect(f({ kind: 'notAnswering', reason: 'connection refused', status: 502 })).toMatchObject({ rules_failed: { status: 502, reason: 'connection refused' } })
    expect(f({ kind: 'noStore', reason: '' })).toMatchObject({ rules_store: 'none' })
  })

  it('tells the chat why the Deployments were not read', () => {
    expect(coverageStateLayer('c1', 'failed', refusal(403, 'deployments is forbidden')).data).toMatchObject({ state: 'failed', deployments_refused: 'deployments is forbidden' })
    expect(coverageStateLayer('c1', 'failed', refusal(502, 'api server down')).data).toMatchObject({ deployments_failed: { status: 502, reason: 'api server down' } })
    expect(coverageStateLayer('c1', 'limited').data).toEqual({ screen: 'coverage', cluster: 'c1', state: 'limited' })
  })
})
