import { describe, expect, it } from 'vitest'

import { coverageStateLayer } from './coverage/layer'
import { listLayer } from './listLayer'
import { createNoticeStore } from './screenNotices'
import { editLayer } from './screenLayers'

const failure = (status: number, reason: string) => Object.assign(new Error(reason), { response: { status, data: { detail: reason } } })

describe('the notice store', () => {
  it('keeps the notice of each part that holds one key, and a part going takes back only its own', () => {
    const store = createNoticeStore()
    store.set('why-empty:c1', { failed: { reason: 'a' } }, 'panel-a')
    store.set('why-empty:c1', null, 'panel-b')
    expect(store.snapshot()).toEqual({ 'why-empty:c1': { failed: { reason: 'a' } } })
    store.set('why-empty:c1', { failed: { reason: 'b' } }, 'panel-b')
    expect(Object.keys(store.snapshot())).toEqual(['why-empty:c1', 'why-empty:c1 (2)'])
    store.set('why-empty:c1', null, 'panel-b')
    expect(store.snapshot()).toEqual({ 'why-empty:c1': { failed: { reason: 'a' } } })
  })
})

describe('the dashboards list layer', () => {
  const rows = [{ id: 'd1', title: 'Ops', folder: '', tags: [], scope: { cluster: 'c1' }, visibility: 'private', updated_at: '2026-12-19T00:00:00Z' }]
  it('tells the rows and a failed refresh together', () => {
    const l = listLayer({ q: '', tags: [], total: 1, more: false, page: 1, pages: 1, rows: rows as never, refreshError: failure(502, 'store down') })
    expect(l.summary).toContain('refresh failed: ')
    expect(l.data).toMatchObject({ total: 1, refresh_failed: { status: 502 } })
  })
  it('says nothing of a refresh that worked', () => {
    const l = listLayer({ q: '', tags: [], total: 1, more: false, page: 1, pages: 1, rows: rows as never })
    expect(l.summary).not.toContain('refresh failed')
    expect(l.data).not.toHaveProperty('refresh_failed')
  })
})

describe('the editor layer', () => {
  const shown = { isNew: true, id: '', title: '', cluster: 'c1', dirty: false, tab: 'settings', panels: [], variables: 0 }
  it('tells a teams list that was refused and temporary limits that failed', () => {
    const l = editLayer({ ...shown, unread: { teams: failure(403, 'no teams'), temporary: failure(500, 'down') } })
    expect(l.summary).toContain('the teams could not be read')
    expect(l.data).toMatchObject({ teams_refused: 'no teams', temporary_limits_failed: { status: 500 } })
  })
  it('tells why there is no Save, as the note on the screen does', () => {
    const l = editLayer({ ...shown, noSave: 'no_write' })
    expect(l.summary).toContain('no permission to write dashboards, so no Save')
    expect(l.data).toMatchObject({ no_save: 'no_write' })
    expect(editLayer({ ...shown, noSave: 'namespaces_only' }).summary).toContain('a grant limited to namespaces changes no dashboard, so no Save')
    expect(editLayer(shown).data).not.toHaveProperty('no_save')
  })
  it('tells nothing when both were read', () => {
    expect(editLayer({ ...shown, unread: {} }).data).not.toHaveProperty('teams_refused')
  })
})

describe('the coverage state layer', () => {
  it('tells the sources that could not be read, with the reason', () => {
    const l = coverageStateLayer('c1', 'sources_failed', failure(502, 'prom down'))
    expect(l.summary).toContain("sources could not be read")
    expect(l.data).toMatchObject({ state: 'sources_failed', sources_failed: { status: 502 } })
  })
})

describe('the temporary dashboard limits read', () => {
  it('is none only where the service has no such route, and thrown for a refusal or a failure', async () => {
    const { vi } = await import('vitest')
    const get = vi.fn()
    vi.resetModules()
    vi.doMock('@/services/api/client', () => ({ client: { get } }))
    const { dashboardsApi } = await import('./api')
    get.mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 404 } }))
    expect(await dashboardsApi.temporaryLimits()).toBeNull()
    get.mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 500 } }))
    await expect(dashboardsApi.temporaryLimits()).rejects.toBeTruthy()
    get.mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 403 } }))
    await expect(dashboardsApi.temporaryLimits()).rejects.toBeTruthy()
    get.mockResolvedValueOnce({ data: { max_hours: 72 } })
    expect(await dashboardsApi.temporaryLimits()).toEqual({ max_hours: 72 })
  })
})
