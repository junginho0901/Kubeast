import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const h = vi.hoisted(() => ({
  state: { phase: 'idle', step: 'start', count: 0, queued: false, say: '', plan: null, card: null, usage: null, error: '', sessionId: null } as Record<string, unknown>,
  start: vi.fn(), stop: vi.fn(), use: vi.fn(), discard: vi.fn(),
  navigate: vi.fn(),
  sources: { metrics: { state: 'on' }, logs: { state: 'off' }, traces: { state: 'off' } },
  location: { pathname: '/dashboards/new', state: null as unknown },
}))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: unknown) => (o ? key + JSON.stringify(o) : key) }) }))
vi.mock('react-router-dom', () => ({ useNavigate: () => h.navigate, useLocation: () => h.location }))
vi.mock('@/components/DashboardPlanTable', () => ({ DashboardPlanTable: 'DashboardPlanTable' }))
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => h.sources }))
vi.mock('./useDashboardDraft', () => ({ useDashboardDraft: () => ({ ...h.state, start: h.start, stop: h.stop, use: h.use, discard: h.discard }) }))

import DraftBox from './DraftBox'

type El = { type: unknown; props: Record<string, unknown> }
const find = (tree: unknown, id: string) => elementsOf(tree, (p) => p['data-testid'] === id) as El[]
const ALL_NAMES = { complete: true, names: ['kube_node_status_condition', 'kube_pod_container_status_restarts_total', 'kubelet_volume_stats_used_bytes', 'kube_deployment_status_replicas_available'] }
const render = (names: { names: string[]; complete: boolean } | null = ALL_NAMES) => fakeRender(() => DraftBox({ cluster: 'c1', scopeCluster: '*', names, onUse: vi.fn() }))
const events: string[] = []

beforeEach(() => {
  fakeUnmount()
  h.start.mockReset(); h.navigate.mockReset(); h.use.mockReset()
  h.state = { phase: 'idle', step: 'start', count: 0, queued: false, say: '', plan: null, card: null, usage: null, error: '', sessionId: null, hiddenGone: [], hiddenRefused: [] }
  h.location.state = null
  h.sources = { metrics: { state: 'on' }, logs: { state: 'off' }, traces: { state: 'off' } }
  events.length = 0
})

