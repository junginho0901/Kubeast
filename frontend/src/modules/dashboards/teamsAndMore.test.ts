import { createElement, type ComponentType } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { PageContextCtx, type PageContextValue } from '@/components/PageContext'

const get = vi.hoisted(() => vi.fn())
vi.mock('@/services/api/client', () => ({ client: { get } }))

import { readList } from './api'
import { readPanelsUsing } from './explore/split/panelsUsing'
import { listLayer } from './listLayer'
import RecentTab from './RecentTab'
import TrashTab from './TrashTab'

// What the service says it left out reaches the screen and the chat.
describe('lists that left something out', () => {
  it('keeps the unread teams of any page', async () => {
    const page = (next?: string, unread?: boolean) => ({ items: [], total: 0, more: !!next, ...(next ? { next } : {}), ...(unread ? { teams_unread: true } : {}) })
    const list = vi.fn().mockResolvedValueOnce(page('a', true)).mockResolvedValueOnce(page())
    expect((await readList({}, undefined, list)).teams_unread).toBe(true)
    expect((await readList({}, undefined, vi.fn().mockResolvedValue(page()))).teams_unread).toBeUndefined()
    // folders is the last page's word, absent when that page has none
    const none = vi.fn().mockResolvedValueOnce(page('a')).mockResolvedValueOnce({ ...page(), folders: [] })
    expect((await readList({}, undefined, none)).folders).toEqual([])
    const made = vi.fn().mockResolvedValueOnce({ ...page('a'), folders: [] }).mockResolvedValueOnce(page())
    expect((await readList({}, undefined, made)).folders).toBeUndefined()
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

describe('the trash and the recent views', () => {
  const draw = (key: string, tab: ComponentType, data: object) => {
    const qc = new QueryClient()
    qc.setQueryData(['dashboards', key], data)
    const page = { registerLayer: () => {}, unregisterLayer: () => {} } as unknown as PageContextValue
    return renderToStaticMarkup(createElement(MemoryRouter, {}, createElement(QueryClientProvider, { client: qc }, createElement(PageContextCtx.Provider, { value: page }, createElement(tab)))))
  }

  it('say when the teams could not be read', () => {
    for (const [key, tab] of [['trash', TrashTab], ['recent', RecentTab]] as const) {
      const data = { items: [], total: 0, more: false, keep_days: 30 }
      expect(draw(key, tab, { ...data, teams_unread: true })).toContain('data-testid="dashboards-teams-unread"')
      expect(draw(key, tab, data)).not.toContain('teams-unread')
    }
  })
})
