import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const post = vi.hoisted(() => vi.fn())

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@/services/api/client', () => ({ client: { post } }))
vi.mock('@/utils/uiLang', () => ({ uiLang: () => 'en' }))

import { ADHOC_MAX, formatUrlFilter, layerFilters, parseUrlFilters, sendable, type AdhocFilter } from '../adhoc'
import type { VariableTarget } from '../panels/valueFilters'
import { ALL } from '../variables'
import cases from './screenActions.cases.json'
import { applyActions, REGISTERED, requestBody, VIEW_ACTIONS, type EditorDraft, type RequestInput, type ScreenAction } from './assist'
import { applyViewActions, changesOf, mergeRecord, NO_RECORD, numberedFilters, undoOf, viewBody, type ViewScreen } from './viewActions'
import { useViewActions, type ViewActionsInput } from './useViewActions'
import { panelForm } from '../edit/draft'

// The AI help's two actions on a dashboard's view, "add a filter" and "pick a variable": the cases the server runs too
// (screenActions.cases.json `viewCases`), what a press sends, one undo that puts the view back, and no value in the
// request's filter list or in what the floating chat is told.

const targets: VariableTarget[] = cases.view.variables.map((v) => ({ name: v.name, label: v.label, value: v.value, options: v.options, fallback: v.value }))
const screen = (over: Partial<ViewScreen> = {}): ViewScreen => ({ filters: [], base: [], targets, ...over })

describe('the actions the view registers', () => {
  it('are the ones the server knows, and the panel editor neither offers nor applies them', () => {
    expect([...VIEW_ACTIONS]).toEqual(['add_filter', 'set_variable'])
    expect(VIEW_ACTIONS.every((id) => REGISTERED.includes(id))).toBe(true)
    const input = { task: 'adjust', text: 'x', panel: { kind: 'timeseries', title: '', unit: '', queries: [], thresholds: [], suggested: [], error: '', empty: false }, time: { from: 'now-1h', to: 'now' }, window: null, metrics: [], labels: [], answers: {}, dashboardId: 'd', tries: 0, lang: 'en' } as unknown as RequestInput
    expect(requestBody(input).actions).not.toContain('add_filter')
    expect(requestBody(input).actions).not.toContain('set_variable')
    const draft: EditorDraft = { form: panelForm({ kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] }), place: { section: 0, x: '0', y: '0', w: '6', h: '4' }, time: { from: 'now-1h', to: 'now' } }
    const r = applyActions(draft, [{ id: 'add_filter', args: { key: 'namespace', op: '=', value: 'web' } }], { suggested: [] })
    expect(r.refused).toEqual([{ id: 'add_filter', reason: 'not_for_the_editor' }])
    expect(JSON.stringify(r.draft)).toBe(JSON.stringify(draft))
  })

  it.each(cases.viewCases)('$action.id: ok $ok $reason', ({ action, ok, reason }) => {
    const r = applyViewActions(screen(), [action as ScreenAction])
    if (ok) {
      expect(r.refused).toEqual([])
      expect(r.changes).toHaveLength(1)
    } else {
      expect(r.refused).toEqual([{ id: action.id, reason }])
      expect(r.changes).toEqual([])
      expect(r.filters).toEqual([])
      expect(r.variables).toEqual([])
    }
  })
})

describe('applying the actions to the view', () => {
  it('adds a filter through setFilter, picks a variable value, and says each change', () => {
    const r = applyViewActions(screen(), [
      { id: 'add_filter', args: { key: 'namespace', op: '=', value: 'api' } },
      { id: 'set_variable', args: { name: 'env', value: 'dev' } },
    ])
    expect(r.filters).toEqual([{ key: 'namespace', operator: '=', value: 'api' }])
    expect(r.variables).toEqual([{ name: 'env', before: ['prod'], after: ['dev'] }])
    expect(r.changes).toEqual([{ kind: 'filter', key: 'namespace', operator: '=', value: 'api' }, { kind: 'variable', name: 'env', before: ['prod'], after: ['dev'] }])
  })

  it('goes through the filter checks: a filter already on, the opposite of a base filter and the eight at most', () => {
    const on: AdhocFilter = { key: 'namespace', operator: '=', value: 'api' }
    expect(applyViewActions(screen({ filters: [on] }), [{ id: 'add_filter', args: { key: 'namespace', op: '=', value: 'api' } }]).changes).toEqual([])
    const base: AdhocFilter = { key: 'namespace', operator: '=', value: 'web' }
    expect(applyViewActions(screen({ base: [base] }), [{ id: 'add_filter', args: { key: 'namespace', op: '!=', value: 'web' } }]).refused).toEqual([{ id: 'add_filter', reason: 'filter_refused' }])
    const full = Array.from({ length: ADHOC_MAX }, (_, i) => ({ key: `k${i}`, operator: '=', value: 'v' }))
    const r = applyViewActions(screen({ filters: full }), [{ id: 'add_filter', args: { key: 'namespace', op: '=', value: 'api' } }])
    expect(r.refused).toEqual([{ id: 'add_filter', reason: 'filter_refused' }])
    expect(r.filters).toBe(full)
  })

  it('a value outside the choices is refused whichever label or variable it is for, and a later good action still goes in', () => {
    const r = applyViewActions(screen(), [
      { id: 'add_filter', args: { key: 'namespace', op: '=', value: 'kube-system' } },
      { id: 'set_variable', args: { name: 'env', value: 'staging' } },
      { id: 'add_filter', args: { key: 'env', op: '!=', value: 'dev' } },
    ])
    expect(r.refused.map((x) => x.reason)).toEqual(['value_not_listed', 'value_not_listed'])
    expect(r.filters).toEqual([{ key: 'env', operator: '!=', value: 'dev' }])
  })

  it('the filter the AI adds is the address entry a hand-added one is', () => {
    const r = applyViewActions(screen(), [{ id: 'add_filter', args: { key: 'namespace', op: '!=', value: 'web' } }])
    expect(r.filters.map(formatUrlFilter)).toEqual(['namespace|!=|web'])
    expect(parseUrlFilters(r.filters.map(formatUrlFilter))).toEqual(r.filters)
  })

  it('the request carries the bar\'s choices and the filters\' keys and operators, no cluster and no filter value', () => {
    const body = viewBody({ text: 'only api', screen: screen({ filters: [{ key: 'pod', operator: '=', value: 'secret-pod' }] }), dashboardId: 'd1', time: { from: 'now-1h', to: 'now' }, lang: 'en' })
    expect(body.task).toBe('adjust_view')
    expect(body.actions).toEqual(['add_filter', 'set_variable', 'remove_filter'])
    expect(body.view.filters).toEqual([{ key: 'pod', operator: '=' }])
    // the choice the words hold comes first
    expect(body.view.variables[0]).toEqual({ name: 'ns', label: 'namespace', options: ['api', 'web'], value: ['web'] })
    expect(JSON.stringify(body)).not.toContain('secret-pod')
    expect(JSON.stringify(body)).not.toMatch(/"cluster"/)
    // what the floating chat is told of the filters in effect stays key and operator
    expect(JSON.stringify(layerFilters(sendable([{ key: 'namespace', operator: '=', value: 'api' }]).ok))).not.toContain('api')
  })
})