describe('the AI box of the new-dashboard screen', () => {
  it('shows six examples, three and three, and an empty box that cannot run', () => {
    const tree = render()
    expect(['a', 'b', 'c', 'd', 'e', 'f'].map((k) => find(tree, `ai-draft-example-${k}`).length)).toEqual([1, 1, 1, 1, 1, 1])
    expect(String(find(tree, 'ai-draft-examples')[0].props.className)).toContain('lg:grid-cols-3')
    expect(find(tree, 'ai-draft-run')[0].props.disabled).toBe(true)
  })

  it('leaves out only the examples the whole name list shows cannot be answered; names not read, or cut, leave all six', () => {
    const shown = (names: { names: string[]; complete: boolean } | null) => ['a', 'b', 'c', 'd', 'e', 'f'].filter((k) => find(render(names), `ai-draft-example-${k}`).length === 1)
    expect(shown(null)).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
    expect(shown({ names: ['go_goroutines'], complete: false })).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
    expect(shown({ names: ['kube_pod_container_status_restarts_total'], complete: true })).toEqual(['b', 'e', 'f'])
    expect(shown({ names: ['go_goroutines'], complete: true })).toEqual(['e', 'f'])
  })

  it('lays out the examples so no row differs from another by more than one', () => {
    const cols = (n: number) => String(find(render({ complete: true, names: ALL_NAMES.names.slice(0, n - 2) }), 'ai-draft-examples')[0].props.className)
    expect(cols(6)).toContain('lg:grid-cols-3')
    expect(cols(5)).toContain('lg:grid-cols-3')
    expect(cols(4)).not.toContain('lg:grid-cols-3')
    expect(cols(4)).toContain('sm:grid-cols-2')
  })

  it('an example fills the box and calls nothing', () => {
    let tree = render()
    ;(find(tree, 'ai-draft-example-b')[0].props.onClick as () => void)()
    tree = render()
    expect(find(tree, 'ai-draft-text')[0].props.value).toBe('dashboards.ai.draft.example.b')
    expect(find(tree, 'ai-draft-run')[0].props.disabled).toBe(false)
    expect(h.start).not.toHaveBeenCalled()
    expect(events.filter((e) => e === 'kubeast:floating-chat-draft')).toEqual([])
  })

  it('the run button sends the text', () => {
    let tree = render()
    ;(find(tree, 'ai-draft-example-a')[0].props.onClick as () => void)()
    tree = render()
    ;(find(tree, 'ai-draft-run')[0].props.onClick as () => void)()
    expect(h.start).toHaveBeenCalledWith('dashboards.ai.draft.example.a')
  })

  it('has no put-into-editor button while no card waits', () => {
    h.state = { ...h.state, phase: 'done', say: 'Nothing to make.' }
    const tree = render()
    expect(find(tree, 'ai-draft-use')).toHaveLength(0)
    expect(find(tree, 'ai-draft-nocard')).toHaveLength(1)
  })

  it('says why no card came, offers to leave the failing panels out, and continues in AI Chat', () => {
    const q = (check: string) => ({ refId: 'A', store: 'prometheus', expr: 'x', check, series: 0 })
    const plan = { panels: [{ id: 'a', title: 'GPU use', kind: 'stat', unit: '', queries: [q('empty')] }, { id: 'b', title: 'Disk', kind: 'stat', unit: '', queries: [q('error')] }, { id: 'c', title: 'CPU', kind: 'stat', unit: '', queries: [q('ok')] }] }
    h.state = { ...h.state, phase: 'done', plan, card: null, sessionId: 's1' }
    const tree = render()
    expect(find(tree, 'ai-draft-use')).toHaveLength(0)
    expect(find(tree, 'ai-draft-why')).toHaveLength(1)
    ;(find(tree, 'ai-draft-drop-failed')[0].props.onClick as () => void)()
    expect(h.start).toHaveBeenCalledTimes(1)
    const sent = String(h.start.mock.calls[0][0])
    expect(sent).toContain('dashboards.ai.draft.dropFailed')
    expect(sent).toContain('GPU use, Disk')
    expect(sent).not.toContain('CPU')
    ;(find(tree, 'ai-draft-continue')[0].props.onClick as () => void)()
    expect(h.navigate).toHaveBeenCalledWith('/ai-chat', { state: { session: 's1' } })
  })

  it('has no why line or drop button when every panel passed or a card waits', () => {
    h.state = { ...h.state, phase: 'done', plan: { panels: [] }, card: null }
    expect(find(render(), 'ai-draft-drop-failed')).toHaveLength(0)
    expect(find(render(), 'ai-draft-continue')).toHaveLength(0)
  })

  const failedPlan = { panels: [{ id: 'a', title: 'GPU use', kind: 'stat', unit: '', queries: [{ refId: 'A', store: 'prometheus', expr: 'x', check: 'empty', series: 0 }] }] }

  it('has no why line or drop button beside a new card, even when its plan has a failing panel', () => {
    h.state = { ...h.state, phase: 'done', plan: failedPlan, turnPlan: failedPlan, kept: false, card: { id: 'abc', envelope: {} } }
    const tree = render()
    expect(find(tree, 'ai-draft-drop-failed')).toHaveLength(0)
    expect(find(tree, 'ai-draft-why')).toHaveLength(0)
  })

  it('beside a kept card says so, gives this turn’s reason and the drop button', () => {
    h.state = { ...h.state, phase: 'done', plan: { panels: [] }, turnPlan: failedPlan, kept: true, card: { id: 'abc', envelope: {} } }
    const tree = render()
    expect(find(tree, 'ai-draft-kept')).toHaveLength(1)
    expect(find(tree, 'ai-draft-why')).toHaveLength(1)
    expect(find(tree, 'ai-draft-drop-failed')).toHaveLength(1)
    expect(find(tree, 'ai-draft-use')).toHaveLength(1)
  })

  it('offers to read the card again also while a card shows', () => {
    h.state = { ...h.state, phase: 'done', plan: { panels: [] }, card: { id: 'abc', envelope: {} }, cardReadFailed: true }
    expect(find(render(), 'ai-draft-reread')).toHaveLength(1)
  })

  it('empties the box once when a card arrives', () => {
    let tree = render()
    ;(find(tree, 'ai-draft-example-a')[0].props.onClick as () => void)()
    tree = render()
    expect(find(tree, 'ai-draft-text')[0].props.value).toBe('dashboards.ai.draft.example.a')
    h.state = { ...h.state, phase: 'done', card: { id: 'abc', envelope: {} } }
    render()
    expect(find(render(), 'ai-draft-text')[0].props.value).toBe('')
  })

  it('names the box What to change and the button refine while a card shows', () => {
    h.state = { ...h.state, phase: 'done', card: { id: 'abc', envelope: {} } }
    const tree = render()
    expect(find(tree, 'ai-draft-text')[0].props.placeholder).toBe('dashboards.ai.draft.followPlaceholder')
    expect(JSON.stringify(find(tree, 'ai-draft-run')[0].props.children)).toContain('dashboards.ai.draft.refine')
  })

  it('shows the server text of a refusal only inside the details', () => {
    h.state = { ...h.state, phase: 'failed', error: 'dashboards.ai.draft.refused.409', errorDetail: 'HTTP 409: AI_WRITE_APPROVAL is off' }
    const tree = render()
    expect(find(tree, 'ai-draft-failed-detail')).toHaveLength(1)
    expect(JSON.stringify((find(tree, 'ai-draft-failed')[0].props.children as unknown[])[0])).not.toContain('AI_WRITE_APPROVAL')
  })

  it('shows the way on, the preview and the usage once a card waits', () => {
    h.state = { ...h.state, phase: 'done', say: 'Made it.', card: { id: 'abc', envelope: {} }, sessionId: 's1', usage: { prompt_tokens: 1, completion_tokens: 2 } }
    const tree = render()
    expect(find(tree, 'ai-draft-use')).toHaveLength(1)
    const preview = find(tree, 'ai-draft-preview')[0]
    expect(preview.props.href).toBe('/dashboards/preview/abc')
    expect(preview.props.target).toBe('_blank')
    ;(find(tree, 'ai-draft-continue')[0].props.onClick as () => void)()
    expect(h.navigate).toHaveBeenCalledWith('/ai-chat', { state: { session: 's1' } })
    expect(find(tree, 'ai-draft-usage')).toHaveLength(1)
  })

  it('reads the prompt a place sent once, fills the box and clears the state', () => {
    h.location.state = { aiPrompt: 'make a panel' }
    const tree = render()
    expect(find(tree, 'ai-draft-text')[0].props.value).toBe('make a panel')
    expect(h.navigate).toHaveBeenCalledWith('/dashboards/new', { replace: true, state: null })
    expect(h.start).not.toHaveBeenCalled()
  })

  it('draws the card’s picture beside it, also while the next turn runs', () => {
    expect(find(render(), 'ai-draft-picture')).toHaveLength(0)
    for (const phase of ['done', 'running', 'failed']) {
      h.state = { ...h.state, phase, card: { id: 'abc', envelope: {} } }
      expect(find(render(), 'ai-draft-picture')).toHaveLength(1)
    }
  })

  it('says beside the put-into-editor button that the draft is the earlier one', () => {
    h.state = { ...h.state, phase: 'done', kept: true, plan: { panels: [] }, card: { id: 'abc', envelope: {} } }
    const found = elementsOf(render(), (p) => ['ai-draft-kept', 'ai-draft-use', 'ai-draft-picture'].includes(String(p['data-testid']))) as El[]
    expect(found.map((e) => e.props['data-testid'])).toEqual(['ai-draft-kept', 'ai-draft-use', 'ai-draft-picture'])
  })

  it('has the put-into-editor button above the picture', () => {
    h.state = { ...h.state, phase: 'done', plan: { panels: [] }, card: { id: 'abc', envelope: {} } }
    const found = elementsOf(render(), (p) => p['data-testid'] === 'ai-draft-use' || p['data-testid'] === 'ai-draft-picture') as El[]
    expect(found.map((e) => e.props['data-testid'])).toEqual(['ai-draft-use', 'ai-draft-picture'])
  })

  it('folds the queries and checks under the picture, and opens them when no card came', () => {
    const plan = { panels: [] }
    h.state = { ...h.state, phase: 'done', plan, card: { id: 'abc', envelope: {} } }
    expect(find(render(), 'ai-draft-plan')[0].props.open).toBe(false)
    h.state = { ...h.state, card: null }
    expect(find(render(), 'ai-draft-plan')[0].props.open).toBe(true)
  })

  it('a turn that ended with no draft offers to make one from the same request', () => {
    h.state = { ...h.state, phase: 'done', card: null, request: 'pods of prod' }
    ;(find(render(), 'ai-draft-retry')[0].props.onClick as () => void)()
    expect(h.start).toHaveBeenCalledWith('pods of prod')
  })

  it('has no such button while a card waits or is read, or when the cluster has no store', () => {
    const base = { ...h.state, phase: 'done', request: 'pods of prod' }
    for (const over of [{ card: { id: 'abc', envelope: {} } }, { card: null, waiting: true }, { card: null, cardReadFailed: true }]) {
      h.state = { ...base, ...over }
      expect(find(render(), 'ai-draft-retry')).toHaveLength(0)
    }
    h.state = { ...base, card: null }
    h.sources = { metrics: { state: 'off' }, logs: { state: 'off' }, traces: { state: 'off' } }
    expect(find(render(), 'ai-draft-retry')).toHaveLength(0)
  })

  it('shows a failure in an alert', () => {
    h.state = { ...h.state, phase: 'failed', error: 'permission required' }
    expect(find(render(), 'ai-draft-failed')[0].props.role).toBe('alert')
  })
})

