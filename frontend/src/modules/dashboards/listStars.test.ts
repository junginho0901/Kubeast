import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from './strings'
import type { DashboardList, DashboardSummary } from './model'
import type { RecentView } from './stars'
import DashboardListPage from './DashboardListPage'

// The Dashboards list with the person's marks: the stars come first and are told on the button, nothing of the marks
// is drawn where the service does not serve them, the folder path is links and the Recent tab shows with a view to list.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const row = (n: number, over: Partial<DashboardSummary> = {}): DashboardSummary => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, name: `d${n}`, title: `Dashboard ${n}`, folder: '', tags: [],
  scope: { cluster: 'c1' }, visibility: 'shared', owner_user_id: 'u1', version: 1, updated_at: '2026-12-04T00:00:00Z', ...over,
})

function draw(items: DashboardSummary[], marks: { starred?: string[]; recent?: RecentView[]; tab?: string } = {}): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  qc.setQueryData(['me'], { permissions_matrix: { c1: ['resource.dashboard.read'] } })
  qc.setQueryData(['dashboards', 'list', '', []], { items, total: items.length, more: false } satisfies DashboardList)
  if (marks.starred) qc.setQueryData(['dashboards', 'starred'], new Set(marks.starred))
  if (marks.recent) qc.setQueryData(['dashboards', 'recent'], { items: marks.recent, total: marks.recent.length })
  const at = `/dashboards${marks.tab ? `?tab=${marks.tab}` : ''}`
  return renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [at] }, createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n }, createElement(DashboardListPage)))))
}

const titles = (html: string) => [...html.matchAll(/data-testid="dashboards-row".*?>(?:<td[^>]*>.*?<\/td>)<td[^>]*><a [^>]*>(.*?)<\/a>/g)].map((m) => m[1])

describe('the stars on the list', () => {
  const items = [row(1), row(2), row(3), row(4)]

  it('puts the starred dashboards first and marks their button pressed', () => {
    const html = draw(items, { starred: [items[2].id, items[0].id] })
    expect(titles(html)).toEqual(['Dashboard 1', 'Dashboard 3', 'Dashboard 2', 'Dashboard 4'])
    expect(html.match(/aria-pressed="true"[^>]*aria-label="Take the star off/g)).toHaveLength(2)
    expect(html.match(/aria-label="Star Dashboard/g)).toHaveLength(2)
    expect(html).toContain('data-testid="dashboards-starred-only"')
  })

  it('draws no star, no switch and the order as it came where the service serves no stars', () => {
    const html = draw(items)
    expect(titles(html)).toEqual(['Dashboard 1', 'Dashboard 2', 'Dashboard 3', 'Dashboard 4'])
    expect(html).not.toContain('data-testid="dashboards-star"')
    expect(html).not.toContain('dashboards-starred-only')
    expect(html).not.toContain('dashboards-tab-recent')
  })

  it('writes a folder path as one link per name, each choosing the folders from the first down to it', () => {
    const html = draw([row(1, { folder: 'team/web' }), row(2, { folder: '' })])
    const path = html.match(/data-testid="dashboards-folder-path">(.*?)<\/span><\/td>/)?.[1] ?? ''
    expect(path.match(/<button/g)).toHaveLength(2)
    expect(path).toContain('>team</button>')
    expect(path).toContain('>web</button>')
  })
})

describe('the recent tab', () => {
  const view: RecentView = { ...row(7, { title: 'Seen lately', folder: 'ops' }), viewed_at: '2026-12-10T10:00:00Z' }

  it('shows with a view to list, and draws its dashboards when chosen', () => {
    const list = draw([row(1)], { recent: [view] })
    expect(list).toContain('data-testid="dashboards-tab-recent"')
    const tab = draw([row(1)], { recent: [view], tab: 'recent' })
    expect(tab).toContain('data-testid="dashboards-recent-row"')
    expect(tab).toContain('Seen lately')
    expect(tab).not.toContain('data-testid="dashboards-table"')
  })

  it('does not show with none to list', () => {
    expect(draw([row(1)], { recent: [] })).not.toContain('dashboards-tab-recent')
  })
})
