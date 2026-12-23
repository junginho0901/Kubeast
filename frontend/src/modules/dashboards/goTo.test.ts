import { beforeEach, describe, expect, it, vi } from 'vitest'

const list = vi.hoisted(() => vi.fn())
vi.mock('./api', () => ({ dashboardsApi: { list } }))

import { dashboardGoToItems } from './goTo'

const row = (n: number) => ({ id: `d${n}`, name: `d${n}`, title: `Dashboard ${n}` })

beforeEach(() => list.mockReset())

describe('the dashboards the Go to window lists', () => {
  it('says so when the list is longer than the first page it reads', async () => {
    list.mockResolvedValue({ items: [row(1), row(2)], total: 340, more: true })
    const answer = await dashboardGoToItems()
    expect(answer.items.map((i) => i.label)).toEqual(['Dashboard 1', 'Dashboard 2'])
    expect(answer.note).toContain('first 2 of 340')
  })

  it('says nothing when the page holds them all', async () => {
    list.mockResolvedValue({ items: [row(1)], total: 1, more: false })
    expect('note' in (await dashboardGoToItems())).toBe(false)
  })
})
