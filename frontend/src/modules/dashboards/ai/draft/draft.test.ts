import { describe, expect, it } from 'vitest'

import { API_VERSION, type Dashboard } from '../../model'
import type { DashboardPlan } from '@/components/dashboardPlan'
import { DRAFT_PERMISSION, draftOffered, fixOffered, overwrites, SESSION_GONE, failingPanels, fitPanels, mergeDraft, pickCard, refusalKey, saveMessage, stepOf, type DraftOffer } from './draft'

const WRITE = 'resource.dashboard.write'
const ok: DraftOffer = {
  ai: 'on', modulesOn: ['dashboards'], matrix: { c1: [DRAFT_PERMISSION, WRITE] },
  me: { permissions_matrix: { c1: [DRAFT_PERMISSION, WRITE] } }, cluster: 'c1', panels: 0,
}

describe('when the AI box is drawn', () => {
  it('draws it when everything is there', () => expect(draftOffered(ok)).toBe(true))
  it.each([
    ['AI off', { ai: 'off' as const }],
    ['AI not known yet', { ai: 'wait' as const }],
    ['the module off', { modulesOn: [] }],
    ['no tool permission', { matrix: { c1: [WRITE] }, me: { permissions_matrix: { c1: [WRITE] } } }],
    ['no write', { matrix: { c1: [DRAFT_PERMISSION] }, me: { permissions_matrix: { c1: [DRAFT_PERMISSION] } } }],
    ['a grant limited to namespaces', { me: { permissions_matrix: { c1: [DRAFT_PERMISSION, WRITE] }, cluster_namespaces: { c1: ['prod'] } } }],
    ['a panel already there', { panels: 1 }],
  ])('does not draw it with %s', (_name, over) => {
    expect(draftOffered({ ...ok, ...over })).toBe(false)
  })
})

describe('the card the draft stands on', () => {
  const call = (approval_id: string, approval_status: string, fn = 'dashboards_create') => ({ function: fn, approval_id, approval_status })
  it('is the last waiting create', () => {
    expect(pickCard([call('a', 'pending'), call('b', 'pending')])?.id).toBe('b')
  })
  it('skips a replaced, a rejected and another tool', () => {
    expect(pickCard([call('a', 'pending'), call('b', 'expired'), call('c', 'rejected'), call('d', 'pending', 'k8s_apply_manifest')])?.id).toBe('a')
  })
  it('is none without a waiting create', () => {
    expect(pickCard([call('a', 'expired')])).toBeNull()
    expect(pickCard(undefined)).toBeNull()
  })
})

describe('the progress step', () => {
  it('names the step of the last call', () => {
    expect(stepOf(undefined)).toBe('start')
    expect(stepOf([{ function: 'prometheus_labels' }])).toBe('metrics')
    expect(stepOf([{ function: 'dashboards_search' }])).toBe('search')
    expect(stepOf([{ function: 'dashboards_create' }])).toBe('check')
    expect(stepOf([{ function: 'k8s_get_resources' }])).toBe('cluster')
  })
})

const doc = (over: Partial<Dashboard['metadata']> = {}, panels: Dashboard['spec']['panels'] = {}): Dashboard => ({
  apiVersion: API_VERSION, kind: 'Dashboard',
  metadata: { name: '', title: '', scope: { cluster: '*' }, ...over },
  spec: { time: { from: 'now-6h', to: 'now' }, panels, layout: { items: [] } },
})

describe('what the draft brings into the editor', () => {
  const draft = doc({ name: 'nodes', title: 'Nodes', tags: ['node'], scope: { cluster: 'c9' } }, { p1: { kind: 'stat', title: 'x', queries: [] } as never })
  it('takes the spec whole and the empty title, name and tags', () => {
    const merged = mergeDraft(doc(), draft)
    expect(merged.spec).toBe(draft.spec)
    expect(merged.metadata).toMatchObject({ name: 'nodes', title: 'Nodes', tags: ['node'], scope: { cluster: '*' } })
  })
  it('keeps what the person wrote and chose', () => {
    const merged = mergeDraft(doc({ title: 'Mine', name: 'mine', tags: ['a'], folder: 'ops', scope: { cluster: 'c1' } }), draft)
    expect(merged.metadata).toMatchObject({ title: 'Mine', name: 'mine', tags: ['a'], folder: 'ops', scope: { cluster: 'c1' } })
    expect(merged.spec).toBe(draft.spec)
  })
})

describe('the save message', () => {
  it('is the words with the card id head and at most 255 letters', () => {
    expect(saveMessage('00000000-e2e-draft-0001', (id) => `from ${id}`)).toBe('from 00000000')
    expect(saveMessage('x', () => 'y'.repeat(400))).toHaveLength(255)
  })
})

