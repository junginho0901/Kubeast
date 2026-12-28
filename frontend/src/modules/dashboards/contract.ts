import { lazy } from 'react'
import { ChartLine, Database, Flame, LayoutGrid, Network, Radar } from '@/components/ui/icons'
import type { ModuleContract } from '@/modules/contract'
import { quietImport } from '@/utils/quietImport'
import { traceIdOf } from './traces/traceParam'
import { compareIdsOf } from './traces/diff/compareParam'
import { filesOpen } from './traces/upload/filesParam'
import { RELATED_TAB_ID, relatedShown } from './drawer/related'
import { APP_MAP_TAB_ID, appMapShown } from './appMap/appMapShown'
import { EXPLORE_ICON, SIGNAL_ICONS } from './signals/signalIcons'

// The dashboards module's screens part (docs/core-and-modules.md, "To be decided"; the chart's part is
// helm/kubeast/files/modules/dashboards.yaml). Off by default: the shell draws this menu, these routes and the chat
// graphs' action only while /cluster/features names the module (modules/registry, ModuleOn), and the pages below are
// chunks of their own, so a browser fetches none of them while it is off.

const DashboardList = lazy(() => import('./DashboardListPage'))
const DashboardView = lazy(() => import('./DashboardViewPage'))
const DashboardEdit = lazy(() => import('./edit/DashboardEditPage'))
const DashboardPreview = lazy(() => import('./DashboardPreviewPage'))
const GrafanaLink = lazy(() => import('./GrafanaLinkPage'))
const DashboardHistory = lazy(() => import('./DashboardHistoryPage'))
const DashboardImport = lazy(() => import('./DashboardImportPage'))
const Explore = lazy(() => import('./explore/ExplorePage'))
const MetricsScreen = lazy(() => import('./signals/MetricsPage'))
const LogsScreen = lazy(() => import('./signals/LogsPage'))
const TracesScreen = lazy(() => import('./signals/TracesPage'))
const ProfilesScreen = lazy(() => import('./signals/ProfilesPage'))
const CoverageScreen = lazy(() => import('./coverage/CoveragePage'))
const ServiceMapScreen = lazy(() => import('./serviceMap/ServiceMapPage'))
const AppMapScreen = lazy(() => import('./appMap/AppMapPage'))
const AppMapTab = lazy(() => import('./appMap/AppMapTab'))
// asked for when the pointer passes the icon rail: said in its place, so no typed text goes with a reload
const StarredNav = lazy(() => quietImport(() => import('./nav/StarredNav')))
const SaveChartAsPanel = lazy(() => import('./chat/SaveChartAsPanel'))
const ReadAgain = lazy(() => import('./chat/ReadAgain'))
const TraceDrawer = lazy(() => import('./traces/TraceDrawer'))
const TraceCompareDrawer = lazy(() => import('./traces/diff/TraceCompareDrawer'))
const TraceFilesDrawer = lazy(() => import('./traces/upload/TraceFilesDrawer'))
const RelatedPanels = lazy(() => import('./drawer/RelatedPanels'))
const AlertEnrichPanel = lazy(() => import('./alerts/enrich/AlertEnrichPanel'))
const GuidedChecks = lazy(() => import('./ai/guided/GuidedChecks'))
const AIMarksPanel = lazy(() => import('./ai/AIMarksPanel'))
const AlertRulesTab = lazy(() => import('./alerts/rules/AlertRulesTab'))

