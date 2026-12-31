// The project site's demo: screens of the released console (release.json, imported unchanged from its source) on
// sample data answered in the page. ./sample/install goes first so no console module runs before the stand-ins.
import './sample/install'
import React, { lazy, Suspense, useEffect, type ComponentType, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { HashRouter, Link, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { FileCode, Info } from 'lucide-react'
import type { DrawerTab } from '@/modules/contract'
import { clearCreated } from '@/services/createdNoticeStore'
import { queryDefaults } from '@/services/queryDefaults'
import { ClusterProvider } from '@/contexts/ClusterProvider'
import { PageContextProvider } from '@/components/PageContextProvider'
import ConfirmProvider from '@/components/ConfirmProvider'
import SnackbarProvider from '@/components/ui/Snackbar'
import { TitleTooltip } from '@/components/ui/Tooltip'
import { restoreColorMode } from '@/utils/colorMode'
import { ResourceDetailProvider } from '@/components/ResourceDetailProvider'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import RequireAuth from '@/components/RequireAuth'
import ClusterGate from '@/components/ClusterGate'
import i18n from '@/i18n'
import { advance, podLogText } from './sample/cluster'
import { setLang } from './sample/notice'
import './demo.css'

// As the console's main.tsx and public/color-mode.js do: the colour mode (the default one, as nothing is stored), and on
// Windows and Linux the font served with the app.
restoreColorMode()
if (!/Mac|iP(hone|ad|od)/.test(navigator.platform)) {
  const sheet = document.createElement('link')
  sheet.rel = 'stylesheet'
  sheet.href = import.meta.env.BASE_URL + 'fonts/pretendard/pretendard.css'
  document.head.appendChild(sheet)
}

const Pods = lazy(() => import('@/pages/workloads/Pods'))
const Dashboard = lazy(() => import('@/pages/Dashboard'))
const ClusterView = lazy(() => import('@/pages/ClusterView'))
const InfraMap = lazy(() => import('@/pages/InfraMap'))
const Monitoring = lazy(() => import('@/pages/Monitoring'))
const Cost = lazy(() => import('@/pages/Cost'))
const Releases = lazy(() => import('@/pages/helm/Releases'))
const ReleaseDetail = lazy(() => import('@/pages/helm/ReleaseDetail'))
const AdminAudit = lazy(() => import('@/pages/AdminAudit'))
const Applications = lazy(() => import('@/pages/applications/Applications'))
const ApplicationView = lazy(() => import('@/pages/applications/ApplicationView'))
const ResourceGraph = lazy(() => import('@/pages/ResourceGraph'))
const loadAIChat = () => import('@/pages/AIChat')
let AIChat: ComponentType = lazy(loadAIChat)

const Dashboards = lazy(() => import('@/modules/dashboards/DashboardListPage'))
const DashboardView = lazy(() => import('@/modules/dashboards/DashboardViewPage'))
const DashboardHistory = lazy(() => import('@/modules/dashboards/DashboardHistoryPage'))
const FloatingAIChat = lazy(() => import('@/components/FloatingAIChat'))
const Explore = lazy(() => import('@/modules/dashboards/explore/ExplorePage'))
// Every resource kind's panel, the YAML editor and the terminals: fetched with the first object opened, as in the console.
const ResourceDetailDrawer = lazy(() => import('@/components/ResourceDetailDrawer'))

// The console writes "Open in Explore" as a link to its own root, in a new window. Here the root is the project site's,
// so the demo opens that address in its own page.
document.addEventListener('click', (event) => {
  const link = (event.target as Element).closest?.('a[href^="/explore?"]')
  if (!link) return
  event.preventDefault()
  event.stopPropagation()
  location.hash = '#' + link.getAttribute('href')
}, true)

// An application leads to lists the demo does not have: those links stay where they are (demo.css draws them as text).
document.addEventListener('click', (event) => {
  const link = (event.target as Element).closest?.('[data-testid^="applications-none-link-"]:not([data-testid$="-Pod"])')
  if (!link) return
  event.preventDefault()
  event.stopPropagation()
}, true)

// A panel's style or the panel itself is copied to be pasted while editing another dashboard, which the demo does not
// offer: demo.css hides the two items, and here the menu's arrow keys pass over them.
document.addEventListener('keydown', () => {
  for (const item of document.querySelectorAll('[data-testid="panel-menu-copy-style"], [data-testid="panel-menu-copy-panel"]')) item.removeAttribute('role')
}, true)

const client = new QueryClient({ defaultOptions: { queries: queryDefaults } })
const samplePod = '/workloads/pods?cluster=default&detail=Pod/commerce/checkout-api-7b9bc96fc8-8vn4z'

// The resource drawer's tabs, as the console's module registry gives them to it (LazyResourceDetailDrawer in the console's
// Layout passes drawerTabs(), the console module's Info and YAML in frontend/src/modules/console/contract.ts). The demo
// does not import the registry: its contract names every page of the console, which the demo's build would then carry.
const drawerTabs: DrawerTab[] = [
  { id: 'info', label: 'common.info', defaultLabel: 'Info', icon: Info, order: 10 },
  { id: 'yaml', defaultLabel: 'YAML', icon: FileCode, order: 20 },
]
// As LazyResourceDetailDrawer does, the drawer is there only while an object is open, so each object opens on Info.
function Drawer() {
  const { target } = useResourceDetail()
  return target ? <Suspense fallback={null}><ResourceDetailDrawer tabs={drawerTabs} /></Suspense> : null
}

// A screen or the drawer that throws while drawing shows this line and a way back instead of an empty frame. Another
// address (a screen of the site's bar, the line's link, or the drawer's object) draws again.
class ScreenBoundary extends React.Component<{ at: string; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  componentDidUpdate(before: { at: string }) {
    if (this.state.error && before.at !== this.props.at) this.setState({ error: null })
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="tour-error" role="alert">
        <p>This screen stopped on an error and is not shown.</p>
        <p className="tour-error-reason">{this.state.error.message || String(this.state.error)}</p>
        <Link to="/overview?cluster=default">Back to Overview</Link>
      </div>
    )
  }
}

// Live logs in the Pod window. The released Pod window reads a Pod's logs once per Load or Refresh (the console's followed
// log is Cluster View's, which streams them); in the demo the lines written since are put into that read every 0.5–2 s
// while the window shows them, and nothing is read once it closes. false keeps the console's own behaviour.
const LIVE_DRAWER_LOGS = false
function followDrawerLogs(queries: QueryClient) {
  const cache = queries.getQueryCache()
  let timer = 0
  const shown = () => cache.findAll({ queryKey: ['pod-logs'] }).filter((q) => q.getObserversCount() > 0 && typeof q.state.data === 'string')
  const tick = () => {
    const open = shown()
    if (!open.length) { timer = 0; return }
    timer = window.setTimeout(tick, 500 + Math.random() * 1500)
    advance()
    for (const q of open) {
      const [, namespace, name, container, lines] = q.queryKey as [string, string, string, string | undefined, number]
      const text = podLogText(namespace, name, container || undefined, Number(lines) || 100)
      if (text !== null && text !== q.state.data) queries.setQueryData(q.queryKey, text)
    }
  }
  cache.subscribe((event) => {
    if (timer || event.query.queryKey[0] !== 'pod-logs' || (event.type !== 'observerAdded' && event.type !== 'updated')) return
    if (shown().length) timer = window.setTimeout(tick, 1000)
  })
}
if (LIVE_DRAWER_LOGS) followDrawerLogs(client)

// What the sample layer writes in the screen's language: its notices, and the badge where the model's name would be.
i18n.on('languageChanged', (lang) => {
  setLang(lang)
  void client.invalidateQueries({ queryKey: ['ai-config'] })
})
// The site sends ?phone=1 for its narrow layout: the AI Chat screen there leaves out its conversation list.
document.documentElement.classList.toggle('tour-phone', new URLSearchParams(location.search).get('phone') === '1')

// The site's frame shows a picture of the first screen until the demo has drawn it with its data (site/index.html,
// KubeastDemo). Inside the Suspense around the routes this mounts with the first page, not with its fallback, and it
// tells the site once no query has been fetching for 100 ms.
function Drawn() {
  useEffect(() => {
    if (window.parent === window) return
    let timer = 0
    const check = () => {
      window.clearTimeout(timer)
      if (client.isFetching()) return
      timer = window.setTimeout(() => {
        if (client.isFetching()) return
        stop()
        window.parent.postMessage('kubeast-demo:drawn', location.origin)
      }, 100)
    }
    const stop = client.getQueryCache().subscribe(check)
    check()
    return () => {
      stop()
      window.clearTimeout(timer)
    }
  }, [])
  return null
}

function Tour() {
  const location = useLocation()
  const ko = useTranslation().i18n.language.startsWith('ko')
  // The line naming what a page made or deleted goes when another opens: the console tells pages apart by the address's
  // path, which is the same for every page here.
  useEffect(() => clearCreated, [location.pathname])
  useEffect(() => {
    const lang = new URLSearchParams(location.search).get('lang')
    if (lang === 'ko' || lang === 'en') {
      setLang(lang)
      void i18n.changeLanguage(lang)
    }
  }, [location.search])
  return (
    <ResourceDetailProvider>
      <Drawer />
      {window.parent === window && (
        <nav className="tour-nav" aria-label="Demo features">
          <Link to="/overview?cluster=default">Overview</Link>
          <Link to="/cluster-view?cluster=default">Cluster View</Link>
          <Link to="/infra-map?cluster=default">Infra Map</Link>
          <Link to="/workloads/pods?cluster=default">Pods</Link>
          <Link to="/applications?cluster=default">Applications</Link>
          <Link to={samplePod}>{ko ? '상세·로그' : 'Details & logs'}</Link>
          <Link to="/ai-chat?cluster=default">AI Chat</Link>
          <Link to="/dashboards?cluster=default">Dashboards</Link>
        </nav>
      )}
      <main className={location.pathname === '/ai-chat' ? 'tour-chat' : 'tour-resources'}>
        <Suspense fallback={<div className="tour-loading">{ko ? '화면을 불러옵니다.' : 'Loading…'}</div>}>
          <Routes>
            <Route path="/overview" element={<Dashboard />} />
            <Route path="/cluster-view" element={<ClusterView />} />
            <Route path="/infra-map" element={<InfraMap />} />
            <Route path="/monitoring" element={<Monitoring />} />
            <Route path="/cost" element={<Cost />} />
            <Route path="/helm/releases" element={<Releases />} />
            <Route path="/helm/releases/:namespace/:name" element={<ReleaseDetail />} />
            <Route path="/workloads/pods" element={<Pods />} />
            <Route path="/applications" element={<Applications />} />
            <Route path="/applications/view" element={<ApplicationView />} />
            <Route path="/cluster/resource-graph" element={<ResourceGraph />} />
            <Route path="/admin/audit" element={<AdminAudit />} />
            <Route path="/ai-chat" element={<AIChat />} />
            <Route path="/dashboards" element={<Dashboards />} />
            <Route path="/dashboards/:id" element={<DashboardView />} />
            <Route path="/dashboards/:id/history" element={<DashboardHistory />} />
            <Route path="/explore" element={<Explore />} />
            <Route path="*" element={<Navigate to="/overview?cluster=default" replace />} />
          </Routes>
          <Drawn />
        </Suspense>
        {/* a panel's "Ask the AI" opens it; the other screens of the demo have the AI Chat screen */}
        {location.pathname.startsWith('/dashboards/') && <Suspense fallback={null}><FloatingAIChat /></Suspense>}
      </main>
    </ResourceDetailProvider>
  )
}

function GuardedTour() {
  const { pathname, search } = useLocation()
  return (
    <ScreenBoundary at={pathname + search}>
      <Tour />
    </ScreenBoundary>
  )
}

const root = createRoot(document.getElementById('root')!)
const draw = () => root.render(
  <React.StrictMode>
    <QueryClientProvider client={client}>
      <HashRouter>
        <PageContextProvider>
        <SnackbarProvider>
          <ConfirmProvider>
            <ClusterProvider>
              <RequireAuth>
                <ClusterGate fallback={<div className="tour-loading">Loading…</div>}>
                  <GuardedTour />
                </ClusterGate>
              </RequireAuth>
            </ClusterProvider>
          </ConfirmProvider>
        </SnackbarProvider>
        </PageContextProvider>
      </HashRouter>
      <TitleTooltip />
    </QueryClientProvider>
  </React.StrictMode>,
)
// The site opens the demo on AI Chat, and its file comes with the entry (build.mjs firstScreen). It is drawn once that file
// is in: a loading line shown first would stay at least 300 ms, as React spaces out what follows a Suspense fallback.
if (location.hash.startsWith('#/ai-chat')) loadAIChat().then((page) => { AIChat = page.default }).catch(() => {}).finally(draw)
else draw()
