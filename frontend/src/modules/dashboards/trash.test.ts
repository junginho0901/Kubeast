import { beforeEach, describe, expect, it, vi } from 'vitest'

const get = vi.fn()
const post = vi.fn()
vi.mock('@/services/api/client', () => ({ client: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) } }))

import { TRASH_TAB_ID, daysLeft, trashApi, trashNotServed, trashTabVisible } from './trash'
import { DASHBOARDS_CATALOGS } from './strings'

// The trash of the Dashboards screen: its two calls, what the screen computes from an answer, and the strings it uses.

beforeEach(() => {
  get.mockReset()
  post.mockReset()
})

describe('the calls of the trash', () => {
  it('reads the list from /dashboards/trash with the abort signal', async () => {
    const answer = { items: [], total: 0, more: false, keep_days: 30 }
    get.mockResolvedValue({ data: answer })
    const signal = new AbortController().signal
    await expect(trashApi.list(signal)).resolves.toEqual(answer)
    expect(get).toHaveBeenCalledWith('/dashboards/trash', { signal })
  })

  it('brings a dashboard back with a POST to its undelete route and no body, the id escaped', async () => {
    post.mockResolvedValue({ data: { dashboard: { metadata: { id: 'x' } } } })
    await trashApi.undelete('a/b')
    expect(post).toHaveBeenCalledTimes(1)
    expect(post.mock.calls[0]).toEqual(['/dashboards/a%2Fb/undelete'])
  })

  it('lets a refusal of the service reach the screen', async () => {
    post.mockRejectedValue({ response: { status: 409, data: { detail: 'Another dashboard of its owner in the same folder has this dashboard\'s name now' } } })
    await expect(trashApi.undelete('x')).rejects.toMatchObject({ response: { status: 409 } })
  })
})

describe('what the screen reads from an answer', () => {
  const day = 86_400_000
  const now = Date.parse('2026-12-10T00:00:00Z')

  it('counts the days left upward and never below 0', () => {
    expect(daysLeft('2026-12-31T09:00:00Z', now)).toBe(22)
    expect(daysLeft('2026-12-10T00:00:01Z', now)).toBe(1)
    expect(daysLeft(new Date(now + 3 * day).toISOString(), now)).toBe(3)
    expect(daysLeft('2026-12-09T00:00:00Z', now)).toBe(0)
    expect(daysLeft('not a time', now)).toBe(0)
  })

  it('shows the tab to a person who may change dashboards and to nobody else', () => {
    expect(trashTabVisible({ mayWrite: true })).toBe(true)
    expect(trashTabVisible({ mayWrite: false })).toBe(false)
    expect(TRASH_TAB_ID).toBe('trash')
  })

  it('tells a service without the route (404) from a read that failed', () => {
    expect(trashNotServed({ response: { status: 404 } })).toBe(true)
    expect(trashNotServed({ response: { status: 403 } })).toBe(false)
    expect(trashNotServed(new Error('network'))).toBe(false)
    expect(trashNotServed(null)).toBe(false)
  })
})

describe('the strings of the trash', () => {
  const keys = (o: unknown, prefix = ''): string[] =>
    Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => (typeof v === 'object' && v !== null ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`]))

  it('holds the same keys in English and Korean, but the plural forms each language has', () => {
    const base = (l: string) => keys((DASHBOARDS_CATALOGS[l as 'en' | 'ko'] as { dashboards: { trash: unknown } }).dashboards.trash).map((k) => k.replace(/_(one|other)$/, ''))
    expect(new Set(base('ko'))).toEqual(new Set(base('en')))
    for (const l of ['en', 'ko'] as const) {
      const d = DASHBOARDS_CATALOGS[l].dashboards as unknown as { tabs: Record<string, string> }
      expect(d.tabs.trash).toBeTruthy()
    }
  })
})
