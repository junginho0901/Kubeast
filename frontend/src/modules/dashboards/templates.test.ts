import { describe, expect, it } from 'vitest'

import { backToTemplate, freeName, fromTemplate, missingMetrics, missingOptional, namesSelector, shownTemplates, stateOf, templateIdsOf, usable, usedTemplateIds, type Template } from './templates'
import type { Dashboard } from './model'

const doc = (name: string, extra: Partial<Dashboard['metadata']> = {}): Dashboard => ({
  apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
  metadata: { name, title: 'Nodes', description: 'd', tags: ['template:k8s-nodes'], scope: { cluster: '*' }, ...extra },
  spec: { time: { from: 'now-3h', to: 'now' }, panels: { cpu: { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'node_load1' }] } }, layout: { items: [{ panel: 'cpu', x: 0, y: 0, w: 24, h: 8 }] } },
})

const tpl = (id: string, requires: string[]): Template => ({ id, title: id, description: '', tags: [], requires, panels: 1, dashboard: doc(id, { tags: [`template:${id}`] }) })

describe('what the Templates tab says of a template', () => {
  const names = new Set(['node_load1', 'up'])
  it('has data when every metric it reads is there, none when one is missing', () => {
    expect(stateOf(tpl('a', ['node_load1']), names, new Set())).toBe('have')
    expect(stateOf(tpl('b', ['node_load1', 'kube_pod_info']), names, new Set())).toBe('none')
    expect(missingMetrics(tpl('b', ['node_load1', 'kube_pod_info', 'x']), names)).toEqual(['kube_pod_info', 'x'])
  })
  it('is not checked while the names are not read, and when the store cut its list and a name is missing', () => {
    expect(stateOf(tpl('a', ['node_load1']), null, new Set())).toBe('unknown')
    expect(stateOf(tpl('b', ['gone']), names, new Set(), true)).toBe('unknown')
    expect(stateOf(tpl('a', ['node_load1']), names, new Set(), true)).toBe('have')
  })
  it('is in use when a dashboard was made from it, whatever the data', () => {
    expect(stateOf(tpl('a', ['gone']), names, new Set(['a']))).toBe('inUse')
    expect(stateOf(tpl('a', ['gone']), null, new Set(['a']))).toBe('inUse')
  })
  it('cannot be used with no data, and can in every other state', () => {
    expect(['have', 'none', 'inUse', 'unknown'].map((s) => usable(s as never))).toEqual([true, false, true, true])
  })
})

