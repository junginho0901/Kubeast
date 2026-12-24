import { describe, expect, it, vi } from 'vitest'

import { folderParts, folderPrefix, inFolder, readStarredIds, starsFirst } from './stars'
import type { DashboardList } from './model'

describe('the order of starred dashboards', () => {
  const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }]
  it('puts the starred ones first and keeps the order inside each group', () => {
    expect(starsFirst(rows, new Set(['c', 'a'])).map((r) => r.id)).toEqual(['a', 'c', 'b', 'd'])
  })
  it('leaves a list without stars as it is, and holds every row once', () => {
    expect(starsFirst(rows, new Set()).map((r) => r.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(starsFirst(rows, new Set(['x'])).map((r) => r.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(starsFirst(rows, new Set(['a', 'b', 'c', 'd'])).length).toBe(4)
  })
  it('does not change the list it is given', () => {
    const before = [...rows]
    starsFirst(rows, new Set(['d']))
    expect(rows).toEqual(before)
  })
})

describe('nested folders', () => {
  it('reads a folder written team/web as team, then web', () => {
    expect(folderParts('team/web')).toEqual(['team', 'web'])
    expect(folderParts('')).toEqual([])
    expect(folderParts('/team//web/')).toEqual(['team', 'web'])
    expect(folderPrefix('team/web/prod', 2)).toBe('team/web')
  })
  it('holds the chosen folder and the ones inside it, not a name that only starts the same', () => {
    expect(inFolder('team/web', 'team')).toBe(true)
    expect(inFolder('team', 'team')).toBe(true)
    expect(inFolder('team-b', 'team')).toBe(false)
    expect(inFolder('team', 'team/web')).toBe(false)
    expect(inFolder('', 'team')).toBe(false)
    expect(inFolder('anything', '')).toBe(true)
  })
})

describe('reading the starred ids', () => {
  const page = (ids: string[], next?: string): DashboardList => ({ items: ids.map((id) => ({ id })) as DashboardList['items'], total: ids.length, more: !!next, ...(next ? { next } : {}) })
  it('asks the service for the starred ones only and follows its pages', async () => {
    const list = vi.fn().mockResolvedValueOnce(page(['a', 'b'], 'n1')).mockResolvedValueOnce(page(['c']))
    const ids = await readStarredIds(undefined, list)
    expect([...ids]).toEqual(['a', 'b', 'c'])
    expect(list).toHaveBeenCalledTimes(2)
    expect(list.mock.calls[0][0]).toEqual({ starred: true })
    expect(list.mock.calls[1][0]).toEqual({ starred: true, after: 'n1' })
  })
  it('fails as the read fails, so the screen shows no stars', async () => {
    const list = vi.fn().mockRejectedValue(new Error('404'))
    await expect(readStarredIds(undefined, list)).rejects.toThrow('404')
  })
})

describe('a read that opens a dashboard', () => {
  it('asks as an open only from the screen: a plain get sends no opened flag', async () => {
    const { client } = await import('@/services/api/client')
    const { dashboardsApi } = await import('./api')
    const get = vi.spyOn(client, 'get').mockResolvedValue({ data: {} })
    await dashboardsApi.get('d1')
    await dashboardsApi.get('d1', true)
    expect(get.mock.calls[0]).toEqual(['/dashboards/d1', undefined])
    expect(get.mock.calls[1]).toEqual(['/dashboards/d1', { params: { opened: '1' } }])
    get.mockRestore()
  })
})
