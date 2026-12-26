import { createElement, Suspense } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

// The dashboards module's pages count their loads: while the module is off the browser must load none of them
// (docs/core-and-modules.md, rule 2).
const loads = vi.hoisted(() => ({ list: 0, view: 0, edit: 0, history: 0, import: 0, preview: 0, explore: 0, chat: 0 }))
vi.mock('./dashboards/DashboardListPage', () => {
  loads.list += 1
  return { default: () => createElement('p', null, 'the list') }
})
vi.mock('./dashboards/DashboardViewPage', () => {
  loads.view += 1
  return { default: () => createElement('p', null, 'the view') }
})
vi.mock('./dashboards/edit/DashboardEditPage', () => {
  loads.edit += 1
  return { default: () => createElement('p', null, 'the editor') }
})
vi.mock('./dashboards/DashboardHistoryPage', () => {
  loads.history += 1
  return { default: () => createElement('p', null, 'the history') }
})
vi.mock('./dashboards/DashboardImportPage', () => {
  loads.import += 1
  return { default: () => createElement('p', null, 'the import') }
})
vi.mock('./dashboards/DashboardPreviewPage', () => {
  loads.preview += 1
  return { default: () => createElement('p', null, 'the preview') }
})
vi.mock('./dashboards/GrafanaLinkPage', () => ({ default: () => createElement('p', null, 'the grafana link') }))
vi.mock('./dashboards/explore/ExplorePage', () => {
  loads.explore += 1
  return { default: () => createElement('p', null, 'explore') }
})
vi.mock('./dashboards/chat/SaveChartAsPanel', () => {
  loads.chat += 1
  return { default: () => createElement('p', null, 'save as panel') }
})

// the alert window's context panel counts its loads apart from the pages: off, the window fetches none of it
const alertPanel = vi.hoisted(() => ({ loads: 0 }))
vi.mock('./dashboards/alerts/enrich/AlertEnrichPanel', () => {
  alertPanel.loads += 1
  return { default: () => createElement('p', null, 'the alert panel') }
})

vi.mock('./dashboards/signals/MetricsPage', () => ({ default: () => createElement('p', null, 'signal') }))
vi.mock('./dashboards/signals/LogsPage', () => ({ default: () => createElement('p', null, 'signal') }))
vi.mock('./dashboards/signals/TracesPage', () => ({ default: () => createElement('p', null, 'signal') }))
vi.mock('./dashboards/signals/ProfilesPage', () => ({ default: () => createElement('p', null, 'signal') }))
vi.mock('./dashboards/coverage/CoveragePage', () => ({ default: () => createElement('p', null, 'coverage') }))
vi.mock('./dashboards/serviceMap/ServiceMapPage', () => ({ default: () => createElement('p', null, 'service map') }))

const PATHS = ['dashboards', 'dashboards/new', 'dashboards/import', 'dashboards/preview/:approvalId', 'dashboards/grafana/:uid', 'dashboards/:id', 'dashboards/:id/edit', 'dashboards/:id/history', 'explore', 'metrics', 'logs', 'traces', 'profiles', 'coverage', 'service-map', 'app-map']

import { client } from '@/services/api/client'
import type { ClusterFeatures } from '@/services/api'
import { ClusterProvider } from '@/contexts/ClusterProvider'
import type { MenuSwitch } from '@/modules/contract'
import { consoleModule } from '@/modules/console/contract'
import { dashboardsModule } from '@/modules/dashboards/contract'
import { MODULES, aiUsagePanels, alertPanels, alertScreenTabs, alertTabs, chatChartActions, drawerTabs, enabledModules, menuGroups, moduleRedirects, moduleRoutes } from '@/modules/registry'
import ModuleOn from '@/modules/ModuleOn'
import type { ChatChartQuery } from '@/utils/chatChart'
import layoutSrc from '@/components/Layout.tsx?raw'
import lazyDrawerSrc from '@/components/LazyResourceDetailDrawer.tsx?raw'

// The dashboards module is off by default (chart modules.dashboards.enabled: false). Then the console is what it is
// without the module — the menus, routes, old addresses and drawer tabs of console alone — the module's addresses are
// the page of an unknown address, and the browser fetches none of its pages, so none of its reads goes out.

