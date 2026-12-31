import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { elementsOf, fakeRender, fakeUnmount, textsOf } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${JSON.stringify(o)}` : key) }) }))

const perm = vi.hoisted(() => ({ read: true, write: true, namespaces: null as string[] | null }))
const nav = vi.hoisted(() => vi.fn())
const calls = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), create: vi.fn(), remove: vi.fn() }))
vi.mock('@/hooks/usePermission', () => ({
  usePermission: () => ({ has: (p: string) => (p.endsWith('.read') ? perm.read : perm.write), namespacesOn: () => perm.namespaces }),
}))
vi.mock('react-router-dom', () => ({ useLocation: () => ({ pathname: '/logs', search: '?store=loki&from=now-6h&to=now&namespace=web&kind=logs' }), useNavigate: () => nav }))
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: { id: 'u1' } }) }))
vi.mock('@/services/api', () => ({ api: { me: vi.fn() } }))
vi.mock('./api', () => ({ savedViewsApi: calls }))
vi.mock('@/hooks/useDismiss', () => ({ useDismiss: () => {} }))

import SavedViewTools from './SavedViewTools'
import { defaultTitle, openSearch, signalOf, stateFrom, stateRefusal, titleToSend, viewsGate } from './savedViews'
import type { CompletionSource } from '../source'

const source = { scope: { cluster: 'c1', source: 'logs-a' } } as unknown as CompletionSource

const draw = (value = '{app="web"}', src: CompletionSource = source) => fakeRender(() => SavedViewTools({ store: 'loki', source: src, value }))
const buttons = (tree: unknown, testId: string) => elementsOf(tree, (p) => p['data-testid'] === testId)
const flush = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  perm.read = true
  perm.write = true
  perm.namespaces = null
  for (const f of Object.values(calls)) f.mockReset()
  nav.mockReset()
})
afterEach(() => fakeUnmount())

describe('what a saved view keeps and where it opens', () => {
  it('names the signal of each store', () => {
    expect(['prometheus', 'loki', 'victorialogs', 'tempo'].map((s) => signalOf(s as never))).toEqual(['metrics', 'logs', 'logs', 'traces'])
  })

  it('takes the range, kind and one valid namespace from the address, and the query from the box', () => {
    const p = new URLSearchParams('store=loki&expr=old&from=now-6h&to=now&namespace=web&kind=logs')
    expect(stateFrom('loki', '{a="b"}', 'logs-a', p)).toEqual({ store: 'loki', expr: '{a="b"}', source: 'logs-a', from: 'now-6h', to: 'now', kind: 'logs', namespace: 'web' })
    expect(stateFrom('prometheus', 'up', '', new URLSearchParams('namespace=web'))).toEqual({ store: 'prometheus', expr: 'up', source: '', from: 'now-1h', to: 'now' })
  })

  it('refuses an empty query and a state over 16 KiB, and trims or refuses a title', () => {
    const base = stateFrom('loki', 'x', '', new URLSearchParams())
    expect(stateRefusal(base)).toBeNull()
    expect(stateRefusal({ ...base, expr: '  ' })).toBe('empty')
    expect(stateRefusal({ ...base, expr: 'x'.repeat(17000) })).toBe('tooBig')
    expect(titleToSend('  a  ')).toBe('a')
    expect(titleToSend('   ')).toBeNull()
    expect(titleToSend('é'.repeat(100))).toBe('é'.repeat(100))
    expect(titleToSend('x'.repeat(101))).toBeNull()
    expect(defaultTitle(`${'x'.repeat(80)}\nsecond`)).toHaveLength(60)
  })

  it('opens a view with the keys Explore writes for a run, on the cluster it was kept on', () => {
    const search = openSearch({ cluster: 'c1', state: { store: 'loki', expr: '{a="b"}', from: 'now-6h', to: 'now', namespace: 'web' } })
    const p = new URLSearchParams(search)
    expect([p.get('cluster'), p.get('store'), p.get('expr'), p.get('from'), p.get('to'), p.get('namespace'), p.get('kind')]).toEqual(['c1', 'loki', '{a="b"}', 'now-6h', 'now', 'web', null])
    expect(new URLSearchParams(openSearch({ cluster: '*', state: { expr: 'up' } })).has('cluster')).toBe(false)
  })

  it('opens a view on the named store it was kept on, and writes no source for the default store', () => {
    const named = new URLSearchParams(openSearch({ cluster: 'c1', state: { store: 'prometheus', source: 'b', expr: 'up' } }))
    expect(named.get('source')).toBe('b')
    expect(new URLSearchParams(openSearch({ cluster: 'c1', state: { store: 'prometheus', source: '', expr: 'up' } })).has('source')).toBe(false)
  })

  it('shows nothing without read on the cluster or a grant limited to no namespace, and saves only for a writer not limited to namespaces', () => {
    const on = { read: true, write: true, namespaces: null }
    expect(viewsGate(on, 'c1')).toEqual({ list: true, save: true })
    expect(viewsGate(on, undefined)).toEqual({ list: false, save: false })
    expect(viewsGate({ ...on, read: false }, 'c1')).toEqual({ list: false, save: false })
    expect(viewsGate({ ...on, namespaces: [] }, 'c1')).toEqual({ list: false, save: false })
    expect(viewsGate({ ...on, namespaces: ['web'] }, 'c1')).toEqual({ list: true, save: false })
    expect(viewsGate({ ...on, write: false }, 'c1')).toEqual({ list: true, save: false })
  })
})

describe('the tools under the query box', () => {
  it('reads nothing and writes nothing until a button is pressed', () => {
    const tree = draw()
    expect(buttons(tree, 'explore-save-view')).toHaveLength(1)
    expect(buttons(tree, 'explore-saved-views-toggle')).toHaveLength(1)
    expect(Object.values(calls).map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0])
  })

  it('draws no element for a person who may not read, or without a cluster', () => {
    perm.read = false
    expect(draw()).toBeNull()
    perm.read = true
    expect(draw('q', { scope: undefined } as unknown as CompletionSource)).toBeNull()
    perm.namespaces = []
    expect(draw()).toBeNull()
  })

  it('offers no save to a reader or to a grant limited to namespaces, an enabled one with an empty box, and still the list', () => {
    perm.write = false
    expect(buttons(draw(), 'explore-save-view')).toHaveLength(0)
    expect(buttons(draw(), 'explore-saved-views-toggle')).toHaveLength(1)
    perm.write = true
    perm.namespaces = ['web']
    expect(buttons(draw(), 'explore-save-view')).toHaveLength(0)
    perm.namespaces = null
    expect(buttons(draw(), 'explore-save-view')[0].props.disabled).toBeFalsy()
    const empty = buttons(draw('  '), 'explore-save-view')
    expect(empty).toHaveLength(1)
    expect(empty[0].props.disabled).toBeFalsy()
  })

  it('opens the form with an empty box and answers a save with the state_empty line', async () => {
    let tree = draw('  ')
    ;(buttons(tree, 'explore-save-view')[0].props.onClick as () => void)()
    tree = draw('  ')
    expect(buttons(tree, 'explore-view-save')).toHaveLength(1)
    await (buttons(tree, 'explore-view-save')[0].props.onClick as () => Promise<void>)()
    tree = draw('  ')
    expect(JSON.stringify(elementsOf(tree, (p) => p['data-testid'] === 'explore-view-failed'))).toContain('dashboards.explore.tools.views.state_empty')
    expect(calls.create).not.toHaveBeenCalled()
  })

  it('saves with one write: the cluster, signal, title, visibility and the state of the screen', async () => {
    calls.create.mockResolvedValue({})
    let tree = draw('{app="web"}')
    ;(buttons(tree, 'explore-save-view')[0].props.onClick as () => void)()
    tree = draw('{app="web"}')
    expect(buttons(tree, 'explore-view-title')[0].props.value).toBe('{app="web"}')
    ;(buttons(tree, 'explore-view-title')[0].props.onChange as (e: unknown) => void)({ target: { value: ' Web errors ' } })
    tree = draw('{app="web"}')
    ;(elementsOf(tree, (p) => p.testId === 'explore-view-visibility')[0].props.onChange as (v: string) => void)('shared')
    tree = draw('{app="web"}')
    await (buttons(tree, 'explore-view-save')[0].props.onClick as () => Promise<void>)()
    expect(calls.create).toHaveBeenCalledTimes(1)
    expect(calls.create).toHaveBeenCalledWith({
      cluster: 'c1', signal: 'logs', title: 'Web errors', visibility: 'shared',
      state: { store: 'loki', expr: '{app="web"}', source: 'logs-a', from: 'now-6h', to: 'now', kind: 'logs', namespace: 'web' },
    })
    expect(elementsOf(draw('{app="web"}'), (p) => typeof p.message === 'string').map((n) => n.props.message).join(' ')).toContain('dashboards.explore.tools.views.saved')
  })

  it('does not write for an empty title, and shows the service\'s refusal of a write', async () => {
    let tree = draw()
    ;(buttons(tree, 'explore-save-view')[0].props.onClick as () => void)()
    tree = draw()
    ;(buttons(tree, 'explore-view-title')[0].props.onChange as (e: unknown) => void)({ target: { value: '   ' } })
    tree = draw()
    await (buttons(tree, 'explore-view-save')[0].props.onClick as () => Promise<void>)()
    expect(calls.create).not.toHaveBeenCalled()
    ;(buttons(draw(), 'explore-view-title')[0].props.onChange as (e: unknown) => void)({ target: { value: 'ok' } })
    calls.create.mockRejectedValue({ response: { data: { detail: 'A view with this title exists' } } })
    await (buttons(draw(), 'explore-view-save')[0].props.onClick as () => Promise<void>)()
    expect(textsOf(draw()).join(' ')).toContain('A view with this title exists')
  })

  it('lists the views of this cluster and signal when opened, and opens one on its own address', async () => {
    calls.list.mockResolvedValue({ items: [{ id: 'v1', title: 'Web', signal: 'logs', cluster: 'c1', visibility: 'shared', owner_user_id: 'u1', updated_at: '' }] })
    calls.get.mockResolvedValue({ cluster: 'c1', state: { store: 'loki', expr: '{a="b"}', from: 'now-1h', to: 'now' } })
    ;(buttons(draw(), 'explore-saved-views-toggle')[0].props.onClick as () => void)()
    draw()
    await flush()
    const tree = draw()
    expect(calls.list).toHaveBeenCalledTimes(1)
    expect(calls.list.mock.calls[0][0]).toEqual({ cluster: 'c1', signal: 'logs' })
    expect(buttons(tree, 'explore-saved-row')).toHaveLength(1)
    expect(buttons(tree, 'explore-saved-remove')).toHaveLength(1)
    const row = buttons(tree, 'explore-saved-row')[0]
    const open = elementsOf(row, (p) => typeof p.onPress === 'function')[0]
    expect(textsOf(open)).toContain('Web')
    await (open.props.onPress as () => Promise<void>)()
    expect(nav).toHaveBeenCalledTimes(1)
    expect(nav.mock.calls[0][0].pathname).toBe('/logs')
    expect(new URLSearchParams(nav.mock.calls[0][0].search).get('expr')).toBe('{a="b"}')
  })

  it('does not bring the person back when the view answers after the screen was left', async () => {
    let answer: (v: unknown) => void = () => {}
    calls.list.mockResolvedValue({ items: [{ id: 'v1', title: 'Web', signal: 'logs', cluster: 'c1', visibility: 'shared', owner_user_id: 'u1', updated_at: '' }] })
    calls.get.mockReturnValue(new Promise((r) => { answer = r }))
    ;(buttons(draw(), 'explore-saved-views-toggle')[0].props.onClick as () => void)()
    draw()
    await flush()
    const open = elementsOf(buttons(draw(), 'explore-saved-row')[0], (p) => typeof p.onPress === 'function')[0]
    expect(textsOf(open)).toContain('Web')
    const done = (open.props.onPress as () => Promise<void> | void)()
    fakeUnmount()
    answer({ cluster: 'c1', state: { store: 'loki', expr: 'x' } })
    await done
    await flush()
    expect(nav).not.toHaveBeenCalled()
  })

  it('offers the removal of another person\'s view to nobody, and asks twice before it removes', async () => {
    calls.list.mockResolvedValue({ items: [
      { id: 'v1', title: 'Mine', signal: 'logs', cluster: 'c1', visibility: 'private', owner_user_id: 'u1', updated_at: '' },
      { id: 'v2', title: 'Theirs', signal: 'logs', cluster: 'c1', visibility: 'shared', owner_user_id: 'u2', updated_at: '' },
    ] })
    calls.remove.mockResolvedValue(undefined)
    ;(buttons(draw(), 'explore-saved-views-toggle')[0].props.onClick as () => void)()
    draw()
    await flush()
    let tree = draw()
    expect(buttons(tree, 'explore-saved-remove')).toHaveLength(1)
    ;(buttons(tree, 'explore-saved-remove')[0].props.onClick as () => void)()
    expect(calls.remove).not.toHaveBeenCalled()
    tree = draw()
    await (buttons(tree, 'explore-saved-remove-confirm')[0].props.onClick as () => Promise<void>)()
    expect(calls.remove).toHaveBeenCalledWith('v1')
  })
  it('offers the removal of another person\'s view where the service says so (an administrator)', async () => {
    calls.list.mockResolvedValue({ items: [
      { id: 'v2', title: 'Theirs', signal: 'logs', cluster: 'c1', visibility: 'shared', owner_user_id: 'u2', can_delete: true, updated_at: '' },
      { id: 'v3', title: 'Kept', signal: 'logs', cluster: 'c1', visibility: 'shared', owner_user_id: 'u1', can_delete: false, updated_at: '' },
    ] })
    let tree = draw()
    ;(buttons(tree, 'explore-saved-views-toggle')[0].props.onClick as () => void)()
    await flush()
    draw()
    await flush()
    tree = draw()
    expect(buttons(tree, 'explore-saved-row')).toHaveLength(2)
    expect(buttons(tree, 'explore-saved-remove')).toHaveLength(1)
  })
})

describe('the files', () => {
  it('keep the views out of the AI and out of the browser history', () => {
    for (const f of ['savedViews.ts', 'SavedViewTools.tsx', 'api.ts']) {
      const text = readFileSync(new URL(`./${f}`, import.meta.url), 'utf8')
      expect(text, f).not.toMatch(/from '[^']*(exploreAi|ExploreAssist|\/ai\/|chat|\/history)/)
    }
  })
})