describe('the draft folder', () => {
  const dir = __dirname
  const sources = readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f))
  it.each(sources)('%s has no approval call, no sparkle icon and no floating chat', (file) => {
    const text = readFileSync(join(dir, file), 'utf8')
    expect(text).not.toMatch(/approveToolCall/)
    expect(text).not.toMatch(/Sparkles/)
    expect(text).not.toMatch(/openFloatingChatWith/)
  })
})

describe('"Change with the AI" of a dashboard that has panels', () => {
  const doc = { metadata: {}, spec: { panels: { a: {} } } } as never
  const fixRender = () => fakeRender(() => DraftBox({ cluster: 'c1', scopeCluster: 'c1', names: null, onUse: vi.fn(), doc, fix: true }))
  const box = (tree: unknown) => find(tree, 'ai-fix')[0]

  it('is folded, with no examples, and sends the words with the editor document', () => {
    let tree = fixRender()
    expect(box(tree).props.open).toBe(false)
    expect(find(tree, 'ai-draft')).toHaveLength(0)
    expect(find(tree, 'ai-draft-examples')).toHaveLength(0)
    ;(find(tree, 'ai-draft-text')[0].props.onChange as (e: unknown) => void)({ target: { value: 'drop the memory panel' } })
    tree = fixRender()
    ;(find(tree, 'ai-draft-run')[0].props.onClick as () => void)()
    expect(h.start).toHaveBeenCalledWith('drop the memory panel', doc)
  })

  it('is opened by the view\'s button, which sends nothing', () => {
    h.location.state = { ai: true }
    fixRender()
    expect(box(fixRender()).props.open).toBe(true)
    expect(h.start).not.toHaveBeenCalled()
    expect(h.navigate).toHaveBeenCalledWith('/dashboards/new', { replace: true, state: null })
  })

  it('says a document is too large', () => {
    h.state = { ...h.state, tooBig: true }
    expect(find(fixRender(), 'ai-draft-too-big')).toHaveLength(1)
  })
})