const SWITCHES: MenuSwitch[] = ['ai', 'alerts', 'cost', 'policyReports', 'investigations', 'hygiene', 'accessRequests', 'accessReview', 'obsAny', 'obsMetrics', 'obsLogs', 'obsTraces', 'obsProfiles', 'obsCalls', 'obsCoverage', 'obsStores', 'alertTargets']
const all = Object.fromEntries(SWITCHES.map((s) => [s, true])) as Record<MenuSwitch, boolean>

// What App.tsx draws at one of the module's addresses: the page behind ModuleOn, the unknown address while it is off.
function drawAddress(path: string, modulesOn: string[] | 'pending') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['clusters-accessible'], [{ id: 'self', display_name: 'self' }])
  if (modulesOn !== 'pending') qc.setQueryData(['cluster-features', 'self'], { prometheus: { enabled: true }, modules: { enabled: modulesOn } } satisfies ClusterFeatures)
  const route = dashboardsModule.routes.find((r) => r.path === path)!
  return renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [`/${path}?cluster=self`] },
    createElement(QueryClientProvider, { client: qc },
      createElement(ClusterProvider, null,
        createElement(ModuleOn, {
          name: 'dashboards',
          off: createElement('p', null, 'not found'),
          children: createElement(Suspense, { fallback: createElement('p', null, 'loading the page') }, createElement(route.page)),
        })))))
}

