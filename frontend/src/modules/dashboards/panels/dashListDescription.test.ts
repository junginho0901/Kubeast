import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }))
vi.mock('../api', () => ({ dashboardsApi: {} }))

import type { DashboardSummary } from '../model'
import { DashRows } from './DashListPanel'

// A dashboard list row shows an info icon, with the start of the dashboard's description on hover, for a dashboard that has one.

const row = (id: string, description?: string): DashboardSummary => ({ id, name: id, title: `Title ${id}`, folder: 'ops', tags: [], scope: { cluster: 'c1' }, visibility: 'shared', owner_user_id: 'u', version: 1, updated_at: '2026-12-15T00:00:00Z', ...(description ? { description } : {}) }) as DashboardSummary

describe('the dashboard list rows', () => {
  it('draw the description icon for a dashboard with a description and none for one without', () => {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(DashRows, { items: [row('a', 'Traffic overview'), row('b')], more: false })))
    expect(html.match(/data-testid="dashlist-description"/g)).toHaveLength(1)
    expect(html).toContain('title="Traffic overview"')
  })
})