describe('the request of a view press', () => {
  it('has no panel, and the choices are cut to fit the server\'s request limit instead of the whole press being refused', () => {
    const wide: VariableTarget[] = Array.from({ length: 6 }, (_, v) => ({ name: `v${v}`, label: `l${v}`, value: [], fallback: [], options: Array.from({ length: 200 }, (_, i) => `${'x'.repeat(200)}-${v}-${i}`) }))
    const body = viewBody({ text: 'x', screen: screen({ targets: wide }), dashboardId: 'd', time: { from: 'now-1h', to: 'now' }, lang: 'en' })
    expect('panel' in body).toBe(false)
    expect(JSON.stringify(body).length).toBeLessThan(60_000)
    expect(body.view.variables.every((v) => v.options.length > 0)).toBe(true)
  })

  it('a later press that takes out the AI\'s own filter leaves nothing for an undo to bring back (namespace = web, then namespace != web)', () => {
    const web = { key: 'namespace', operator: '=', value: 'web' }
    const notWeb = { key: 'namespace', operator: '!=', value: 'web' }
    const first = applyViewActions(screen(), [{ id: 'add_filter', args: { key: 'namespace', op: '=', value: 'web' } }])
    const second = applyViewActions(screen({ filters: first.filters }), [{ id: 'add_filter', args: { key: 'namespace', op: '!=', value: 'web' } }])
    expect(second.removed).toEqual([web])
    const rec = mergeRecord(mergeRecord(NO_RECORD, first), second)
    expect(rec).toEqual({ added: [notWeb], removed: [], variables: [] })
    expect(undoOf(rec, screen({ filters: second.filters }))).toEqual({ write: { filters: [] }, kept: 0 })
  })

  it('a filter the AI took out comes back only while the filter that took it out is still there, and within the limits', () => {
    const human = { key: 'namespace', operator: '!=', value: 'web' }
    const ai = { key: 'namespace', operator: '=', value: 'web' }
    const other = { key: 'namespace', operator: '=', value: 'api' }
    const rec = { added: [ai, other], removed: [human], variables: [] }
    // the person took the AI's namespace = web off: the filter the AI took out stays out, and the other AI filter still goes
    expect(undoOf(rec, screen({ filters: [other] }))).toEqual({ write: { filters: [] }, kept: 1 })
    // both still there: both go, the person's filter comes back
    expect(undoOf(rec, screen({ filters: [ai, other] }))).toEqual({ write: { filters: [human] }, kept: 0 })
    // the eight at most hold on the way back: with a base filter counted, the filter does not return
    const seven = Array.from({ length: ADHOC_MAX - 1 }, (_, i) => ({ key: `k${i}`, operator: '=', value: 'v' }))
    const base = [{ key: 'b', operator: '=', value: 'v' }]
    expect(undoOf({ added: [ai], removed: [human], variables: [] }, screen({ filters: [ai, ...seven], base })).write?.filters).toEqual(seven)
    expect(undoOf({ added: [ai], removed: [human], variables: [] }, screen({ filters: [ai, ...seven] })).write?.filters).toEqual([...seven, human])
  })

  it('a large view is cut in linear time, picked values count in the size, and the request fits', () => {
    const bigOf = (n: number): VariableTarget[] => Array.from({ length: n }, (_, v) => ({ name: `v${v}`, label: `l${v}`, value: [], fallback: [], options: Array.from({ length: 200 }, (_, i) => `${'x'.repeat(240)}-${v}-${i}`.slice(0, 250)) }))
    const big = bigOf(20)
    // linear: four times the variables take about four times as long, whatever the machine's speed (the best of five, after one warm-up)
    const timeOf = (n: number): number => {
      const targets = bigOf(n)
      viewBody({ text: 'x', screen: screen({ targets }), dashboardId: 'd', time: { from: 'now-1h', to: 'now' }, lang: 'en' })
      let best = Infinity
      for (let run = 0; run < 5; run++) {
        const t0 = performance.now()
        viewBody({ text: 'x', screen: screen({ targets }), dashboardId: 'd', time: { from: 'now-1h', to: 'now' }, lang: 'en' })
        best = Math.min(best, performance.now() - t0)
      }
      return best
    }
    const t10 = timeOf(10)
    const t40 = timeOf(40)
    console.info(`viewBody 10 variables: ${t10.toFixed(1)} ms, 40 variables: ${t40.toFixed(1)} ms`)
    expect(t40 / Math.max(t10, 0.05)).toBeLessThan(8)
    expect(t40).toBeLessThan(2000)
    const body = viewBody({ text: 'x', screen: screen({ targets: big }), dashboardId: 'd', time: { from: 'now-1h', to: 'now' }, lang: 'en' })
    expect(JSON.stringify(body).length).toBeLessThan(60_000)
    const picked: VariableTarget[] = [{ name: 'm', label: 'm', options: [], fallback: [], value: Array.from({ length: 200 }, (_, i) => `${'y'.repeat(250)}${i}`.slice(0, 256)) }]
    expect(JSON.stringify(viewBody({ text: 'x', screen: screen({ targets: picked }), dashboardId: 'd', time: { from: 'now-1h', to: 'now' }, lang: 'en' })).length).toBeLessThan(60_000)
  })

  it('records and undoes by what is still the AI\'s (the pure rule)', () => {
    const s = screen({ filters: [{ key: 'namespace', operator: '=', value: 'api' }] })
    const rec = { added: [{ key: 'namespace', operator: '=', value: 'api' }], removed: [{ key: 'namespace', operator: '!=', value: 'api' }], variables: [] }
    expect(undoOf(rec, s)).toEqual({ write: { filters: [{ key: 'namespace', operator: '!=', value: 'api' }] }, kept: 0 })
    // the person took the AI's filter off: nothing is left to undo, and nothing of the AI's comes back
    expect(undoOf(rec, screen())).toEqual({ write: null, kept: 1 })
  })
})

