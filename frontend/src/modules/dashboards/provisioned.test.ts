import { describe, expect, it, vi } from 'vitest'

vi.mock('@/services/api/client', () => ({ client: {} }))

import { targetsFor } from './explore/addToDashboard'
import { copyTargets } from './edit/copyToDashboard'
import { visibleTabs } from './listTabs'
import type { Dashboard, DashboardSummary } from './model'
import { configMapOf, copyDocumentOf, filesOwner, saveAsCopy } from './provisioned'
import { saveDashboard } from './writes'

const doc = (over: Record<string, unknown> = {}) => ({
  apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
  metadata: { id: 'd1', version: 4, name: 'ops', title: 'Ops', scope: { cluster: 'c' } },
  spec: { time: { from: 'now-1h', to: 'now' }, panels: {}, layout: { items: [] }, ext: { editable: false }, ...over },
}) as unknown as Dashboard

const conflict = Object.assign(new Error('x'), { response: { status: 409, data: { detail: 'the folder has a dashboard of this name' } } })

describe('dashboards kept from files', () => {
  it('a copy is a new, unlocked document', () => {
    const copy = copyDocumentOf(doc())
    expect(copy.metadata).not.toHaveProperty('id')
    expect(copy.metadata).not.toHaveProperty('version')
    expect(copy.spec).not.toHaveProperty('ext')
    expect(copyDocumentOf(doc({ ext: { editable: false, a: 1 } })).spec.ext).toEqual({ a: 1 })
  })

  it('a copy is private, and takes -2 when the folder has the name', async () => {
    const create = vi.fn().mockRejectedValueOnce(conflict).mockImplementation(async (b) => b)
    const out = await saveAsCopy({ validate: async () => ({ valid: true, problems: [] }), create, update: vi.fn() } as never, doc())
    expect(out.kind).toBe('saved')
    expect(create.mock.calls.map((c) => [c[0].dashboard.metadata.name, c[0].visibility])).toEqual([['ops', 'private'], ['ops-2', 'private']])
  })

  it('a copy goes on to -3 when the person has two already', async () => {
    const create = vi.fn().mockRejectedValueOnce(conflict).mockRejectedValueOnce(conflict).mockImplementation(async (b) => b)
    const out = await saveAsCopy({ validate: async () => ({ valid: true, problems: [] }), create, update: vi.fn() } as never, doc())
    expect(out.kind).toBe('saved')
    expect(create.mock.calls.map((c) => c[0].dashboard.metadata.name)).toEqual(['ops', 'ops-2', 'ops-3'])
  })

  it('the service\'s refusal is a refusal, not a taken name', async () => {
    const refused = Object.assign(new Error('x'), { response: { status: 409, data: { code: 'dashboard_provisioned', detail: 'kept from files' } } })
    const out = await saveDashboard({ validate: async () => ({ valid: true, problems: [] }), create: vi.fn(), update: vi.fn().mockRejectedValue(refused) } as never, { id: 'd1', dashboard: doc() })
    expect(out).toEqual({ kind: 'refused', reason: 'kept from files' })
  })

  it('a ConfigMap holds the file as it is, with what YAML cannot take escaped', () => {
    const map = configMapOf(doc({ description: 'a\u2028b' }))
    expect(map.file).toBe('ops.configmap.yaml')
    expect(map.yaml).toContain('  name: ops-dashboard\ndata:\n  ops.dashboard.json: |\n    {\n')
    expect(map.yaml).not.toContain('\u2028')
    const json = map.yaml.split('|\n')[1].split('\n').map((l) => l.slice(4)).join('\n')
    expect(JSON.parse(json)).toEqual(doc({ description: 'a\u2028b' }))
  })

  it('a copy takes the definition as its own where the person may not read the link', async () => {
    const create = vi.fn(async (b) => b)
    const linked = (id: string) => ({ name: id, kind: 'custom', options: [{ text: 'a', value: 'a' }], libraryVariable: { id, name: id, version: 1 } })
    const get = vi.fn(async (id: string) => { if (id === 'every') throw Object.assign(new Error('x'), { response: { status: 404 } }); return {} as never })
    await saveAsCopy({ validate: async () => ({ valid: true, problems: [] }), create, update: vi.fn() } as never, doc({ variables: [linked('every'), linked('mine')] }), get)
    const sent = create.mock.calls[0][0].dashboard.spec.variables
    expect(sent[0]).not.toHaveProperty('libraryVariable')
    expect(sent[0]).toMatchObject({ options: [{ text: 'a', value: 'a' }] })
    expect(sent[1].libraryVariable).toMatchObject({ id: 'mine' })
  })

  it('a copy takes the content of a library panel the person cannot read on its own', async () => {
    const create = vi.fn(async (b) => b)
    const linked = (id: string, over: Record<string, unknown> = {}) => ({ kind: 'text', options: { content: id }, libraryPanel: { id, name: id, version: 1, ...over } })
    const getPanel = vi.fn(async (id: string) => { if (id !== 'open') throw Object.assign(new Error('x'), { response: { status: 404 } }); return {} as never })
    await saveAsCopy({ validate: async () => ({ valid: true, problems: [] }), create, update: vi.fn() } as never,
      doc({ panels: { a: linked('narrowed'), b: linked('narrowed'), c: linked('open'), d: linked('gone', { missing: true }) } }), undefined, getPanel)
    const sent = create.mock.calls[0][0].dashboard.spec.panels
    expect(sent.a).not.toHaveProperty('libraryPanel')
    expect(sent.a.options).toEqual({ content: 'narrowed' })
    expect(sent.b).not.toHaveProperty('libraryPanel')
    expect(sent.c.libraryPanel).toMatchObject({ id: 'open' })
    expect(sent.d.libraryPanel).toMatchObject({ id: 'gone' })
    expect(getPanel.mock.calls.map((c) => c[0]).sort()).toEqual(['narrowed', 'open'])
  })

  it('leaves the imported source out of the ConfigMap', () => {
    const map = configMapOf({ ...doc(), source: { kind: 'grafana', schemaVersion: 39, raw: { token: 'typed-by-hand' } } } as never)
    expect(map.yaml).toContain('"schemaVersion": 39')
    expect(map.yaml).not.toContain('typed-by-hand')
  })

  it('names the files as the author a scan writes as', () => {
    const t = ((k: string, p: { source: string }) => `${k}:${p.source}`) as never
    expect(filesOwner(t, 'provisioner:platform')).toBe('dashboards.provisioning.filesOf:platform')
    expect(filesOwner(t, 'u1')).toBeNull()
  })

  it('is not offered where a panel would be added or copied to', () => {
    const items = [{ id: 'a', title: 'A', scope: { cluster: 'c' } }, { id: 'b', title: 'B', scope: { cluster: 'c' }, provisioned: { source: 's', missing: false } }] as unknown as DashboardSummary[]
    expect(targetsFor(items, 'c', () => true).map((d) => d.id)).toEqual(['a'])
    expect(copyTargets(items, { permissions_matrix: { '*': ['*'] } }, 'z').map((d) => d.id)).toEqual(['a'])
  })

  it('has the files tab only while they are on for the person', () => {
    expect(visibleTabs({ libraryCount: 0, mayWrite: false, provisioningOn: true }).map((t) => t.id)).toEqual(['dashboards', 'provisioned'])
  })
})
