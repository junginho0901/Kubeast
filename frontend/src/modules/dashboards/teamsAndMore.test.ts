import { describe, expect, it, vi } from 'vitest'

const get = vi.hoisted(() => vi.fn())
vi.mock('@/services/api/client', () => ({ client: { get } }))

import { readList } from './api'
import { readPanelsUsing } from './explore/split/panelsUsing'
import { listLayer } from './listLayer'

// What the service says it left out reaches the screen and the chat.
describe('lists that left something out', () => {
  it('keeps the unread teams of any page', async () => {
    const page = (next?: string, unread?: boolean) => ({ items: [], total: 0, more: !!next, ...(next ? { next } : {}), ...(unread ? { teams_unread: true } : {}) })
    const list = vi.fn().mockResolvedValueOnce(page('a', true)).mockResolvedValueOnce(page())
    expect((await readList({}, undefined, list)).teams_unread).toBe(true)
    expect((await readList({}, undefined, vi.fn().mockResolvedValue(page()))).teams_unread).toBeUndefined()
    const shown = { q: '', tags: [], total: 0, more: false, page: 1, pages: 1, rows: [] }
    expect(listLayer({ ...shown, teamsUnread: true }).summary).toContain('teams could not be read')
    expect(listLayer(shown).summary).not.toContain('teams')
  })

  it('keeps that there are more panels', async () => {
    get.mockResolvedValueOnce({ data: { items: [], more: true } })
    expect((await readPanelsUsing('c1', 'up')).more).toBe(true)
    get.mockResolvedValueOnce({ data: { items: [] } })
    expect((await readPanelsUsing('c1', 'up')).more).toBe(false)
  })
})
