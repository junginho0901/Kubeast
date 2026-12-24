import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount, textsOf } from '@/testing/fakeHooks'

const api = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn() }))
const listRead = vi.hoisted(() => ({ value: { data: undefined as unknown, isPending: false, isError: false, error: null as unknown } }))
const invalidated = vi.hoisted(() => [] as unknown[])

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${JSON.stringify(o)}` : key) }) }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => listRead.value,
  useQueryClient: () => ({ invalidateQueries: (f: unknown) => { invalidated.push(f) } }),
}))
vi.mock('../api', () => ({ dashboardsApi: api, queryApi: {}, QUERY_BASE: '/obs' }))

import AddToDashboardDialog from './AddToDashboardDialog'
import { Field } from '@/components/ui/Field'
import { addToDashboard, saveFailure, targetsFor } from './addToDashboard'
import type { Dashboard, DashboardSummary, Panel } from '../model'

// "Add to dashboard" through the dashboards API alone (dashboards-service's create and update, with their permission
// check and audit row): the documents it sends, the answers it says, and the window's steps by keyboard-reachable
// controls, against fake answers of the service.

const panel: Panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] }
const existing: Dashboard = {
  apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
  metadata: { id: 'd1', name: 'web', title: 'Web', scope: { cluster: 'kind-a' }, version: 7 },
  spec: { time: { from: 'now-6h', to: 'now' }, panels: { cpu: { kind: 'stat' } }, layout: { items: [{ panel: 'cpu', x: 0, y: 0, w: 24, h: 4 }] } },
}
const envelope = (d: Dashboard) => ({ dashboard: d, visibility: 'shared', owner_user_id: 'u1', created_at: '', updated_at: '' })
const refused = (status: number, detail: string, problems?: unknown[]) => Object.assign(new Error(`status ${status}`), { response: { status, data: { detail, problems } } })
const summary = (id: string, title: string, cluster: string): DashboardSummary => ({
  id, name: id, title, folder: '', tags: [], scope: { cluster }, visibility: 'shared', owner_user_id: 'u1', version: 1, updated_at: '',
})

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset()
  invalidated.length = 0
})

describe('adding to an existing dashboard', () => {
  it('reads it again, puts the panel on top and saves it at the version read, its visibility left as it is', async () => {
    api.get.mockResolvedValue(envelope(existing))
    api.update.mockImplementation(async (_id: string, body: { dashboard: Dashboard }) => envelope({ ...body.dashboard, metadata: { ...body.dashboard.metadata, version: 8 } }))
    const added = await addToDashboard({ kind: 'existing', id: 'd1' }, { ...panel, title: 'Up' }, 'Panel added from Explore')
    expect(added).toEqual({ id: 'd1', title: 'Web', panel: 'explore-1' })
    expect(api.get.mock.calls).toEqual([['d1']])
    const [id, body] = api.update.mock.calls[0]
    expect(id).toBe('d1')
    expect(Object.keys(body).sort()).toEqual(['dashboard', 'message'])
    expect(body.message).toBe('Panel added from Explore')
    expect(body.dashboard.metadata).toEqual(existing.metadata)
    expect(body.dashboard.spec.panels['explore-1']).toEqual({ ...panel, title: 'Up' })
    expect(body.dashboard.spec.layout.items).toEqual([{ panel: 'explore-1', x: 0, y: 0, w: 12, h: 8 }, { panel: 'cpu', x: 0, y: 8, w: 24, h: 4 }])
    expect([api.create.mock.calls.length, api.list.mock.calls.length]).toEqual([0, 0])
  })

  it("says the service's reason when it refuses: a version saved meanwhile, a write it does not allow, a document it does not take", async () => {
    api.get.mockResolvedValue(envelope(existing))
    api.update.mockRejectedValueOnce(refused(409, 'The dashboard is at version 8, not 7: read it again'))
    await expect(addToDashboard({ kind: 'existing', id: 'd1' }, panel, 'm')).rejects.toMatchObject({ response: { status: 409 } })
    expect(api.update).toHaveBeenCalledTimes(1)
    expect(saveFailure(refused(409, 'The dashboard is at version 8, not 7: read it again'))).toBe('The dashboard is at version 8, not 7: read it again')
    expect(saveFailure(refused(403, 'You do not hold resource.dashboard.write on cluster kind-a'))).toBe('You do not hold resource.dashboard.write on cluster kind-a')
    expect(saveFailure(refused(400, 'The dashboard is not valid', [{ path: 'spec.panels.explore-1.kind', message: 'is not a known panel kind' }]))).toBe('The dashboard is not valid (spec.panels.explore-1.kind: is not a known panel kind)')
    expect(saveFailure(new Error('Network Error'))).toBe('Network Error')
  })
})

describe('adding to a new dashboard', () => {
  it('creates it private, named from its title, and names it again once when the name is taken', async () => {
    api.create.mockRejectedValueOnce(refused(409, 'Another dashboard of folder "" is named "requests"'))
    api.create.mockImplementationOnce(async (body: { dashboard: Dashboard }) => envelope({ ...body.dashboard, metadata: { ...body.dashboard.metadata, id: 'n1', version: 1 } }))
    const added = await addToDashboard({ kind: 'new', title: 'Requests', cluster: 'kind-a', range: { from: 'now-1h', to: 'now' } }, panel, 'm', () => 1_700_000_000_000)
    expect(added).toEqual({ id: 'n1', title: 'Requests', panel: 'explore-1' })
    const [first, second] = api.create.mock.calls.map((c) => c[0])
    expect([first.visibility, first.message, first.dashboard.metadata.name, second.dashboard.metadata.name]).toEqual(['private', 'm', 'requests', `requests-${(1_700_000_000_000).toString(36)}`])
    expect(first.dashboard.metadata.scope).toEqual({ cluster: 'kind-a' })
    expect(first.dashboard.spec.time).toEqual({ from: 'now-1h', to: 'now' })
    expect(api.update).not.toHaveBeenCalled()
  })

  it('names it again only for a taken name, and says any other refusal', async () => {
    api.create.mockRejectedValueOnce(refused(403, 'You do not hold resource.dashboard.write on cluster kind-a'))
    await expect(addToDashboard({ kind: 'new', title: 'x', cluster: 'kind-a', range: { from: 'now-1h', to: 'now' } }, panel, 'm')).rejects.toMatchObject({ response: { status: 403 } })
    expect(api.create).toHaveBeenCalledTimes(1)
  })
})

describe('the dashboards offered', () => {
  it('are those of the cluster Explore read or of the cluster each viewer picks, on which the person may write, by title', () => {
    const items = [summary('b', 'Beta', 'kind-a'), summary('o', 'Other', 'kind-b'), summary('any', 'Any cluster', '*'), summary('a', 'Alpha', 'kind-a')]
    expect(targetsFor(items, 'kind-a', () => true).map((d) => d.id)).toEqual(['a', 'any', 'b'])
    expect(targetsFor(items, 'kind-a', (c) => c !== '*').map((d) => d.id)).toEqual(['a', 'b'])
    expect(targetsFor(items, 'kind-c', () => true).map((d) => d.id)).toEqual(['any'])
  })
})

describe('the window', () => {
  afterEach(() => fakeUnmount())
  let closed = 0
  const draw = () => fakeRender(() => AddToDashboardDialog({
    panel, cluster: 'kind-a', range: { from: 'now-1h', to: 'now' }, defaultTitle: 'up',
    mayWrite: (c) => c !== '*', onClose: () => { closed += 1 },
  }))
  const byTestId = (id: string) => elementsOf(draw(), (p) => p['data-testid'] === id)
  const frame = () => elementsOf(draw(), (p) => p.testId === 'explore-add-dialog')[0].props
  // a Field hands its control to a function: draw it to reach the box inside
  const inField = (id: string) => elementsOf(draw(), (_p, type) => type === Field)
    .flatMap((f) => elementsOf((f.props.children as (ids: { id: string }) => unknown)({ id: 'f' }), (p) => p['data-testid'] === id))[0]
  const call = (el: { props: Record<string, unknown> }, handler: string, arg: unknown = {}) => (el.props[handler] as (e: unknown) => unknown)(arg)
  const settle = () => new Promise((r) => setTimeout(r, 5))

  it('offers the dashboards it may add to, adds to the one picked and says where it went', async () => {
    listRead.value = { data: { items: [summary('d1', 'Web', 'kind-a'), summary('x', 'Shared', '*'), summary('o', 'Other', 'kind-b')], total: 3, more: false }, isPending: false, isError: false, error: null }
    api.get.mockResolvedValue(envelope(existing))
    api.update.mockImplementation(async (_id: string, body: { dashboard: Dashboard }) => envelope(body.dashboard))
    expect(textsOf(byTestId('explore-add-targets')).filter((s) => s === 'Web' || s === 'Shared' || s === 'Other')).toEqual(['Web'])
    const save = () => elementsOf(draw(), (p) => p['data-testid'] === 'explore-add-save')[0]
    expect(save().props.disabled).toBe(true)
    const target = byTestId('explore-add-target')
    expect(target).toHaveLength(1)
    call(target[0], 'onPress')
    call(inField('explore-add-panel-title'), 'onChange', { target: { value: 'Pods up' } })
    expect(save().props.disabled).toBe(false)
    call(save(), 'onClick')
    expect(textsOf(save())).toEqual(['dashboards.explore.add.adding'])
    expect(frame().busy).toBe(true)
    await settle()
    const done = draw()
    expect(textsOf(elementsOf(done, (p) => p['data-testid'] === 'explore-add-done')[0])).toEqual(['dashboards.explore.add.added {"title":"Web"}'])
    expect(elementsOf(done, (p) => p['data-testid'] === 'explore-add-open')[0].props.to).toBe('/dashboards/d1')
    expect(api.update.mock.calls[0][1].dashboard.spec.panels['explore-1'].title).toBe('Pods up')
    expect(api.update.mock.calls[0][1].message).toBe('dashboards.explore.add.versionMessage')
    expect(invalidated).toHaveLength(1)
    call(elementsOf(done, (p) => p['data-testid'] === 'explore-add-close')[0], 'onClick')
    expect(closed).toBe(1)
  })

  it('makes a new dashboard of the title written, and keeps the window with the reason when the service refuses', async () => {
    listRead.value = { data: { items: [], total: 0, more: false }, isPending: false, isError: false, error: null }
    api.create.mockRejectedValueOnce(refused(403, 'You do not hold resource.dashboard.write on cluster kind-a'))
    expect(textsOf(byTestId('explore-add-no-targets'))).toEqual(['dashboards.explore.add.noDashboards'])
    call(elementsOf(draw(), (p) => Array.isArray(p.options))[0], 'onChange', 'new')
    call(inField('explore-add-new-title'), 'onChange', { target: { value: 'Pods' } })
    call(byTestId('explore-add-save')[0], 'onClick')
    await settle()
    expect(textsOf(byTestId('explore-add-failed'))).toEqual(['dashboards.explore.add.failed {"reason":"You do not hold resource.dashboard.write on cluster kind-a"}'])
    expect(byTestId('explore-add-failed')[0].props.role).toBe('alert')
    expect(frame().busy).toBe(false)
    expect(api.create.mock.calls[0][0]).toMatchObject({ visibility: 'private', dashboard: { metadata: { name: 'pods', title: 'Pods', scope: { cluster: 'kind-a' } } } })
  })

  it('says when the list could not be read, and offers nothing to save until a dashboard and a title are chosen', () => {
    listRead.value = { data: undefined, isPending: false, isError: true, error: refused(403, 'You do not hold resource.dashboard.read on any cluster') }
    expect(textsOf(byTestId('explore-add-list-failed'))).toEqual(['dashboards.explore.add.listFailed {"reason":"You do not hold resource.dashboard.read on any cluster"}'])
    expect(byTestId('explore-add-save')[0].props.disabled).toBe(true)
    call(elementsOf(draw(), (p) => Array.isArray(p.options))[0], 'onChange', 'new')
    expect(byTestId('explore-add-save')[0].props.disabled).toBe(true)
  })
})
