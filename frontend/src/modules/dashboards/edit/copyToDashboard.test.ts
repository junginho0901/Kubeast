import { describe, expect, it } from 'vitest'

import type { DashboardSummary, Panel } from '../model'
import { COPY_TARGETS_MAX, copyDestination, copyTargets, filterTargets, stageCopy } from './copyToDashboard'
import { readPanelClip, type KV } from './panelClip'

const row = (id: string, title: string, cluster: string, folder = ''): DashboardSummary => ({ id, name: id, title, folder, tags: [], scope: { cluster } as never, visibility: 'shared', owner_user_id: 'u', version: 1, updated_at: '' })
// resource.dashboard.write on cluster a only; a grant limited to namespaces on cluster c
const me = { permissions_matrix: { a: ['resource.dashboard.write'], c: ['resource.dashboard.write'] }, cluster_namespaces: { c: ['team'] } }
const memory = (): KV => {
  const m = new Map<string, string>()
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) }
}

describe('the dashboards a panel may be copied to', () => {
  const items = [row('1', 'Zeta', 'a'), row('2', 'Alpha', 'a', 'ops'), row('3', 'Other cluster', 'b'), row('4', 'Namespaced', 'c'), row('5', 'Here', 'a')]
  it('lists only dashboards the person may change, not the one the panel is on, by title', () => {
    expect(copyTargets(items, me, '5').map((d) => d.id)).toEqual(['2', '1'])
  })
  it('lists none while the grants are unknown', () => {
    expect(copyTargets(items, undefined, '5')).toEqual([])
  })
  it('keeps every one for the window to search', () => {
    const many = Array.from({ length: COPY_TARGETS_MAX + 50 }, (_, i) => row(`d${i}`, `T${String(i).padStart(4, '0')}`, 'a'))
    // the window cuts after its search, so that a search reaches every listed one
    expect(copyTargets(many, me, 'x')).toHaveLength(COPY_TARGETS_MAX + 50)
  })
  it('narrows by title, folder or cluster with every word', () => {
    const t = copyTargets(items, me, '5')
    expect(filterTargets(t, 'ops alp').map((d) => d.id)).toEqual(['2'])
    expect(filterTargets(t, 'zz')).toEqual([])
    expect(filterTargets(t, '')).toHaveLength(2)
  })
})

describe('the copy', () => {
  it('only keeps the panel in the browser for the paste, saves nothing, and names the dashboard to open', () => {
    const store = memory()
    const panel: Panel = { kind: 'stat', title: 'Errors', queries: [{ refId: 'A', expr: 'up' }] }
    expect(stageCopy(store, panel, 'Source')).toBe(true)
    expect(readPanelClip(store)).toEqual({ panel, from: 'Source' })
    expect(copyDestination({ id: 'a b' })).toBe('/dashboards/a%20b')
  })
  it('says so when the browser would not keep it', () => {
    const full: KV = { getItem: () => null, setItem: () => { throw new Error('full') } }
    expect(stageCopy(full, { kind: 'stat' } as Panel, 'S')).toBe(false)
  })
})