describe('the wiring', () => {
  const dir = new URL('../', import.meta.url)
  const page = readFileSync(new URL('DashboardViewPage.tsx', dir), 'utf8')
  const actions = readFileSync(new URL('ai/viewActions.ts', dir), 'utf8')
  const hook = readFileSync(new URL('ai/useViewActions.ts', dir), 'utf8')

  it('the AI writes the filters and the variables through the functions a value menu uses, and only on the view, not while editing', () => {
    // (the one write per answer and per undo is held on the mounted page: viewRouter.test.ts)
    expect(page).toMatch(/viewAi\.explain && resolved && !editing && !preview/)
    expect(actions).toMatch(/setFilter\(filters, f, true, screen\.base\)/)
    // the answer's filters put on and taken off, and the undo's restoring: all go through setFilter, never around it
    expect(actions.match(/setFilter\(/g)).toHaveLength(3)
  })

  it('a press is one request that nothing but the person starts, and no value goes to the floating chat from here', () => {
    expect(hook.match(/await postAssist\(/g)).toHaveLength(1)
    // the one effect only notes that the view was left: it starts nothing
    expect(hook.match(/useEffect\(/g)).toHaveLength(1)
    expect(hook).toMatch(/useEffect\(\(\) => \{\s*gone\.current = false\s*return \(\) => \{ gone\.current = true \}\s*\}, \[\]\)/)
    expect(hook).not.toMatch(/useAIContext|setContext|layer/)
  })
})

// ---- one press, applied at once, and one undo --------------------------------------------------------------------------

const tick = () => new Promise((r) => setTimeout(r, 0))

function page() {
  const state = { filters: [] as AdhocFilter[], picked: { ns: ['web'], env: ['prod'] } as Record<string, string[]>, writes: 0 }
  const input: ViewActionsInput = {
    cluster: 'c1', dashboardId: 'd1', time: { from: 'now-1h', to: 'now' },
    get screen() {
      return screen({ filters: state.filters, targets: targets.map((t) => ({ ...t, value: state.picked[t.name] })) })
    },
    apply: (write) => {
      if (write.filters) state.filters = write.filters
      for (const [name, values] of Object.entries(write.variables ?? {})) state.picked[name] = values
      state.writes += 1
    },
  } as ViewActionsInput
  return { state, input }
}

beforeEach(() => {
  fakeUnmount()
  post.mockReset()
})

describe('a press and its undo', () => {
  it('asks nothing until it is run, then applies the checked actions at once and one undo puts the filters and the variable back', async () => {
    const { state, input } = page()
    post.mockResolvedValue({ data: { say: 'ok', actions: [{ id: 'add_filter', args: { key: 'namespace', op: '=', value: 'api' } }, { id: 'set_variable', args: { name: 'env', value: 'dev' } }], dropped: [] } })
    const first = fakeRender(() => useViewActions(input))
    await tick()
    expect(post).not.toHaveBeenCalled()
    await first.run('only api in dev')
    expect(post).toHaveBeenCalledTimes(1)
    const [path, body, config] = post.mock.calls[0]
    expect(path).toBe('/ai/screen-assist')
    expect(config.headers).toEqual({ 'X-Cluster-Name': 'c1' })
    expect(body.task).toBe('adjust_view')
    expect(state.filters).toEqual([{ key: 'namespace', operator: '=', value: 'api' }])
    expect(state.picked.env).toEqual(['dev'])
    const done = fakeRender(() => useViewActions(input))
    expect(done.changes.map((c) => c.kind)).toEqual(['filter', 'variable'])
    done.undo()
    expect(state.filters).toEqual([])
    expect(state.picked.env).toEqual(['prod'])
    expect(state.picked.ns).toEqual(['web'])
    expect(fakeRender(() => useViewActions(input)).changes).toEqual([])
  })

  it('a second press keeps the first "before": one undo goes back to the view before the AI touched it', async () => {
    const { state, input } = page()
    const hook = fakeRender(() => useViewActions(input))
    post.mockResolvedValueOnce({ data: { say: 'a', actions: [{ id: 'set_variable', args: { name: 'env', value: 'dev' } }, { id: 'add_filter', args: { key: 'namespace', op: '=', value: 'api' } }], dropped: [] } })
    await hook.run('one')
    post.mockResolvedValueOnce({ data: { say: 'b', actions: [{ id: 'set_variable', args: { name: 'env', value: 'prod' } }, { id: 'add_filter', args: { key: 'namespace', op: '!=', value: 'web' } }], dropped: [] } })
    await fakeRender(() => useViewActions(input)).run('two')
    expect(state.filters).toHaveLength(2)
    fakeRender(() => useViewActions(input)).undo()
    expect(state.filters).toEqual([])
    expect(state.picked.env).toEqual(['prod'])
  })

  it('an answer is one write, and so is its undo; the model\'s sentence and the tokens are kept for the screen', async () => {
    const { state, input } = page()
    post.mockResolvedValueOnce({ data: { say: 'Only api, in dev.', model: 'm', usage: { total_tokens: 5 }, actions: [{ id: 'add_filter', args: { key: 'namespace', op: '=', value: 'api' } }, { id: 'set_variable', args: { name: 'env', value: 'dev' } }, { id: 'set_variable', args: { name: 'ns', value: 'api' } }], dropped: [] } })
    await fakeRender(() => useViewActions(input)).run('x')
    expect(state.writes).toBe(1)
    const done = fakeRender(() => useViewActions(input))
    expect(done.say).toBe('Only api, in dev.')
    expect(done.model).toBe('m')
    expect(done.usage).toEqual({ total_tokens: 5 })
    done.undo()
    expect(state.writes).toBe(2)
  })

  it('an undo leaves what the person changed after the AI: only entries still as the AI left them go back, and it says how many stayed', async () => {
    const { state, input } = page()
    post.mockResolvedValueOnce({ data: { say: 'ok', actions: [{ id: 'add_filter', args: { key: 'namespace', op: '=', value: 'api' } }, { id: 'set_variable', args: { name: 'env', value: 'dev' } }, { id: 'set_variable', args: { name: 'ns', value: 'api' } }], dropped: [] } })
    await fakeRender(() => useViewActions(input)).run('x')
    // by hand: another filter in, env to dev -> qa
    state.filters = [...state.filters, { key: 'pod', operator: '=', value: 'x' }]
    state.picked.env = ['qa']
    const before = fakeRender(() => useViewActions(input))
    // the list shows what is still the AI's: the filter and ns, not env
    expect(before.changes.map((c) => (c.kind === 'variable' ? `v:${c.name}` : `f:${c.key}`))).toEqual(['f:namespace', 'v:ns'])
    before.undo()
    expect(state.filters).toEqual([{ key: 'pod', operator: '=', value: 'x' }])
    expect(state.picked).toEqual({ ns: ['web'], env: ['qa'] })
    expect(fakeRender(() => useViewActions(input)).kept).toBe(1)
  })

  it('a variable the person changed while the answer was awaited is not overwritten, and is counted', async () => {
    const { state, input } = page()
    let release: (v: unknown) => void = () => {}
    post.mockReturnValueOnce(new Promise((r) => { release = r }))
    const run = fakeRender(() => useViewActions(input)).run('x')
    state.picked.env = ['qa']
    release({ data: { say: 'ok', actions: [{ id: 'set_variable', args: { name: 'env', value: 'dev' } }, { id: 'set_variable', args: { name: 'ns', value: 'api' } }], dropped: [] } })
    await run
    expect(state.picked).toEqual({ ns: ['api'], env: ['qa'] })
    expect(fakeRender(() => useViewActions(input)).refused).toBe(1)
  })

  it('an action the screen refuses again, or one the server dropped, changes nothing and is counted', async () => {
    const { state, input } = page()
    post.mockResolvedValue({ data: { say: 'x', actions: [{ id: 'add_filter', args: { key: 'namespace', op: '=', value: 'nowhere' } }], dropped: [{ id: 'set_variable', reason: 'value_not_listed' }] } })
    await fakeRender(() => useViewActions(input)).run('x')
    const done = fakeRender(() => useViewActions(input))
    expect(state.writes).toBe(0)
    expect(done.refused).toBe(2)
    expect(done.changes).toEqual([])
  })

  it('an answer that is no readable object changes nothing, and a failed request says why', async () => {
    const { state, input } = page()
    post.mockResolvedValueOnce({ data: { say: '', actions: [], dropped: [], invalid: true } })
    await fakeRender(() => useViewActions(input)).run('x')
    expect(fakeRender(() => useViewActions(input)).unreadable).toBe(true)
    post.mockRejectedValueOnce({ response: { data: { detail: 'permission required' } } })
    await fakeRender(() => useViewActions(input)).run('y')
    expect(fakeRender(() => useViewActions(input)).failure).toBe('permission required')
    expect(state.writes).toBe(0)
  })
})

describe('an undo with a filter of several values in the view', () => {
  it('leaves a multi-value filter alone and takes off only the one the AI added', () => {
    const several: AdhocFilter = { key: 'pod', operator: '=|', value: 'a', values: ['a', 'b'] }
    const sameButOne: AdhocFilter = { key: 'pod', operator: '=|', value: 'a', values: ['a', 'c'] }
    const first = applyViewActions(screen({ filters: [several] }), [{ id: 'add_filter', args: { key: 'namespace', op: '=', value: cases.view.variables[0].options[0] } }])
    const rec = mergeRecord(NO_RECORD, first)
    const now = screen({ filters: first.filters })
    const out = undoOf(rec, now)
    expect(first.filters).toContainEqual(several)
    expect(out.write?.filters ?? first.filters).toEqual([several])
    // two filters that differ only in their values are not taken for one another
    expect(undoOf(mergeRecord(NO_RECORD, { added: [several], removed: [], variables: [] }), screen({ filters: [sameButOne] })).kept).toBe(1)
  })
})

describe('taking filters off, several values and the first value', () => {
  const api: AdhocFilter = { key: 'namespace', operator: '=', value: 'api' }
  const web: AdhocFilter = { key: 'namespace', operator: '!=', value: 'web' }
  const own: AdhocFilter = { key: 'team', operator: '=', value: 'core' }
  const off = (n: number): ScreenAction => ({ id: 'remove_filter' as ScreenAction['id'], args: { n } })
  const several: VariableTarget[] = [{ name: 'pod', label: 'pod', value: ['a'], options: ['a', 'b', 'c'], fallback: [ALL], multi: true }, { name: 'env', label: 'env', value: ['prod'], options: ['prod', 'dev'], fallback: ['prod'] }]
  const set = (args: Record<string, unknown>): ScreenAction => ({ id: 'set_variable', args })

  it('numbers the viewer\'s filters first and never takes a base one off', () => {
    const s = screen({ filters: [api, web], base: [own] })
    expect(numberedFilters(s).map((f) => [f.filter.key, f.filter.value, f.fixed])).toEqual([['namespace', 'api', false], ['namespace', 'web', false], ['team', 'core', true]])
    const r = applyViewActions(s, [off(3), off(4), off(1), off(2)])
    expect(r.refused.map((x) => x.reason)).toEqual(['fixed_filter', 'unknown_filter'])
    expect(r.filters).toEqual([])
    expect(r.changes.map((c) => c.kind)).toEqual(['unfilter', 'unfilter'])
  })

  it('brings back with one undo every filter it took off, also with none left and across two presses', () => {
    const first = applyViewActions(screen({ filters: [api, web] }), [off(1)])
    const second = applyViewActions(screen({ filters: first.filters }), [off(1)])
    const rec = mergeRecord(mergeRecord(NO_RECORD, first), second)
    expect(changesOf(rec)).toHaveLength(2)
    expect(undoOf(rec, screen({ filters: [] }))).toEqual({ write: { filters: [api, web] }, kept: 0 })
    // one the person has since put on as its opposite stays theirs
    const theirs: AdhocFilter = { ...web, operator: '=' }
    expect(undoOf(rec, screen({ filters: [theirs] }))).toEqual({ write: { filters: [theirs, api] }, kept: 1 })
  })

  it('leaves nothing to undo when a later press puts back what an earlier one took off', () => {
    const first = applyViewActions(screen({ filters: [api] }), [off(1)])
    const second = applyViewActions(screen({ filters: [] }), [{ id: 'add_filter', args: { key: 'namespace', op: '=', value: 'api' } }])
    expect(mergeRecord(mergeRecord(NO_RECORD, first), second)).toEqual(NO_RECORD)
  })

  it('does not overwrite a filter the person changed while the answer was awaited', () => {
    const asked = screen({ filters: [api] })
    expect(applyViewActions(screen({ filters: [] }), [off(1)], { asked }).refused[0].reason).toBe('edited_meanwhile')
    const r = applyViewActions(screen({ filters: [{ ...api, operator: '!=' }] }), [{ id: 'add_filter', args: { key: 'namespace', op: '=', value: 'api' } }], { asked: screen() })
    expect(r.refused[0].reason).toBe('edited_meanwhile')
    expect(r.changes).toEqual([])
  })

  it('picks several values only of a variable that takes several, and goes back to the first value', () => {
    const s = screen({ targets: several })
    expect(applyViewActions(s, [set({ name: 'pod', values: ['a', 'b', 'b'] })]).variables).toEqual([{ name: 'pod', before: ['a'], after: ['a', 'b'] }])
    expect(applyViewActions(s, [set({ name: 'pod', reset: true })]).variables).toEqual([{ name: 'pod', before: ['a'], after: [ALL] }])
    expect(applyViewActions(s, [set({ name: 'env', values: ['prod', 'dev'] }), set({ name: 'pod', values: ['a', 'z'] }), set({ name: 'pod', values: [] })]).refused.map((x) => x.reason))
      .toEqual(['not_multi', 'value_not_listed', 'bad_args'])
    expect(applyViewActions(s, [set({ name: 'env', values: ['dev'] })]).variables).toEqual([{ name: 'env', before: ['prod'], after: ['dev'] }])
  })

  it('sends the filters numbered with a value only of a sent choice, the variables, and the words\' choice first of a long list', () => {
    const many = Array.from({ length: 300 }, (_, i) => `pod-${String(i).padStart(3, '0')}`)
    const targets: VariableTarget[] = [{ name: 'pod', label: 'pod', value: [], options: many, fallback: [], multi: true }]
    const body = viewBody({ text: 'only pod-260', screen: screen({ targets, filters: [{ key: 'pod', operator: '=', value: 'pod-001' }, { key: 'x', operator: '!=|', value: 'a', values: ['a', 'b'] }], base: [{ key: 'team', operator: '=', value: 'hidden' }] }), dashboardId: 'd', time: { from: 'now-1h', to: 'now' }, lang: 'en', timeZone: 'utc' })
    expect(body.view.variables[0].options).toHaveLength(200)
    expect(body.view.variables[0].options[0]).toBe('pod-260')
    expect(body.actions).toContain('remove_filter')
    expect(body.facts).toEqual({
      time_zone: 'UTC',
      filters: [{ n: 1, key: 'pod', op: '=', value: 'pod-001', fixed: false }, { n: 2, key: 'x', op: '!=|', fixed: false }, { n: 3, key: 'team', op: '=', fixed: true }],
      lists: [{ of: 'variable:pod', state: 'ok', cut: true }],
      variables: [{ name: 'pod', multi: true }],
    })
    expect(JSON.stringify(body)).not.toContain('hidden')
  })
})

describe('a press on the view, past the answer\'s actions', () => {
  const eq = (key: string, value: string): AdhocFilter => ({ key, operator: '=', value })
  const off = (n: number) => ({ id: 'remove_filter', args: { n } })
  const answer = (actions: unknown[], more: object = {}) => ({ data: { say: 'x', actions, dropped: [], ...more } })
  const hook = (input: ViewActionsInput) => fakeRender(() => useViewActions(input))

  it('takes off the filter the press numbered, though the list moved while it was awaited, and keeps the notices', async () => {
    const { state, input } = page()
    state.filters = [eq('a', '1'), eq('b', '2')]
    post.mockImplementationOnce(async () => {
      state.filters = [eq('b', '2')]
      return answer([off(2)], { notices: [{ id: 'list_unread' }] })
    })
    await hook(input).run('x')
    expect(state.filters).toEqual([])
    expect(hook(input).notices).toEqual([{ id: 'list_unread' }])
  })

  it('goes back to the value the person put since the last press', async () => {
    const { state, input } = page()
    post.mockResolvedValueOnce(answer([{ id: 'set_variable', args: { name: 'env', value: 'dev' } }]))
    await hook(input).run('x')
    state.picked.env = ['stage']
    const env = targets.find((t) => t.name === 'env')!
    env.options.push('stage')
    post.mockResolvedValueOnce(answer([{ id: 'set_variable', args: { name: 'env', value: 'dev' } }]))
    await hook(input).run('y')
    env.options.pop()
    hook(input).undo()
    expect(state.picked.env).toEqual(['stage'])
  })

  it('counts apart a filter there was no room to put back', async () => {
    const { state, input } = page()
    state.filters = [eq('gone', '1')]
    post.mockResolvedValueOnce(answer([off(1)]))
    await hook(input).run('x')
    state.filters = Array.from({ length: ADHOC_MAX }, (_, i) => eq(`k${i}`, 'v'))
    hook(input).undo()
    expect([hook(input).full, hook(input).kept]).toEqual([1, 0])
  })

  it('sets no variable another one changed by the same answer moves', async () => {
    const { state, input } = page()
    const moving: ViewActionsInput = Object.create(input, { moves: { value: (name: string) => (name === 'env' ? ['ns'] : []) } })
    post.mockResolvedValueOnce(answer([{ id: 'set_variable', args: { name: 'ns', value: targets[0].options[1] } }, { id: 'set_variable', args: { name: 'env', value: 'dev' } }]))
    await hook(moving).run('x')
    expect(state.picked.ns).toEqual(['web'])
    expect(state.picked.env).toEqual(['dev'])
    expect([hook(moving).moved, hook(moving).refused]).toEqual([1, 0])
  })

  it('drops a change that was set back to what it was', () => {
    const one = { added: [], removed: [], variables: [{ name: 'env', before: ['prod'], after: ['dev'] }] }
    expect(mergeRecord(one, { added: [], removed: [], variables: [{ name: 'env', before: ['dev'], after: ['prod'] }] })).toEqual(NO_RECORD)
  })

  it('sends the zone and the named clusters, and asks nothing while the lists are read', async () => {
    const { input } = page()
    post.mockResolvedValue(answer([]))
    const busy: ViewActionsInput = Object.create(input, { loading: { value: true } })
    await hook(busy).run('x')
    expect(post).not.toHaveBeenCalled()
    fakeUnmount()
    const zoned: ViewActionsInput = Object.create(input, { timeZone: { value: 'utc' }, clusters: { value: [{ id: 'c2', display_name: 'blue' }] } })
    await hook(zoned).run('only blue')
    expect(post.mock.calls[0][1].facts).toMatchObject({ time_zone: 'UTC', clusters_named: [{ name: 'blue', is: 'other' }] })
  })

  it('puts a choice that holds a word of the person\'s before the rest of a long list', () => {
    const many = Array.from({ length: 300 }, (_, i) => `svc-${String(i).padStart(3, '0')}`).concat('checkout-canary-v2')
    const list: VariableTarget[] = [{ name: 'app', label: 'app', value: [], options: many, fallback: [] }]
    const body = viewBody({ text: 'only the canary one', screen: screen({ targets: list }), dashboardId: 'd', time: { from: 'now-1h', to: 'now' }, lang: 'en' })
    expect(body.view.variables[0].options[0]).toBe('checkout-canary-v2')
    // and the answer that picks it is taken, though it stands past the choices one request holds
    const picked = applyViewActions(screen({ targets: list }), [{ id: 'set_variable', args: { name: 'app', value: 'checkout-canary-v2' } }])
    expect(picked.variables).toEqual([{ name: 'app', before: [], after: ['checkout-canary-v2'] }])
  })

  it('tells the server that a variable\'s choices were not read, rather than that there are none', () => {
    const list: VariableTarget[] = [{ name: 'app', label: 'app', value: [], options: [], fallback: [], unread: true }]
    const body = viewBody({ text: 'only shop', screen: screen({ targets: list }), dashboardId: 'd', time: { from: 'now-1h', to: 'now' }, lang: 'en' })
    expect(body.facts.lists).toEqual([expect.objectContaining({ of: 'variable:app', state: 'failed' })])
  })
})

describe('names the model asks for of a cut list', () => {
  const many = Array.from({ length: 300 }, (_, i) => `pod-${String(i).padStart(3, '0')}`)
  const hook = (input: ViewActionsInput) => fakeRender(() => useViewActions(input))
  const lookAnswer = { data: { say: 'which', actions: [], dropped: [], notices: [{ id: 'list_cut' }], look_for: [{ list: 'variable:pod', word: 'canary' }] } }
  const view = (target: VariableTarget, search?: ViewActionsInput['search']) => {
    const state = { picked: [] as string[] }
    const input: ViewActionsInput = {
      cluster: 'c1', dashboardId: 'd', time: { from: 'now-1h', to: 'now' }, search,
      screen: screen({ targets: [target] }), apply: (w) => { state.picked = w.variables?.pod ?? [] },
    }
    return { state, input }
  }
  const offered = (input: ViewActionsInput) => hook(input).notices.find((n) => n.action?.id === 'askNames')

  it('shows the ones the screen left out, and asks again only at the press, with them', async () => {
    const { state, input } = view({ name: 'pod', label: 'pod', value: [], options: [...many, 'pod-canary'], fallback: [] })
    post.mockResolvedValueOnce(lookAnswer)
    await hook(input).run('only that one')
    expect(post).toHaveBeenCalledTimes(1)
    expect(offered(input)?.args).toEqual({ names: ['pod-canary'] })
    // the cut was the screen's own: the store's names were read whole
    expect(hook(input).notices.map((n) => n.id)).toEqual(['list_part', 'names_found'])
    post.mockResolvedValueOnce({ data: { say: 'ok', actions: [{ id: 'set_variable', args: { name: 'pod', value: 'pod-canary' } }], dropped: [] } })
    offered(input)!.action!.run()
    await new Promise((r) => setTimeout(r, 0))
    const body = post.mock.calls[1][1]
    expect(body.view.variables[0].options[0]).toBe('pod-canary')
    expect(body.facts.lists).toEqual([{ of: 'variable:pod', state: 'ok', cut: true, looked_for: ['canary'] }])
    expect(state.picked).toEqual(['pod-canary'])
  })

  it('looks in the store when its list is a part, and picks a name only the store holds', async () => {
    const search = vi.fn(async () => ({ names: ['canary-9'], truncated: false }))
    const { state, input } = view({ name: 'pod', label: 'pod', value: [], options: many, fallback: [], cut: true }, search)
    post.mockResolvedValueOnce(lookAnswer)
    await hook(input).run('only that one')
    expect(search).toHaveBeenCalledWith('pod', 'canary')
    expect(hook(input).notices.map((n) => n.id)).toEqual(['list_cut', 'names_found'])
    post.mockResolvedValueOnce({ data: { say: 'ok', actions: [{ id: 'set_variable', args: { name: 'pod', value: 'canary-9' } }], dropped: [] } })
    offered(input)!.action!.run()
    await new Promise((r) => setTimeout(r, 0))
    expect(state.picked).toEqual(['canary-9'])
  })
})

describe('an answer that comes while the variables are read', () => {
  const answer = { data: { say: 'ok', actions: [{ id: 'set_variable', args: { name: 'env', value: 'dev' } }], dropped: [] } }
  const reading = () => {
    const { state, input } = page()
    const is = { loading: false }
    const slow: ViewActionsInput = Object.create(input, { loading: { get: () => is.loading } })
    post.mockImplementationOnce(async () => {
      is.loading = true
      state.picked.env = ['stage']
      return answer
    })
    return { state, is, slow }
  }

  it('waits for them and leaves a value the person picked meanwhile', async () => {
    vi.useFakeTimers()
    const { state, is, slow } = reading()
    const done = fakeRender(() => useViewActions(slow)).run('x')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(state.writes).toBe(0)
    is.loading = false
    await vi.advanceTimersByTimeAsync(100)
    await done
    expect(state.picked.env).toEqual(['stage'])
    expect(fakeRender(() => useViewActions(slow)).late).toBe(false)
    vi.useRealTimers()
  })

  it('applies nothing after ten seconds of reading, and says so', async () => {
    vi.useFakeTimers()
    const { state, slow } = reading()
    const done = fakeRender(() => useViewActions(slow)).run('x')
    await vi.advanceTimersByTimeAsync(10_100)
    await done
    const after = fakeRender(() => useViewActions(slow))
    expect([state.writes, after.late, after.busy, after.changes]).toEqual([0, true, false, []])
    vi.useRealTimers()
  })
})

describe('what a look reads and sends again', () => {
  const hook = (input: ViewActionsInput) => fakeRender(() => useViewActions(input))
  const look = (actions: unknown[] = []) => ({ data: { say: 'x', actions, dropped: [], look_for: [{ list: 'variable:pod', word: 'canary' }] } })
  const pods = Array.from({ length: 201 }, (_, i) => `pod-${i}`)
  const view = (target: VariableTarget, search: ViewActionsInput['search']) => {
    const is = { options: target.options }
    const input = {
      cluster: 'c1', dashboardId: 'd', time: { from: 'now-1h', to: 'now' }, search, apply: () => {},
      get screen() { return screen({ targets: [{ ...target, options: is.options }] }) },
    } as ViewActionsInput
    return { is, input }
  }
  const press = (input: ViewActionsInput) => hook(input).notices.find((n) => n.action?.id === 'askNames')

  it('says nothing of a word it could not read for', async () => {
    const { input } = view({ name: 'pod', label: 'pod', value: [], options: pods, fallback: [], cut: true }, () => undefined)
    post.mockResolvedValueOnce(look())
    await hook(input).run('x')
    expect(hook(input).notices).toEqual([{ id: 'nothing_done' }])
  })

  it('offers what it found with an answer that changed something too', async () => {
    const { input } = view({ name: 'pod', label: 'pod', value: [], options: pods, fallback: [], cut: true }, async () => ({ names: ['canary-1'] }))
    post.mockResolvedValueOnce(look([{ id: 'set_variable', args: { name: 'pod', value: 'pod-1' } }]))
    await hook(input).run('x')
    expect(press(input)?.args).toEqual({ names: ['canary-1'] })
  })

  it('reads no store for a list the screen holds whole', async () => {
    const search = vi.fn(async () => ({ names: [] as string[] }))
    const { input } = view({ name: 'pod', label: 'pod', value: [], options: [...pods, 'canary-2'], fallback: [] }, search)
    post.mockResolvedValueOnce(look())
    await hook(input).run('x')
    expect(search).not.toHaveBeenCalled()
  })

  it('sends no name found among choices that are no longer the screen\'s', async () => {
    const { is, input } = view({ name: 'pod', label: 'pod', value: [], options: pods, fallback: [], cut: true }, async () => ({ names: ['canary-web'] }))
    post.mockResolvedValueOnce(look())
    await hook(input).run('x')
    is.options = ['api-1']
    post.mockResolvedValueOnce({ data: { say: 'x', actions: [{ id: 'set_variable', args: { name: 'pod', value: 'canary-web' } }], dropped: [] } })
    press(input)!.action!.run()
    await new Promise((r) => setTimeout(r, 0))
    expect(post.mock.calls[1][1].view.variables[0].options).toEqual(['api-1'])
    expect(hook(input).changes).toEqual([])
  })

  it('counts as changed by the person a filter the view cannot take back', async () => {
    const { state, input } = page()
    state.filters = [{ key: 'a', operator: '=', value: '1' }]
    post.mockResolvedValueOnce({ data: { say: 'x', actions: [{ id: 'remove_filter', args: { n: 1 } }], dropped: [] } })
    await hook(input).run('x')
    const rec = { added: [], removed: [{ key: 'a', operator: '=', value: '1' } as AdhocFilter], variables: [] }
    expect(undoOf(rec, screen({ base: [{ key: 'a', operator: '!=', value: '1' }] }))).toEqual({ write: null, kept: 1 })
  })
})

describe('an answer that comes after the view was left', () => {
  it('writes no address', async () => {
    const { state, input } = page()
    post.mockImplementationOnce(async () => {
      fakeUnmount()
      return { data: { say: 'ok', actions: [{ id: 'set_variable', args: { name: 'env', value: 'dev' } }], dropped: [] } }
    })
    await fakeRender(() => useViewActions(input)).run('x')
    expect(state.writes).toBe(0)
  })
})
