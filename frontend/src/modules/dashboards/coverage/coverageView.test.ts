import { beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount, textsOf } from '@/testing/fakeHooks'

const navigate = vi.hoisted(() => vi.fn())
const layerSeen = vi.hoisted(() => vi.fn())

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key) }) }))
vi.mock('react-router-dom', () => ({ Link: 'Link', useNavigate: () => navigate }))
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({}) }))
vi.mock('@/services/api', () => ({ api: {} }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({}) }))
vi.mock('../strings', () => ({}))
vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 50 }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: layerSeen }))

import { ActionButton } from '@/components/ui/ActionButton'
import { LinkButton } from '@/components/ui/LinkButton'

import { CellView, CoverageView } from './CoveragePage'
import { registerRuleDraftEntry } from './seeds'
import type { Cell, Row, SignalColumns } from './model'
import type { CoverageData } from './read'

type El = { type: unknown; props: Record<string, unknown> }
const gap: Cell = { panels: [], rules: [], state: 'gap' }
const row: Row = { workload: { namespace: 'shop', name: 'web' }, gaps: 1, cells: { requests: gap, errors: gap, latency: gap, saturation: gap, logs: gap, dependencies: gap } }
const buttons = (tree: unknown) => elementsOf(tree, (_p, type) => type === 'button' || type === ActionButton) as El[]
const click = (b: El) => (b.props.onClick as () => void)()

beforeEach(() => {
  fakeUnmount()
  navigate.mockReset()
  layerSeen.mockReset()
  registerRuleDraftEntry(null)
})

describe('a gap cell', () => {
  it('has no button without the AI and a write grant, and none for an alert before the rule draft is there', () => {
    expect(buttons(fakeRender(() => CellView({ row, cluster: 'c1', signal: 'errors', cell: gap, aiOn: false, alertOn: false })))).toHaveLength(0)
  })

  it('goes to the new dashboard with a fixed sentence in its AI box, which the person sends, and the address names no workload', () => {
    const tree = fakeRender(() => CellView({ row, cluster: 'c1', signal: 'errors', cell: gap, aiOn: true, alertOn: false }))
    const b = buttons(tree)
    expect(b).toHaveLength(1)
    click(b[0])
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(navigate.mock.calls[0][0]).toBe('/dashboards/new')
    const said = String((navigate.mock.calls[0][1] as { state: { aiPrompt: string } }).state.aiPrompt)
    expect(said).toContain('dashboards.coverage.askPanel')
    expect(said).toContain('"workload":"web"')
    expect(said).toContain('"namespace":"shop"')
    expect(said).toContain('"cluster":"c1"')
  })

  it('hands the cell to the rule draft once that feature registers its entry', () => {
    const entry = vi.fn()
    registerRuleDraftEntry(entry)
    const tree = fakeRender(() => CellView({ row, cluster: 'c1', signal: 'latency', cell: gap, aiOn: false, alertOn: true }))
    click(buttons(tree)[0])
    expect(entry).toHaveBeenCalledWith({ cluster: 'c1', workload: row.workload, signal: 'latency' })
  })

  it('draws a grouped cell as only grouped, with the panel links and the buttons of a gap', () => {
    const grouped: Cell = { state: 'grouped', rules: [], panels: [{ dashboardId: 'd1', dashboardTitle: 'D', panel: 'p', title: 'P', via: 'grouped' }] }
    const t = fakeRender(() => CellView({ row, cluster: 'c1', signal: 'requests', cell: grouped, aiOn: true, alertOn: false }))
    expect(textsOf(t).join('|')).toContain('dashboards.coverage.grouped')
    expect(buttons(t)).toHaveLength(1)
    expect(elementsOf(t, (_p, type) => type === LinkButton)).toHaveLength(1)
  })

  it('draws a covered cell with links to its panels, and an unknown cell with no button', () => {
    const covered: Cell = { state: 'covered', rules: [{ name: 'R', via: 'named' }], panels: [{ dashboardId: 'd 1', dashboardTitle: 'D', panel: 'p', title: 'P', via: 'named' }] }
    const t1 = fakeRender(() => CellView({ row, cluster: 'c1', signal: 'errors', cell: covered, aiOn: true, alertOn: true }))
    expect(buttons(t1)).toHaveLength(0)
    expect((elementsOf(t1, (_p, type) => type === LinkButton) as El[])[0].props.to).toBe('/dashboards/d%201')
    const t2 = fakeRender(() => CellView({ row, cluster: 'c1', signal: 'errors', cell: { ...gap, state: 'unknown' }, aiOn: true, alertOn: true }))
    expect(buttons(t2)).toHaveLength(0)
  })
})

