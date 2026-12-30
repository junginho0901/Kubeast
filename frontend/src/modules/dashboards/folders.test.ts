import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

import { canonicalFolder, givenRows, governingList, listAbove, widenedTo, widerThan, type GrantRow } from './folders'
import { saveDashboard } from './writes'
import type { Dashboard } from './model'

// the table the service reads too (TestFoldersThePathAsAListComparesIt)
const cases = JSON.parse(readFileSync('../services/dashboards-service-go/internal/api/testdata/folder_cases.json', 'utf8')) as { lists: string[]; cases: { folder: string; canonical: string; governing: string | null }[] }
const lists = cases.lists.map((path) => ({ path }))

describe('which list a folder\'s mark and sentences speak of', () => {
  it.each(cases.cases)('$folder', (c) => {
    expect(canonicalFolder(c.folder)).toBe(c.canonical)
    expect(governingList(lists, c.folder)?.path ?? null).toBe(c.governing)
  })

  it('knows the list above a list\'s own path', () => {
    expect(listAbove(lists, 'team/web')?.path).toBe('team')
    expect(listAbove(lists, 'team')).toBeUndefined()
  })

  it('says who a widening save shows it to', () => {
    const t = (key: string) => key
    const listed = [{ id: 'f1', path: 'team', level: 'none', can_change: false }]
    expect(widenedTo(t, listed, 'team/web', 'c1')).toBe('dashboards.folders.widenToList')
    expect(widenedTo(t, listed, 'ops', 'c1')).toBe('dashboards.folders.widenToCluster')
    expect(widenedTo(t, null, 'ops', '*')).toBe('dashboards.folders.widenToAnyCluster')
    expect(widenedTo(t, undefined, 'team', 'c1')).toBe('dashboards.folders.widenUnknown')
  })
})

describe('lines and grants', () => {
  const row = (o: Partial<GrantRow>): GrantRow => ({ kind: 'user', principal: 'u2', name: 'Two', level: 'view', origin: 'share', ...o })

  it('shows what gives access now, without an administrator\'s own row', () => {
    const now = Date.parse('2026-12-29T00:00:00Z')
    const rows = [row({ principal: 'a' }), row({ principal: 'b', origin: 'admin' }), row({ principal: 'c', origin: 'transfer', level: 'edit' }), row({ principal: 'd', origin: 'transfer', expires_at: '2026-12-01T00:00:00Z' })]
    expect(givenRows(rows, now).map((g) => g.principal)).toEqual(['a', 'c'])
  })

  it('counts a higher level as wider', () => {
    expect([widerThan('edit', 'view'), widerThan('view', 'edit'), widerThan('view', undefined), widerThan('manage', 'edit')]).toEqual([true, false, true, true])
  })
})

describe('a save that would widen', () => {
  const doc = { apiVersion: 'v1', kind: 'Dashboard', metadata: { id: 'd', name: 'd', title: 'D', version: 1, scope: { cluster: 'c1' } }, spec: { panels: {} } } as unknown as Dashboard
  const refused = (status: number, code: string) => async () => { throw Object.assign(new Error('x'), { response: { status, data: { detail: 'why', code } } }) }

  it('is asked, not called a taken name, and confirm_widen goes only on the second try', async () => {
    const update = vi.fn(refused(409, 'dashboard_widens'))
    const api = { validate: async () => ({ valid: true, problems: [] }), create: vi.fn(), update }
    expect(await saveDashboard(api, { id: 'd', dashboard: doc })).toEqual({ kind: 'widens', reason: 'why' })
    expect(update.mock.calls[0]).not.toHaveProperty('1.confirm_widen')
    await saveDashboard(api, { id: 'd', dashboard: doc, confirmWiden: true })
    expect(update.mock.calls[1]).toHaveProperty('1.confirm_widen', true)
  })

  it('is a plain refusal where only the owner may', async () => {
    const api = { validate: async () => ({ valid: true, problems: [] }), create: vi.fn(), update: refused(403, 'dashboard_widens') }
    expect(await saveDashboard(api, { id: 'd', dashboard: doc })).toEqual({ kind: 'refused', reason: 'why' })
  })
})
