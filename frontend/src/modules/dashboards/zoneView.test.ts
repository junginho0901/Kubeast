import { readFileSync, readdirSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// The pages publish the zone they draw in, and a panel given none of its own draws in it: the axis (the zone its body
// gets) and the texts beside it are then the same zone. The table body is a stand-in that writes both.

vi.mock('./panels/bodies', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./panels/bodies')>()
  const { createElement: el } = await import('react')
  const { formatTime } = await import('./zoneTime')
  const Probe = ({ timezone }: { timezone?: string }) => el('p', null, `axis=${timezone ?? 'viewer'} text=${formatTime(Date.parse('2026-12-01T01:00:00Z'))}`)
  return { ...actual, PANEL_BODIES: { ...actual.PANEL_BODIES, table: Probe } }
})

vi.mock('./screenHooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./screenHooks')>()
  return { ...actual, useNearScreen: () => [{ current: null }, true], useWidth: () => [{ current: null }, 600], usePageVisible: () => true }
})

vi.mock('./usePanelResult', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./usePanelResult')>()
  const data = { frames: [{ refId: 'A', name: 'a', labels: {}, times: [1], values: [1] }], moreSeries: 0 }
  return {
    ...actual,
    usePanelResult: (requests: unknown[], _enabled: boolean, view?: string) =>
      actual.panelReadOf(null, requests.map(() => ({ skipped: false, pending: false, failed: false, data, dataUpdatedAt: 1, errorUpdatedAt: 0 })), view).read,
  }
})

import en from '@/i18n/locales/en.json'
import { ClusterContext } from '@/contexts/ClusterContext'
import { PageContextCtx, type PageContextValue } from '@/components/PageContext'
import { addDashboardsStrings } from './strings'
import DashboardViewPage from './DashboardViewPage'
import PanelFrame, { type PanelFrameProps } from './PanelFrame'
import { useShownZone } from './zoneTime'
import type { DashboardEnvelope, Panel } from './model'

const i18n = i18next.createInstance()
const before = process.env.TZ
beforeAll(async () => {
  process.env.TZ = 'Asia/Seoul'
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
afterAll(() => { process.env.TZ = before })

const ID = '00000000-0000-4000-8000-000000000008'
const panel: Panel = { kind: 'table', title: 'Pods', queries: [{ refId: 'A', expr: 'up' }] }
const envelope: DashboardEnvelope = {
  dashboard: {
    apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
    metadata: { id: ID, name: 'z', title: 'Z', scope: { cluster: 'kind-a' }, version: 1 },
    spec: { time: { from: 'now-1h', to: 'now' }, panels: { p: panel }, layout: { items: [{ panel: 'p', x: 0, y: 0, w: 12, h: 8 }] } },
  },
  visibility: 'shared', owner_user_id: 'u1', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
}
const page: PageContextValue = {
  pageType: 'other', pageTitle: '', path: '/',
  registerLayer: () => {}, unregisterLayer: () => {}, consumeContextChanged: () => false,
  getSnapshot: () => ({ pageType: 'other', pageTitle: '', path: '/', snapshotAt: '', contextChanged: false, overlays: [] }),
}

function draw(address: string, route: string, element: React.ReactElement): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['dashboards', 'one', ID], envelope)
  qc.setQueryData(['me'], { id: 'u1', name: 'me', permissions_matrix: { '*': ['resource.dashboard.read'] } })
  qc.setQueryData(['clusters-accessible'], [{ id: 'kind-a', display_name: 'Kind A' }])
  qc.setQueryDefaults(['dashboards', 'variables'], { initialData: [] })
  return renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [address] },
      createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n },
          createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
            createElement(PageContextCtx.Provider, { value: page },
              createElement(Routes, null, createElement(Route, { path: route, element }))))))))
}

describe('a page in a zone of its own, seen from Seoul', () => {
  it('writes the range line, a panel and its axis in the zone of the address', () => {
    const from = Date.parse('2026-12-01T00:00:00Z')
    const html = draw(`/dashboards/${ID}?tz=utc&from=${from}&to=${from + 3_600_000}`, '/dashboards/:id', createElement(DashboardViewPage))
    expect(html).toContain('2026-12-01 00:00:00')
    expect(html).toContain('axis=utc text=2026-12-01 01:00:00')
  })

  it('draws a panel given no zone in the zone the page published', () => {
    const fromMs = Date.parse('2026-12-01T00:00:00Z')
    const ctx: PanelFrameProps['ctx'] = { cluster: 'kind-a', screen: 'explore', fromMs, toMs: fromMs + 3_600_000, scope: { variables: [], fromMs, toMs: fromMs + 3_600_000 }, utcOffsetSec: 0 }
    const Page = () => {
      useShownZone('utc')
      return createElement(PanelFrame, { name: 'p', panel, title: 'Pods', ctx })
    }
    expect(draw('/', '/', createElement(Page))).toContain('axis=utc text=2026-12-01 01:00:00')
  })
})

const HERE = new URL('.', import.meta.url)
const source = (name: string): string => readFileSync(new URL(name, HERE), 'utf8')

describe('where the zone is published and where the viewer clock stays', () => {
  it('is published by every page that draws data', () => {
    for (const [file, line] of [
      ['DashboardViewPage.tsx', 'useShownZone(timezone, embedded)'],
      ['explore/ExplorePage.tsx', 'useShownZone(timezone)'],
      ['edit/DashboardEditor.tsx', "useShownZone(doc.spec.timezone ?? '')"],
      ['profiles/ProfilesView.tsx', 'useShownZone(zone)'],
    ]) expect(source(file), file).toContain(line)
  })

  it('keeps utils/time for the console\'s own times alone', () => {
    const console = ['AccessNotices.tsx', 'ManageTab.tsx', 'PermissionsDialog.tsx', 'DashboardHistoryPage.tsx', 'DashboardListPage.tsx', 'GrafanaLinkPage.tsx', 'LibraryPanelsTab.tsx', 'LibraryVariablesTab.tsx', 'PanelFrame.tsx', 'ProvisioningTab.tsx', 'PlaylistsTab.tsx', 'QueryInspector.tsx', 'RecentTab.tsx', 'TrashTab.tsx', 'traces/TraceDrawer.tsx', 'zoneTime.ts']
    const found = (readdirSync(HERE, { recursive: true }) as string[])
      .filter((name) => /\.tsx?$/.test(name) && !name.includes('.test.'))
      .filter((name) => /import \{[^}]*\bformatTime\b[^}]*\} from '@\/utils\/time'/.test(source(name)))
    expect(found.sort()).toEqual(console.sort())
  })
})