describe('the table', () => {
  const columns: SignalColumns = { requests: true, errors: true, latency: false, saturation: false, logs: false, dependencies: false }
  const data = (over: Partial<CoverageData> = {}): CoverageData => ({ workloads: [{ namespace: 'shop', name: 'web' }], panels: [], rules: [], rulesRead: true, rulesAsked: true, listRead: true, rulesShared: false, dashboardsRead: 3, dashboardsLeftOut: false, dashboardsFailed: 0, ...over })

  it('calls no empty cell a gap while a shared store holds rules without a cluster label, and says how many', () => {
    const gaps = (unlabelled: number) => {
      fakeUnmount()
      layerSeen.mockReset()
      const tree = fakeRender(() => CoverageView({ cluster: 'c1', data: data({ rulesUnlabelled: unlabelled }), columns, aiOn: false }))
      const said = elementsOf(tree, (p) => (p as Record<string, unknown>)['data-testid'] === 'coverage-rules-unlabelled').length
      return { said, gaps: (layerSeen.mock.calls[0][0] as { data: { gaps_by_signal: Record<string, number> } }).data.gaps_by_signal.errors }
    }
    expect(gaps(0)).toEqual({ said: 0, gaps: 1 })
    expect(gaps(2)).toEqual({ said: 1, gaps: 'unknown' })
  })

  it('says no gap only when the rules and the dashboards it needs were read, and gives the AI no count otherwise', () => {
    const covered = { dashboardId: 'd', dashboardTitle: 'D', panel: 'p', title: 'P', queries: [{ store: '', expr: 'rate(http_requests_total{namespace="shop",deployment="web",code=~"5.."}[5m])' }], kind: 'timeseries' }
    const said = (over: Partial<CoverageData>) => {
      fakeUnmount()
      layerSeen.mockReset()
      const tree = fakeRender(() => CoverageView({ cluster: 'c1', data: data(over), columns: { ...columns, requests: false, errors: true }, aiOn: false }))
      const empty = elementsOf(tree, (p) => (p as Record<string, unknown>)['data-testid'] === 'coverage-empty') as El[]
      return { title: empty[0]?.props.title, gap: (layerSeen.mock.calls[0][0] as { data: { workloads_with_gap: unknown } }).data.workloads_with_gap }
    }
    expect(said({ rulesRead: false })).toEqual({ title: 'dashboards.coverage.gapsUntold', gap: 'unknown' })
    expect(said({ listRead: false })).toEqual({ title: 'dashboards.coverage.gapsUntold', gap: 'unknown' })
    expect(said({ panels: [covered] as unknown as CoverageData['panels'] })).toEqual({ title: 'dashboards.coverage.noGaps', gap: 0 })
  })

  it('has a column for each signal that has a source and no more', () => {
    const tree = fakeRender(() => CoverageView({ cluster: 'c1', data: data(), columns, aiOn: false }))
    expect(elementsOf(tree, (_p, type) => type === 'th')).toHaveLength(3)
  })

  it('pages its rows with a list footer in a card and has no show-more button', () => {
    const tree = fakeRender(() => CoverageView({ cluster: 'c1', data: data(), columns, aiOn: false }))
    expect(elementsOf(tree, (p) => p['data-testid'] === 'coverage-pager' || p.testId === 'coverage-pager')).toHaveLength(1)
    expect(elementsOf(tree, (p) => p['data-testid'] === 'coverage-more')).toHaveLength(0)
  })

  it('reads page 1 for another cluster than the one whose page 2 it was on', () => {
    const many = data({ workloads: Array.from({ length: 120 }, (_, i) => ({ namespace: 'shop', name: `w${i}` })) })
    const pager = (tree: unknown) => elementsOf(tree, (p) => p.testId === 'coverage-pager')[0].props
    let tree = fakeRender(() => CoverageView({ cluster: 'c1', data: many, columns, aiOn: false }))
    expect(pager(tree).currentPage).toBe(1)
    ;(pager(tree).onPageChange as (n: number) => void)(2)
    tree = fakeRender(() => CoverageView({ cluster: 'c1', data: many, columns, aiOn: false }))
    expect(pager(tree).currentPage).toBe(2)
    // every pass is kept: an effect that resets the page leaves page 2 on the first draw of c2 and fixes it on the pass after
    const passes: unknown[] = []
    tree = fakeRender(() => { const out = CoverageView({ cluster: 'c2', data: many, columns, aiOn: false }); passes.push(out); return out })
    expect(pager(passes[0]).currentPage).toBe(1)
    expect(pager(tree).currentPage).toBe(1)
  })

  it('tells the chat the counts and the worst workloads by name, none of a query', () => {
    fakeRender(() => CoverageView({ cluster: 'c1', data: data(), columns, aiOn: false }))
    const layer = layerSeen.mock.calls[0][0]
    expect(layer.summary).toBe('Coverage map of cluster c1: 1 workloads, 1 with a gap')
    expect(layer.data).toMatchObject({ screen: 'coverage', signals: ['requests', 'errors'], gaps_by_signal: { requests: 1, errors: 1 }, worst: [{ workload: 'shop/web', gaps: ['requests', 'errors'] }] })
  })

  it('says what it left out or could not read', () => {
    const tree = fakeRender(() => CoverageView({ cluster: 'c1', data: data({ dashboardsLeftOut: true, dashboardsFailed: 2, rulesRead: false }), columns, aiOn: false }))
    const said = textsOf(tree).join('|')
    expect(said).toContain('dashboards.coverage.leftOut')
    expect(said).toContain('dashboards.coverage.unread')
    expect(said).toContain('dashboards.coverage.noRules')
  })

  it('says the list could not be read, and says no rules were asked for when there is no Prometheus', () => {
    const a = textsOf(fakeRender(() => CoverageView({ cluster: 'c1', data: data({ listRead: false }), columns, aiOn: false }))).join('|')
    expect(a).toContain('dashboards.coverage.listFailed')
    const b = textsOf(fakeRender(() => CoverageView({ cluster: 'c1', data: data({ rulesRead: false, rulesAsked: false }), columns, aiOn: false }))).join('|')
    expect(b).toContain('dashboards.coverage.rulesNone')
    expect(b).not.toContain('dashboards.coverage.noRules')
  })

  it('calls a cell no panel draws a gap, not unknown, when no rules were asked for', () => {
    fakeRender(() => CoverageView({ cluster: 'c1', data: data({ rulesRead: false, rulesAsked: false }), columns, aiOn: false }))
    expect(layerSeen.mock.calls[0][0].summary).toBe('Coverage map of cluster c1: 1 workloads, 1 with a gap')
  })

  it('draws no gap and no button for a workload when the list could not be read', () => {
    const tree = fakeRender(() => CoverageView({ cluster: 'c1', data: data({ listRead: false }), columns, aiOn: true }))
    expect(buttons(tree)).toHaveLength(0)
  })
})
