import { afterEach, describe, expect, it, vi } from 'vitest'

// The edit page itself draws: a dashboard that cannot be read says so.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../strings', () => ({}))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('../api', () => ({ dashboardsApi: { get: async () => { throw Object.assign(new Error('gone'), { response: { status: 404 } }) } } }))
vi.mock('./DashboardEditor', () => ({ default: () => null }))

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mount, type Mounted } from '../renderTest'
import DashboardEditPage from './DashboardEditPage'

let mounted: Mounted | null = null

afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

describe('the edit page', () => {
  it('draws the refusal of a dashboard that is not there', async () => {
    const tree = createElement(MemoryRouter, { initialEntries: ['/dashboards/d-1/edit'] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id/edit', element: createElement(DashboardEditPage) })))
    mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, tree))
    await mounted.settle()
    expect(mounted.find('dashboard-unreadable')).toBeTruthy()
  })
})