describe('a change that touches a value the AI was given only hidden', () => {
  const card = { id: 'k', envelope: { dashboard: {} }, plan: { panels: [], hidden_gone: ['Notes'] }, raw: { spec: { panels: { m: { title: 'Wiki panel' } } } } }

  it('says which panels lose one above the put button', () => {
    h.state = { ...h.state, phase: 'done', card, plan: card.plan, hiddenGone: ['Notes'] }
    const tree = render()
    expect(String(find(tree, 'ai-draft-hidden-gone')[0].props.children)).toContain('Notes')
    expect(find(tree, 'ai-draft-use')).toHaveLength(1)
  })

  it('on a refusal says to change it in the editor, names the panel and offers no second send', () => {
    h.state = { ...h.state, phase: 'done', request: 'change the link', hiddenRefused: ['panels/m/fieldDefaults/links/0/url', 'variables/note/label'] }
    const tree = render()
    const said = String(find(tree, 'ai-draft-hidden-refused')[0].props.children)
    expect(said).toContain('dashboards.ai.draft.hiddenValue')
    expect(said).toContain('m, note')
    expect(find(tree, 'ai-draft-retry')).toHaveLength(0)
  })

  it('without a refusal the second send is offered as before', () => {
    h.state = { ...h.state, phase: 'done', request: 'change the link' }
    const tree = render()
    expect(find(tree, 'ai-draft-retry')).toHaveLength(1)
    expect(find(tree, 'ai-draft-hidden-refused')).toHaveLength(0)
  })
})

describe('the line above the put button past forty names', () => {
  it('counts the rest', () => {
    const names = Array.from({ length: 41 }, (_, i) => `P${i}`)
    h.state = { ...h.state, phase: 'done', card: { id: 'k', envelope: { dashboard: {} }, plan: null, raw: { spec: { panels: {} } } }, hiddenGone: names }
    const said = String(find(render(), 'ai-draft-hidden-gone')[0].props.children)
    expect(said).toContain('aiChat.plan.hiddenGoneMore')
    expect(said).not.toContain('P40')
  })
})

describe('the plan of a draft that changes a saved dashboard', () => {
  it('says nothing of "Others can", which stays as saved', () => {
    const plan = { panels: [], variables: [], fields: [{ field: 'visibility' }, { field: 'edit_access' }] }
    h.state = { ...h.state, phase: 'done', plan }
    const fields = (saved: boolean) => {
      fakeUnmount()
      const tree = fakeRender(() => DraftBox({ cluster: 'c1', scopeCluster: '*', names: ALL_NAMES, onUse: vi.fn(), saved }))
      return (elementsOf(tree, (p) => !!p.plan) as El[])[0].props.plan as typeof plan
    }
    expect(fields(false).fields.map((f) => f.field)).toEqual(['visibility', 'edit_access'])
    expect(fields(true).fields.map((f) => f.field)).toEqual(['visibility'])
  })
})
