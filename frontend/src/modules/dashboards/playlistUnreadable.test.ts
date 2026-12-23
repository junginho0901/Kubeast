import { afterEach, describe, expect, it, vi } from 'vitest'

// A playlist on a wall moves on from a dashboard that cannot be read, and a kiosk turned off stays off.

const seen = vi.hoisted(() => ({ navigated: [] as string[], reads: 0 }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('react-router-dom', async (importActual) => {
  const actual = await importActual<typeof import('react-router-dom')>()
  return { ...actual, useNavigate: () => (to: unknown) => { seen.navigated.push(String(to)) } }
})
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: ['dashboards'], known: true }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('./api', () => ({
  dashboardsApi: { get: async () => { throw Object.assign(new Error('gone'), { response: { status: 404 } }) } },
  queryApi: {},
  QUERY_BASE: '/obs',
}))
vi.mock('./playlists', () => ({
  playlistsApi: { get: async () => { seen.reads++; return { interval_seconds: 30, items: [{ dashboard_id: 'd-1' }, { dashboard_id: 'd-2' }] } } },
}))

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import DashboardViewPage from './DashboardViewPage'

let mounted: Mounted | null = null

afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  vi.restoreAllMocks()
})

describe('a playlist that reaches a dashboard that cannot be read', () => {
  it('moves to the next one after the interval', async () => {
    const timers: { run: () => void; ms: number }[] = []
    const window_ = (globalThis as unknown as { window: Record<string, unknown> }).window
    const document_ = (globalThis as unknown as { document: Record<string, unknown> }).document
    Object.assign(document_, { hidden: false })
    Object.assign(window_, { setInterval: (run: () => void, ms: number) => { timers.push({ run, ms }); return timers.length }, clearInterval: () => {} })
    const tree = createElement(MemoryRouter, { initialEntries: ['/dashboards/d-1?playlist=p'] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))
    mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, tree))
    await mounted.settle()
    expect(mounted.find('dashboard-unreadable')).toBeTruthy()
    const run = timers.find((t) => t.ms === 30_000)
    expect(run).toBeTruthy()
    run?.run()
    expect(seen.navigated).toEqual(['/dashboards/d-2?playlist=p'])
    expect(seen.reads).toBe(1)
  })
})
