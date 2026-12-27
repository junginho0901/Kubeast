import { beforeEach, describe, expect, it, vi } from 'vitest'

const get = vi.hoisted(() => vi.fn())
vi.mock('@/services/api/client', () => ({ client: { get } }))

import { EXPR_MAX, mayAsk, panelHref, readPanelsUsing } from './panelsUsing'

beforeEach(() => {
  get.mockReset()
})

describe('the dashboards using a metric', () => {
  it('is asked for a Prometheus query of a cluster that fits the limit', () => {
    expect(mayAsk('prometheus', 'up', 'c')).toBe(true)
    expect(mayAsk('loki', '{a="b"}', 'c')).toBe(false)
    expect(mayAsk('prometheus', '  ', 'c')).toBe(false)
    expect(mayAsk('prometheus', 'up', '')).toBe(false)
    expect(mayAsk('prometheus', 'x'.repeat(EXPR_MAX + 1), 'c')).toBe(false)
  })
  it('makes one call to the service route and keeps its items', async () => {
    get.mockResolvedValue({ data: { items: [{ dashboard_id: 'd1', dashboard_title: 'T', panel: 'p', panel_title: 'P' }] } })
    const { items, unread } = await readPanelsUsing('c', ' up ')
    expect(unread).toBe(false)
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith('/dashboards/panels', { params: { cluster: 'c', expr: 'up' }, signal: undefined })
    expect(items).toHaveLength(1)
  })
  it('takes an answer without items as none', async () => {
    get.mockResolvedValue({ data: {} })
    expect(await readPanelsUsing('c', 'up')).toEqual({ items: [], unread: false, more: false, teamsUnread: false })
  })
  it('keeps that the service could not read the query', async () => {
    get.mockResolvedValue({ data: { items: [], unread: true } })
    expect(await readPanelsUsing('c', 'up{')).toEqual({ items: [], unread: true, more: false, teamsUnread: false })
  })
  it('opens the panel large on its dashboard', () => {
    expect(panelHref({ dashboard_id: 'a/b', dashboard_title: '', panel: 'p 1', panel_title: '' })).toBe('/dashboards/a%2Fb?viewPanel=p%201')
  })
})