export const dashboardsModule: ModuleContract = {
  name: 'dashboards',
  stage: 'alpha',
  enabledByDefault: false,
  menus: [
    {
      // Observability > Dashboards: opened by the module's read key, resource.dashboard.read, with no menu key of its own
      id: 'observability',
      label: 'nav.observability',
      order: 15,
      requiredPermission: 'resource.dashboard.read',
      items: [
        { label: 'nav.dashboards', defaultLabel: 'Dashboards', href: '/dashboards', icon: LayoutGrid, testId: 'nav-dashboards', below: StarredNav, order: 10 },
        // one query run at once and drawn as a panel; its reads are the panels' (the module's query routes)
        { label: 'nav.explore', defaultLabel: 'Explore', href: '/explore', icon: EXPLORE_ICON, testId: 'nav-explore', when: 'obsAny', order: 20 },
        // one line per signal, each only on a cluster that has that signal's source (obsMenu)
        { label: 'nav.metrics', defaultLabel: 'Metrics', href: '/metrics', icon: SIGNAL_ICONS.metrics, testId: 'nav-metrics', when: 'obsMetrics', order: 30 },
        { label: 'nav.logs', defaultLabel: 'Logs', href: '/logs', icon: SIGNAL_ICONS.logs, testId: 'nav-logs', when: 'obsLogs', order: 40 },
        { label: 'nav.traces', defaultLabel: 'Traces', href: '/traces', icon: SIGNAL_ICONS.traces, testId: 'nav-traces', when: 'obsTraces', order: 50 },
        { label: 'nav.profiles', defaultLabel: 'Profiles', href: '/profiles', icon: Flame, testId: 'nav-profiles', when: 'obsProfiles', order: 60 },
        // who calls whom in one namespace: only where the install's call graph is on and a metrics store reads it
        { label: 'nav.serviceMap', defaultLabel: 'Service map', href: '/service-map', icon: Network, testId: 'nav-service-map', when: 'obsCalls', order: 70 },
        // the coverage map: a store is there and the person's grant holds no namespace limit
        { label: 'nav.coverage', defaultLabel: 'Coverage', href: '/coverage', icon: Radar, testId: 'nav-coverage', when: 'obsCoverage', order: 80 },
        // the stores of each cluster are kept on the Admin clusters page (its Stores dialog: the default, the check); a person who may list clusters is led there
        { label: 'nav.dataSources', defaultLabel: 'Data sources', href: '/admin/clusters#stores', icon: Database, testId: 'nav-data-sources', when: 'obsStores', match: () => false, order: 90 },
      ],
    },
  ],
  // new, import and preview are words the service never gives an id (a UUID), and the router ranks them above :id
  routes: [
    { path: 'dashboards', page: DashboardList },
    { path: 'dashboards/new', page: DashboardEdit },
    { path: 'dashboards/import', page: DashboardImport },
    { path: 'dashboards/preview/:approvalId', page: DashboardPreview },
    { path: 'dashboards/grafana/:uid', page: GrafanaLink },
    { path: 'dashboards/:id', page: DashboardView },
    { path: 'dashboards/:id/edit', page: DashboardEdit },
    { path: 'dashboards/:id/history', page: DashboardHistory },
    { path: 'explore', page: Explore },
    { path: 'metrics', page: MetricsScreen },
    { path: 'logs', page: LogsScreen },
    { path: 'traces', page: TracesScreen },
    { path: 'profiles', page: ProfilesScreen },
    // the coverage map: its menu line is in the Observability group above, the route is here so a module that is off has none
    { path: 'coverage', page: CoverageScreen },
    { path: 'service-map', page: ServiceMapScreen },
    // one app in the middle of its callers and callees: reached from the Service map's box menu and a workload's drawer, with no menu line (it means nothing until an app is chosen)
    { path: 'app-map', page: AppMapScreen },
  ],
  // "Save as panel" under a chat graph of a PromQL query an AI tool ran, its code fetched once such a graph is drawn
  chatChartActions: [{ id: 'dashboards-save-panel', order: 10, action: SaveChartAsPanel }, { id: 'dashboards-read-again', order: 20, action: ReadAgain }],
  // the trace view over any screen, for ?trace=<trace ID>: its code fetched only when an address names a trace
  overlays: [
    { id: 'dashboards-trace', order: 10, when: (search) => traceIdOf(search) !== null, overlay: TraceDrawer },
    // two traces side by side for ?compare=<a>,<b>, and trace files opened in the browser for ?traceFiles=1; each fetched only when an address names it
    { id: 'dashboards-trace-compare', order: 20, when: (search) => compareIdsOf(search) !== null, overlay: TraceCompareDrawer },
    { id: 'dashboards-trace-files', order: 30, when: (search) => filesOpen(search), overlay: TraceFilesDrawer },
  ],
  // "Related panels" in a Pod's or Node's drawer, between Info and YAML: in the row only where the cluster has a metrics
  // store and the person holds the keys (drawer/related.ts), its code fetched when the tab is opened
  // and "App map" after it for a Deployment, StatefulSet or DaemonSet where the call graph is read (appMapShown), its read made only when the tab is opened
  drawerTabs: [
    { id: RELATED_TAB_ID, label: 'nav.relatedPanels', defaultLabel: 'Related panels', icon: ChartLine, order: 15, when: relatedShown, panel: RelatedPanels },
    { id: APP_MAP_TAB_ID, label: 'nav.appMap', defaultLabel: 'App map', icon: Network, order: 17, when: appMapShown, panel: AppMapTab },
  ],
  // the alert window's context for crash loops, OOM kills, a node not ready, a failed Job and an image that cannot be pulled
  // and, below it, the guided checks: a symptom's steps pressed one at a time (nothing is read before a press)
  alertPanels: [
    { id: 'dashboards-alert-enrich', order: 10, panel: AlertEnrichPanel },
    { id: 'dashboards-guided-checks', order: 20, panel: GuidedChecks },
  ],
  // the dashboards in the Go to window (Ctrl+K): read once when the first letter is typed there, for a person who holds the read key
  goTo: { group: 'Dashboards', permission: 'resource.dashboard.read', load: () => quietImport(() => import('./goTo')).then((m) => m.dashboardGoToItems()) },
  // the marks people gave the dashboard AI's answers, under Admin > AI usage's table, read once when the screen opens
  aiUsagePanels: [{ id: 'dashboards-ai-marks', order: 10, panel: AIMarksPanel }],
  // the "Rules" tab of the Alerts screen: the cluster's alerting rules, read once when the tab is pressed
  alertScreenTabs: [{ id: 'rules', label: 'dashboards.alertRules.tab', defaultLabel: 'Rules', order: 10, testId: 'alert-tab-rules', panel: AlertRulesTab }],
}