describe('the dashboards made from templates', () => {
  it('reads the template ids of the tags, the ids of a list, and nothing from other tags', () => {
    expect(templateIdsOf(['ops', 'template:k8s-nodes', 'template:x'])).toEqual(['k8s-nodes', 'x'])
    expect(templateIdsOf(undefined)).toEqual([])
    expect([...usedTemplateIds([{ tags: ['template:a'] }, { tags: ['b'] }, { tags: ['template:a', 'template:c'] }])].sort()).toEqual(['a', 'c'])
  })
  it('takes a free name: the template\'s own, then -2, -3, within 63 characters', () => {
    expect(freeName('k8s-nodes', new Set())).toBe('k8s-nodes')
    expect(freeName('k8s-nodes', new Set(['k8s-nodes']))).toBe('k8s-nodes-2')
    expect(freeName('k8s-nodes', new Set(['k8s-nodes', 'k8s-nodes-2']))).toBe('k8s-nodes-3')
    const long = 'a'.repeat(63)
    expect(freeName(long, new Set([long])).length).toBe(63)
    expect(freeName(long, new Set([long])).endsWith('-2')).toBe(true)
  })
  it('makes a new document each time, with a free name and no id or version, and leaves the template as it was', () => {
    const t = tpl('k8s-nodes', ['node_load1'])
    t.dashboard.metadata.id = 'x'
    t.dashboard.metadata.version = 4
    const before = JSON.stringify(t)
    const made = fromTemplate(t, new Set(['k8s-nodes']))
    expect(made.metadata.name).toBe('k8s-nodes-2')
    expect(made.metadata.id).toBeUndefined()
    expect(made.metadata.version).toBeUndefined()
    expect(made.metadata.tags).toEqual(['template:k8s-nodes'])
    made.spec.panels.cpu.title = 'changed'
    expect(JSON.stringify(t)).toBe(before)
  })
  it('puts a dashboard back to its template: the template\'s panels, the dashboard\'s own name, title, folder, scope, tags and version', () => {
    const t = tpl('k8s-nodes', ['node_load1'])
    const mine = doc('my-nodes', { id: 'u1', title: 'My nodes', folder: 'ops', tags: ['ops', 'template:k8s-nodes'], scope: { cluster: 'c1' }, version: 7 })
    mine.spec.panels = { extra: { kind: 'text' } }
    const back = backToTemplate(mine, t)
    expect(back.spec.panels).toEqual(t.dashboard.spec.panels)
    expect(back.spec.layout).toEqual(t.dashboard.spec.layout)
    expect(back.metadata).toEqual({ ...mine.metadata })
    // a dashboard that lost its tag gets it back; the tag is kept once
    const untagged = doc('n', { tags: ['ops'] })
    expect(backToTemplate(untagged, t).metadata.tags).toEqual(['ops', 'template:k8s-nodes'])
    expect(backToTemplate(mine, t).metadata.tags).toEqual(['ops', 'template:k8s-nodes'])
    back.spec.panels.cpu.title = 'changed'
    expect(t.dashboard.spec.panels.cpu.title).toBeUndefined()
  })
})

describe('the variants of a template', () => {
  const items = [{ id: 'a', variant: 'svc' }, { id: 'b', variant: 'svc' }, { id: 'c' }]
  const by = (have: string[]) => (t: { id: string }) => (have.includes(t.id) ? 'have' as const : 'none' as const)
  it('shows only the variant of a group the cluster has, every one when none has, and every template without a group', () => {
    expect(shownTemplates(items, by(['b'])).map((t) => t.id)).toEqual(['b', 'c'])
    expect(shownTemplates(items, by([])).map((t) => t.id)).toEqual(['a', 'b', 'c'])
    expect(shownTemplates(items, by(['a', 'b'])).map((t) => t.id)).toEqual(['a', 'b', 'c'])
  })
  it('keeps a variant in use, beside another with data and beside one without', () => {
    const inUseA = (have: string[]) => (t: { id: string }) => (t.id === 'a' ? 'inUse' as const : by(have)(t))
    expect(shownTemplates(items, inUseA(['a', 'b']), by(['a', 'b'])).map((t) => t.id)).toEqual(['a', 'b', 'c'])
    expect(shownTemplates(items, inUseA(['a']), by(['a'])).map((t) => t.id)).toEqual(['a', 'c'])
    // made from one whose data is gone: it stays, beside the one the cluster has
    expect(shownTemplates(items, inUseA(['b']), by(['b'])).map((t) => t.id)).toEqual(['a', 'b', 'c'])
  })
})

describe('optional metrics and the read of names', () => {
  const pod: Template = { ...tpl('pod', ['up', 'b_total']), optional: ['waiting'] }

  it('never turns a template to no data, and are told when not seen', () => {
    const names = new Set(['up', 'b_total'])
    expect(stateOf(pod, names, new Set())).toBe('have')
    expect(missingOptional(pod, names)).toEqual(['waiting'])
    expect(missingOptional(pod, new Set(['waiting']))).toEqual([])
    expect(missingOptional(tpl('a', ['up']), names)).toEqual([])
  })
  it('asks for every template\'s required and optional names, each once', () => {
    expect(namesSelector([pod, tpl('a', ['up'])])).toBe('{__name__=~"b_total|up|waiting"}')
    expect(namesSelector([])).toBe('')
  })
})
