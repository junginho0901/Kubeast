import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))

import en from '@/i18n/locales/en.json'
import { ClusterContext } from '@/contexts/ClusterContext'
import { addDashboardsStrings } from './strings'
import { changesOn, changesSomewhere, exportsOn, limitedOn, lockedOf, withLocked, type Grants } from './access'
import DashboardViewPage from './DashboardViewPage'
import DashboardListPage from './DashboardListPage'
import { HistoryView } from './DashboardHistoryPage'
import type { DashboardEnvelope, VersionRow } from './model'

// A grant limited to namespaces reads a cluster's dashboards and changes, imports and exports none (dashboards-service
// refuses each). The screens offer it no control the service would refuse, as Explore offers it no "Add to dashboard":
// no Edit and no Export on the view, no Restore in the history, no Delete in the editor, and no Import or New in the
// list unless another cluster's grant may change dashboards.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const READ = 'resource.dashboard.read'
const WRITE = 'resource.dashboard.write'
const writer: Grants = { permissions_matrix: { c1: [READ, WRITE] } }
const limited: Grants = { permissions_matrix: { c1: [READ, WRITE] }, cluster_namespaces: { c1: ['web'] } }
const limitedReader: Grants = { permissions_matrix: { c1: [READ] }, cluster_namespaces: { c1: ['web'] } }
const reader: Grants = { permissions_matrix: { c1: [READ] } }
const admin: Grants = { permissions_matrix: { '*': ['*'] } }

describe('what a grant may change or export', () => {
  it('changes a dashboard of a cluster it holds write on, by a grant not limited to namespaces', () => {
    expect([writer, limited, reader, admin, undefined].map((g) => changesOn(g, 'c1'))).toEqual([true, false, false, true, false])
    // a dashboard of every cluster asks the "*" entry
    expect([changesOn(writer, '*'), changesOn(writer, ''), changesOn(admin, '*')]).toEqual([false, false, true])
    expect(changesOn({ permissions_matrix: { '*': [READ, WRITE] }, cluster_namespaces: { '*': ['web'] } }, '')).toBe(false)
  })

  it('exports what it reads unless its grant there is limited to namespaces', () => {
    expect([writer, limited, limitedReader, reader].map((g) => exportsOn(g, 'c1'))).toEqual([true, false, false, true])
    expect([limitedOn(limited, 'c1'), limitedOn(limited, 'c2'), limitedOn({ cluster_namespaces: { c1: [] } }, 'c1')]).toEqual([true, false, false])
  })

  it('imports and makes dashboards while some cluster\'s grant may change them', () => {
    expect([writer, limited, reader, admin].map(changesSomewhere)).toEqual([true, false, false, true])
    expect(changesSomewhere({ permissions_matrix: { c1: [READ, WRITE], c2: [READ, WRITE] }, cluster_namespaces: { c1: ['web'] } })).toBe(true)
  })
})

const ID = '00000000-0000-4000-8000-000000000041'
const envelope: DashboardEnvelope = {
  dashboard: {
    apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
    metadata: { id: ID, name: 'nodes', title: 'Nodes', scope: { cluster: 'c1' }, version: 3 },
    spec: { time: { from: 'now-6h', to: 'now' }, panels: {}, layout: {} },
  },
  visibility: 'shared', owner_user_id: 'u1', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-03T00:00:00Z',
}

function draw(el: ReactElement, me: Grants, address = '/'): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { id: 'u1', name: 'me', ...me })
  qc.setQueryData(['dashboards', 'one', ID], envelope)
  qc.setQueryData(['clusters-accessible'], [{ id: 'c1', display_name: 'Cluster one' }])
  qc.setQueryData(['dashboards', 'list', '', []], { items: [], total: 0, more: false })
  qc.setQueryDefaults(['dashboards', 'variables'], { initialData: [] })
  return renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [address] },
      createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n },
          createElement(ClusterContext.Provider, { value: { currentCluster: 'c1', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } }, el)))))
}
const view = (me: Grants) => draw(createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })), me, `/dashboards/${ID}`)

describe('the controls a grant limited to namespaces is not offered', () => {
  it('the view offers Edit to a writer only and Export to anyone whose grant is not limited', () => {
    const shown = (me: Grants) => ['dashboard-edit', 'dashboard-history-link', 'dashboard-export'].filter((id) => view(me).includes(`data-testid="${id}"`))
    expect(shown(writer)).toEqual(['dashboard-edit', 'dashboard-history-link', 'dashboard-export'])
    expect(shown(reader)).toEqual(['dashboard-history-link', 'dashboard-export'])
    expect(shown(limited)).toEqual(['dashboard-history-link'])
    expect(shown(limitedReader)).toEqual(['dashboard-history-link'])
  })

  it('the history offers Restore to a writer whose grant is not limited', () => {
    const versions: VersionRow[] = [
      { version: 3, author_user_id: 'u1', message: '', created_at: '2026-12-03T00:00:00Z' },
      { version: 2, author_user_id: 'u1', message: '', created_at: '2026-12-02T00:00:00Z' },
    ]
    const history = (me: Grants) => draw(createElement(HistoryView, { id: ID, envelope, versions, loading: false, refreshing: false, onRefresh: () => {} }), me)
    expect(history(writer)).toContain('data-testid="history-restore"')
    expect(history(limited)).not.toContain('data-testid="history-restore"')
    expect(history(limited)).toContain('data-testid="history-view"')
  })

  it('a locked dashboard\'s history offers no Restore and says it is locked, to a person who may change it', () => {
    const versions: VersionRow[] = [
      { version: 3, author_user_id: 'u1', message: '', created_at: '2026-12-03T00:00:00Z' },
      { version: 2, author_user_id: 'u1', message: '', created_at: '2026-12-02T00:00:00Z' },
    ]
    const lockedEnvelope = { ...envelope, dashboard: { ...envelope.dashboard, spec: { ...envelope.dashboard.spec, ext: { editable: false } } } }
    const history = (me: Grants) => draw(createElement(HistoryView, { id: ID, envelope: lockedEnvelope, versions, loading: false, refreshing: false, onRefresh: () => {} }), me)
    expect(history(writer)).not.toContain('data-testid="history-restore"')
    expect(history(writer)).toContain('data-testid="history-locked"')
    expect(history(writer)).toContain('data-testid="history-view"')
    expect(history(limited)).not.toContain('data-testid="history-locked"')
  })

  it('the list offers Import and New while some cluster\'s grant may change dashboards', () => {
    const list = (me: Grants) => draw(createElement(DashboardListPage), me)
    expect(list(writer)).toContain('data-testid="dashboards-import"')
    expect(list(limited)).not.toContain('data-testid="dashboards-import"')
    expect(list(limited)).not.toContain('data-testid="dashboards-new"')
  })
})

describe('a locked dashboard', () => {
  const doc = (ext?: Record<string, unknown>) => ({ spec: { ext, panels: {} } })
  it('is locked only by editable false', () => {
    expect(lockedOf(doc({ editable: false }))).toBe(true)
    expect(lockedOf(doc({ editable: true }))).toBe(false)
    expect(lockedOf(doc())).toBe(false)
    expect(lockedOf(undefined)).toBe(false)
  })
  it('changes nothing but the lock when it is set or lifted, and gives the same dashboard when nothing changes', () => {
    const d = doc({ editable: false, other: 1 })
    expect(withLocked(d, false).spec.ext).toEqual({ editable: true, other: 1 })
    expect(withLocked(doc(), true).spec.ext).toEqual({ editable: false })
    expect(withLocked(d, true)).toBe(d)
  })
})