describe('the dashboards module switched off', () => {
  it('is off unless the chart turns it on, and the registry knows it', () => {
    expect([dashboardsModule.name, dashboardsModule.stage, dashboardsModule.enabledByDefault, dashboardsModule.alwaysOn]).toEqual(['dashboards', 'alpha', false, undefined])
    expect(MODULES).toContain(dashboardsModule)
    expect(dashboardsModule.routes.map((r) => r.path)).toEqual(PATHS)
  })

  it('leaves the menus, routes, old addresses and drawer tabs as console alone gives them', () => {
    for (const on of [[], ['console'], ['console', 'deploy', 'ci']]) {
      const modules = enabledModules(MODULES, on)
      expect(modules.map((m) => m.name), on.join()).toEqual(['console'])
      expect(menuGroups(all, modules)).toEqual(menuGroups(all, [consoleModule]))
      expect(moduleRoutes(modules)).toEqual(moduleRoutes([consoleModule]))
      expect(moduleRedirects(modules)).toEqual(moduleRedirects([consoleModule]))
      expect(drawerTabs(modules)).toEqual(drawerTabs([consoleModule]))
      expect(drawerTabs(modules).map((t) => t.id)).toEqual(['info', 'yaml'])
      expect(chatChartActions(modules)).toEqual([])
      expect(alertPanels(modules)).toEqual([])
      expect(aiUsagePanels(modules)).toEqual([])
      expect(alertTabs(modules)).toEqual([])
      expect(alertScreenTabs(modules)).toEqual([])
    }
    expect(alertPanel.loads).toBe(0)
    expect(menuGroups(all, enabledModules(MODULES, ['console'])).map((g) => g.id)).not.toContain('observability')
  })

  it('reads the cluster\'s sources for a drawer tab only while a drawer is open and some tab asks (module off: no tab asks, nothing is read)', () => {
    expect(lazyDrawerSrc).toMatch(/useObsSources\(currentCluster \?\? undefined, \{ enabled: !!target && tabs\.some\(\(x\) => !!x\.when\) \}\)/)
    expect(lazyDrawerSrc.indexOf('if (!target) return null')).toBeGreaterThan(lazyDrawerSrc.indexOf('useObsSources('))
    expect(lazyDrawerSrc).toMatch(/<ResourceDetailDrawer key=\{currentCluster\} tabs=\{tabs\} access=\{/)
    expect(drawerTabs(enabledModules(MODULES, ['console'])).some((t) => !!t.when)).toBe(false)
    expect(drawerTabs(enabledModules(MODULES, ['console', 'dashboards'])).some((t) => !!t.when)).toBe(true)
  })

  it("gives both chats the chat graphs' actions of the modules on, from the layout", () => {
    expect(layoutSrc).toMatch(/const chartActions = useMemo\(\(\) => chatChartActions\(enabledModules\(MODULES, modulesOn\)\), \[modulesOn\]\)/)
    expect(layoutSrc).toMatch(/<ChatChartActionsContext\.Provider value=\{chartActions\}>/)
    expect(layoutSrc.indexOf('<ChatChartActionsContext.Provider')).toBeLessThan(layoutSrc.indexOf('<FloatingAIChat />'))
    expect(layoutSrc.indexOf('</ChatChartActionsContext.Provider>')).toBeGreaterThan(layoutSrc.indexOf('<Outlet />'))
  })

  it('draws its addresses as an unknown address and fetches none of its pages, nor sends a read', async () => {
    const sent: string[] = []
    const adapter = client.defaults.adapter
    client.defaults.adapter = async (config) => {
      sent.push(String(config.url))
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config }
    }
    try {
      const drawn = [...PATHS.map((p) => drawAddress(p, ['console'])), drawAddress('dashboards', 'pending'), drawAddress('explore', 'pending')]
      await new Promise((r) => setTimeout(r, 20))
      expect(drawn.map((h) => (h.includes('<p>not found</p>') ? 'off' : h.includes('route-loading') ? 'waits' : h))).toEqual([...PATHS.map(() => 'off'), 'waits', 'waits'])
      expect(loads).toEqual({ list: 0, view: 0, edit: 0, history: 0, import: 0, preview: 0, explore: 0, chat: 0 })
      expect(sent.filter((u) => u.startsWith('/dashboards') || u.includes('/prometheus/') || u.includes('/logsearch/'))).toEqual([])
    } finally {
      client.defaults.adapter = adapter
    }
  })

  it('fetches its pages, and shows its menu, once the chart turns it on', async () => {
    const drawn = PATHS.map((p) => drawAddress(p, ['console', 'dashboards']))
    expect(drawn.every((h) => h.includes('loading the page'))).toBe(true)
    // the editor serves two addresses from one chunk
    await vi.waitFor(() => expect(loads).toEqual({ list: 1, view: 1, edit: 1, history: 1, import: 1, preview: 1, explore: 1, chat: 0 }))
    const on = enabledModules(MODULES, ['console', 'dashboards'])
    expect(moduleRoutes(on).map((r) => r.path)).toEqual(expect.arrayContaining(PATHS))
    expect(menuGroups(all, on).find((g) => g.id === 'observability')?.items.map((i) => i.href)).toEqual(['/dashboards', '/explore', '/metrics', '/logs', '/traces', '/profiles', '/service-map', '/coverage', '/admin/clusters#stores'])
    // the chat graphs' action: named while the module is on, its chunk fetched once a graph of a known query draws it
    const actions = chatChartActions(on)
    // the resource drawer's Related panels tab (its `when` decides per object): named while the module is on, its chunk not fetched before it is opened
    expect(drawerTabs(on).map((t) => t.id)).toEqual(['info', 'relatedPanels', 'appMap', 'yaml'])
    expect(actions.map((a) => [a.id, a.order])).toEqual([['dashboards-save-panel', 10], ['dashboards-read-again', 20]])
    // the alert window's panel: named while the module is on, its chunk not fetched until the window draws it
    expect(alertPanels(on).map((p) => [p.id, p.order])).toEqual([['dashboards-alert-enrich', 10], ['dashboards-guided-checks', 20]])
    expect(alertPanel.loads).toBe(0)
    // Admin > AI usage's marks panel: named while the module is on, its chunk fetched only when that screen draws it
    expect(aiUsagePanels(on).map((p) => [p.id, p.order])).toEqual([['dashboards-ai-marks', 10]])
    // the Alerts screen's Rules tab: named while the module is on, drawn (and read) only once pressed
    expect(alertScreenTabs(on).map((t) => [t.id, t.testId])).toEqual([['rules', 'alert-tab-rules']])
    expect(loads.chat).toBe(0)
    const query: ChatChartQuery = { store: 'prometheus', expr: 'up', title: 'up', unit: '', range: { from: 'now-1h', to: 'now' } }
    const actionDrawn = renderToStaticMarkup(createElement(Suspense, { fallback: createElement('p', null, 'loading the action') }, createElement(actions[0].action, { query, sessionCluster: null })))
    expect(actionDrawn).toContain('loading the action')
    await vi.waitFor(() => expect(loads.chat).toBe(1))
  })
})