describe('the panels a draft without a card names', () => {
  const q = (check: string) => ({ refId: 'A', store: 'prometheus', expr: 'x', check, series: 0 })
  const panel = (id: string, title: string, queries: ReturnType<typeof q>[], problem?: string) => ({ id, title, kind: 'stat', unit: '', queries, ...(problem ? { problem } : {}) })
  const plan = (panels: ReturnType<typeof panel>[]) => ({ panels }) as unknown as DashboardPlan

  it('lists a panel with a problem, or with one query in a problem check, by title then id', () => {
    expect(failingPanels(plan([
      panel('a', 'Fine', [q('ok')]),
      panel('b', 'One bad of two', [q('ok'), q('empty')]),
      panel('c', '', [q('error')]),
      panel('d', 'Own problem', [q('ok')], 'schema'),
    ]))).toEqual(['One bad of two', 'c', 'Own problem'])
  })
  it('lists none for a plan of ok panels, and for no plan', () => {
    expect(failingPanels(plan([panel('a', 'A', [q('ok')])]))).toEqual([])
    expect(failingPanels(null)).toEqual([])
  })
})

describe('the words of a refusal', () => {
  it.each([[403], [409], [429]])('%i has its key', (s) => expect(refusalKey(s, 'x')).toBe(`dashboards.ai.draft.refused.${s}`))
  it('a 404 is the module off or the session gone, by the detail', () => {
    expect(refusalKey(404, 'the dashboards module is off')).toBe('dashboards.ai.draft.refused.404')
    expect(refusalKey(404, 'Session not found')).toBe(SESSION_GONE)
    expect(refusalKey(404, 'something else')).toBeNull()
  })
  it('a 503 is the audit store only when the detail says so', () => {
    expect(refusalKey(503, 'audit unavailable')).toBe('dashboards.ai.draft.refused.503')
    expect(refusalKey(503, 'the server is stopping')).toBe('dashboards.ai.draft.refused.wait')
  })
  it.each([[400], [500], [undefined]])('%s has none', (s) => expect(refusalKey(s)).toBeNull())
})

describe('the message that leaves failing panels out', () => {
  const build = (p: string) => `without ${p}`
  it('keeps every title when it fits', () => expect(fitPanels(['a', 'b'], build)).toBe('without a, b'))
  it('leaves titles out, counting them, until it is within the limit', () => {
    const titles = Array.from({ length: 200 }, (_, i) => `panel number ${i}`)
    const out = fitPanels(titles, build)
    expect(out.length).toBeLessThanOrEqual(1500)
    expect(out).toMatch(/ \+\d+$/)
  })
})

describe('a change put into an editor', () => {
  const dash = (title: string, tags: string[] | undefined, ids: string[] = ['a']) => ({ apiVersion: 'v', kind: 'Dashboard', metadata: { name: 'n', title, ...(tags ? { tags } : {}), scope: { cluster: 'c1' } }, spec: { panels: Object.fromEntries(ids.map((i) => [i, {}])) } }) as never as Dashboard
  const was = dash('Old', ['x'])

  it('takes a title and tags the change made, and keeps what the person typed where it made none', () => {
    expect(mergeDraft(was, dash('New', ['y']), was).metadata).toMatchObject({ title: 'New', tags: ['y'] })
    expect(mergeDraft(was, dash('Old', undefined), was).metadata.tags).toBeUndefined()
    expect(mergeDraft(dash('Typed', ['mine']), dash('Old', ['x']), was).metadata).toMatchObject({ title: 'Typed', tags: ['mine'] })
    // with no origin, a new draft: the editor's own stay
    expect(mergeDraft(was, dash('New', ['y'])).metadata).toMatchObject({ title: 'Old', tags: ['x'] })
  })

  it('is asked about only when it would write over a change made since the request', () => {
    const draft = dash('Old', ['x'], ['b'])
    expect(overwrites(was, was, draft, was)).toBe(false)
    expect(overwrites(dash('Old', ['x'], ['a', 'c']), was, draft, was)).toBe(true)
    // a title typed since is kept by a change that did not rename, and lost to one that did
    expect(overwrites(dash('Typed', ['x']), was, draft, was)).toBe(false)
    expect(overwrites(dash('Typed', ['x']), was, dash('New', ['x']), was)).toBe(true)
    expect(overwrites(dash('Old', ['mine']), was, dash('Old', ['y']), was)).toBe(true)
  })

  it('takes a description the change made or emptied, and asks before writing over a typed one', () => {
    const told = (description?: string) => ({ ...was, metadata: { ...was.metadata, ...(description ? { description } : {}) } })
    expect(mergeDraft(told('old'), told('new'), told('old')).metadata.description).toBe('new')
    expect(mergeDraft(told('old'), told(), told('old')).metadata.description).toBeUndefined()
    expect(mergeDraft(told('typed'), told('old'), told('old')).metadata.description).toBe('typed')
    expect(overwrites(told('typed'), told('old'), told('new'), told('old'))).toBe(true)
  })

  it('is offered on a dashboard with panels of the console\'s cluster or of every cluster', () => {
    const offer = { ai: 'on' as const, modulesOn: ['dashboards'], matrix: ok.matrix, me: ok.me, cluster: 'c1', panels: 2 }
    const yes = fixOffered({ ...offer, dashboardCluster: '*' })
    expect(yes).toBe(draftOffered({ ...offer, panels: 0 }))
    expect(fixOffered({ ...offer, dashboardCluster: 'c1' })).toBe(yes)
    expect(fixOffered({ ...offer, dashboardCluster: 'c2' })).toBe(false)
    expect(fixOffered({ ...offer, dashboardCluster: '*', panels: 0 })).toBe(false)
  })
})
