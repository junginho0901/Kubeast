import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The view screen's error branch (a dashboard that could not be read) hands the floating chat its layer: the layer the
// page passes to useAIContext is read here, for each answer the service gives.
const told = vi.hoisted(() => [] as Array<{ summary: string; data?: Record<string, unknown> } | null | undefined>)
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: { summary: string; data?: Record<string, unknown> } | null | undefined) => { told.push(input) } }))

import DashboardViewPage from './DashboardViewPage'

const ID = '00000000-0000-4000-8000-000000000001'

function draw(error: unknown): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } })
  qc.getQueryCache().build(qc, { queryKey: ['dashboards', 'one', ID], queryFn: () => Promise.reject(error) })
    .setState({ status: 'error', error: error as Error, fetchStatus: 'idle', errorUpdateCount: 1, errorUpdatedAt: Date.now(), data: undefined })
  return renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [`/dashboards/${ID}`] }, createElement(QueryClientProvider, { client: qc },
    createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))
}

describe('the view screen when the dashboard could not be read', () => {
  beforeEach(() => { told.length = 0 })
  it.each([[404, 'not_found'], [403, 'refused'], [500, 'failed']])('a %i answer registers a layer in state %s', (status, state) => {
    const html = draw({ response: { status, data: { detail: 'why' } } })
    expect(html).toContain('data-testid="dashboard-unreadable"')
    const layer = told.find((l) => l)
    expect(layer?.data).toMatchObject({ screen: 'dashboard', dashboard_id: ID, state })
  })
})
