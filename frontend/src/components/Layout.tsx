import { Outlet, Link, useLocation, useNavigate } from 'react-router-dom'
import { useCallback, useContext, useMemo, useState, useEffect, lazy, Suspense, type ComponentType } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Activity, LogOut, Search } from 'lucide-react'
import { api } from '@/services/api'
import { askBeforeSignOut, logoutSession } from '@/services/auth'
import { ConfirmContext } from '@/services/confirm'
import { useSignInOnSessionEnd } from '@/hooks/useSignInOnSessionEnd'
import ForbiddenBanner from './ForbiddenBanner'
import WatchProblemNotice from './WatchProblemNotice'
import { CreatedNotice } from './CreatedNotice'
import AccessHelp from './AccessHelp'
import { ResourceDetailProvider } from './ResourceDetailProvider'
import ResourceDetailDrawer from './LazyResourceDetailDrawer'
import PendingApproval from './PendingApproval'
import FloatingAIChat from './FloatingAIChat'
import { BetaTag } from './BetaTag'
import ClusterPicker from './ClusterPicker'
import { ClusterBand } from './ClusterMark'
import { markOf, markSummary } from './clusterMarkStyle'
import { goToShortcutNames, useGoToShortcut } from './goto/useGoToShortcut'
import { clearRecent, rememberRecent } from './goto/recent'
import { fromParam } from './detailParam'
import { useAIContext } from '@/hooks/useAIContext'
import { isMacPlatform } from '@/hooks/useChatShortcut'
import ClusterSwitchProgress from './ClusterSwitchProgress'
import SidebarShell from './SidebarShell'
import { useMenuWindowOpen } from '@/utils/narrowSidebar'
import RouteFallback from './RouteFallback'
import ScreenBoundary from './ScreenBoundary'
import { useCluster } from '../contexts/ClusterContext'
import { usePermission } from '@/hooks/usePermission'
import { usePendingAccessRequestCount } from '@/hooks/usePendingAccessRequestCount'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { useAskRefusedOnAccessChange } from '@/services/queryDefaults'
import { useClusterList, useClusterSettled } from '@/hooks/useAccessibleClusterSelection'
import ClusterGate from './ClusterGate'
import { aiEnabled, alertInvestigationEnabled, alertStoreEnabledFor, costEnabled, policyReportsEnabled } from '@/utils/features'
import { resolveRouteMeta } from '@/utils/aiContext/routeMatcher'
import { ADMIN_PAGE_PERMISSIONS, isGlobalAdmin, readsHygiene } from '@/utils/adminAccess'
import { MODULES, alertTabs, chatChartActions, enabledModules, goToSources, menuGroups, moduleOverlays, moduleRoutes } from '@/modules/registry'
import { ModuleSlotsContext } from '@/modules/ModuleSlotsContext'
import { useModulesOn } from '@/modules/useModulesOn'
import type { MenuBelowProps } from '@/modules/contract'
import { kioskActive } from '@/utils/kiosk'
import { useObsSources } from '@/hooks/useObsSources'
import { obsLineSwitches, obsMenuSwitches } from '@/utils/obsMenu'
import { ChatChartActionsContext } from '@/contexts/ChatChartActionsContext'

// the Go to window's code is fetched the first time it is opened
const GoToWindow = lazy(() => import('./goto/GoToWindow'))

type NavItem = {
  name: string
  href: string
  icon?: ComponentType<{ className?: string }>
  exact?: boolean
  match?: (pathname: string, search: string) => boolean
  // A count shown after the name (pending access requests).
  badge?: number
  // A small label after the name (Beta).
  tag?: string
  testId?: string
  // Shown when the user holds any of these (the admin pages: utils/adminAccess).
  permissions?: string[]
  // Shown without the group's menu key: the user holds a key of this entry's own (an all-cluster one).
  ownKey?: boolean
  // Lines drawn under this entry while its group is open (a module's starred dashboards).
  below?: ComponentType<MenuBelowProps>
}

type NavGroup = {
  id: string
  label: string
  // A small label after the name (Beta), as on items.
  tag?: string
  items: NavItem[]
  adminOnly?: boolean
  // requiredPermission hides the entire group when the user lacks the
  // menu.* permission it names (docs/features.md "Roles and permissions"); the built-in roles
  // hold menu.*, so only a custom role ever hides a group. Admin is
  // adminOnly instead: shown with the items the user may open.
  requiredPermission?: string
}

// A line may break where the words of a kind name meet (MutatingWebhook|Configurations), so a long name wraps in the bar
const breakableName = (name: string) =>
  name.split(/(?<=\p{Ll})(?=\p{Lu})/u).flatMap((part, i) => (i === 0 ? [part] : [<wbr key={i} />, part]))

export default function Layout() {
  const location = useLocation()
  const navigate = useNavigate()
  const { currentCluster } = useCluster()
  const queryClient = useQueryClient()
  const menuOpen = useMenuWindowOpen()
  const [clusterStatus, setClusterStatus] = useState<'connected' | 'disconnected' | 'checking'>('checking')

  const {
    data: me,
    isLoading: isMeLoading,
    isError: isMeError,
    error: meError,
  } = useQuery({
    queryKey: ['me'],
    queryFn: api.me,
    retry: 1,
    staleTime: 30000,
  })
  // another answer of the person's access asks once more each read on screen that was refused
  useAskRefusedOnAccessChange(me)

  // The clusters this user can actually reach. A non-admin with no grants has
  // none — we then show a "no accessible cluster" placeholder instead of the
  // resource pages, so the pages never mount and never fire cluster requests
  // that would all 403 (deny-by-default).
  const { data: accessibleClusters } = useClusterList()

  // The nav scrolls on short viewports: keep the current page's entry in view
  // (deep links into the ADMIN section land below the fold otherwise). The
  // entry's group opens with a 200 ms transition and the account box under the
  // nav renders once `me` resolves, both after this runs — so it scrolls again
  // whenever the nav changes size during the first second after a page change
  // (later on, the user's own scrolling wins).
  useEffect(() => {
    const nav = document.querySelector<HTMLElement>('[data-testid="sidebar-nav"]')
    const scroll = () =>
      nav?.querySelector<HTMLElement>(`a[href="${CSS.escape(location.pathname)}"]`)?.scrollIntoView({ block: 'nearest' })
    scroll()
    if (!nav || typeof ResizeObserver === 'undefined') return
    const until = Date.now() + 1000
    const observer = new ResizeObserver(() => {
      if (Date.now() < until) scroll()
    })
    observer.observe(nav)
    for (const child of Array.from(nav.children)) observer.observe(child)
    const timer = window.setTimeout(scroll, 300)
    return () => {
      observer.disconnect()
      window.clearTimeout(timer)
    }
  }, [location.pathname, isMeLoading])

  // only the server's 401 ends the sign-in; a read it could not answer keeps the page
  useSignInOnSessionEnd(isMeError, meError)

  useEffect(() => {
    const checkClusterStatus = async () => {
      try {
        const health = await api.getHealth()
        setClusterStatus(health.kubernetes === 'connected' ? 'connected' : 'disconnected')
      } catch {
        setClusterStatus('disconnected')
      }
    }

    checkClusterStatus()
    const interval = setInterval(checkClusterStatus, 5000)
    return () => clearInterval(interval)
  }, [])

  const confirm = useContext(ConfirmContext)
  const handleLogout = async () => {
    if (confirm && !(await askBeforeSignOut(me?.id, () => confirm({ title: t('layout.signOutDraftsTitle'), message: t('layout.signOutDraftsMessage'), confirmLabel: t('layout.logout'), danger: true })))) return
    // The session is the HttpOnly cookie; the logout response clears it.
    void logoutSession({ asked: true })
    queryClient.clear()
    clearRecent()
    navigate('/login')
  }

  const { t } = useTranslation()
  // Menu/permission gating uses the JWT per-cluster matrix (what the backend
  // actually enforces) scoped to the SELECTED cluster — not the global role's
  // flat list, which would show menus/actions the backend then 403s for a user
  // whose access is granted per-cluster. has(perm) defaults to the current
  // cluster, so the menus reflect what you can actually do on the cluster you're
  // viewing.
  const { has: hasPermission, permissions: matrix, clusterNamespaces } = usePermission()
  // Chart ai.enabled (from /cluster/features): off hides the AI chat, the AI admin pages and the floating assistant.
  const clusterFeatures = useClusterFeatures().data
  const aiOn = aiEnabled(clusterFeatures)
  const costOn = costEnabled(clusterFeatures)
  const policyReportsOn = policyReportsEnabled(clusterFeatures)
  // Chart features.networkPath.enabled: named in /cluster/features only while on; off hides the Network Path entry.
  const networkPathOn = clusterFeatures?.networkPath?.enabled === true
  const investigationsOn = aiOn && alertInvestigationEnabled(clusterFeatures)
  // Alerts cover the whole cluster: the inbox, and the alert store's silences without it, are for whoever reads the selected cluster without a namespace limit.
  const alertsOn = (investigationsOn || alertStoreEnabledFor(clusterFeatures, currentCluster)) && hasPermission('resource.pod.read') && !(clusterNamespaces?.length)
  // Admin pages each need their own permission (utils/adminAccess), held in the matrix "*" entry; only "*" itself
  // reaches every cluster.
  const globalAdmin = isGlobalAdmin(matrix)
  const canOpen = useCallback((item: NavItem) => !item.permissions || item.permissions.some((p) => hasPermission(p)), [hasPermission])
  // Someone who reaches no cluster can't view any resource page;
  // the account page (profile, language, sign-out) needs no cluster.
  // (an answer of none: a list that could not be read says nothing of it)
  const hasNoCluster = !globalAdmin && accessibleClusters?.length === 0
  // the drawer and the cluster's reads here wait for the selection, as the screens do (ClusterGate)
  const clusterSettled = useClusterSettled()
  const noAccessibleCluster = hasNoCluster && location.pathname !== '/account'
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({ core: true })

  // Access requests (temporary role grants): the admin menu item appears only
  // when the installation has them on, with the number waiting for a decision.
  const { data: accessRequestsConfig } = useQuery({
    queryKey: ['access-requests', 'config'],
    queryFn: api.getAccessRequestsConfig,
    staleTime: 60_000,
    retry: false,
  })
  const accessRequestsOn = !!accessRequestsConfig?.enabled
  const { data: pendingAccessCount = 0 } = usePendingAccessRequestCount({
    enabled: hasPermission('admin.users.update') && accessRequestsOn,
    refetchInterval: 60_000,
  })
  // Access review: the admin menu item appears only when the installation has it on.
  const { data: accessReviewConfig } = useQuery({
    queryKey: ['access-review', 'config'],
    queryFn: api.getAccessReviewConfig,
    staleTime: 60_000,
    retry: false,
    enabled: hasPermission('admin.review.read'),
  })
  const accessReviewOn = !!accessReviewConfig?.enabled
  // Cluster hygiene: shown to whoever reads the selected cluster's report, when the installation has it on.
  const canReadHygiene = readsHygiene(hasPermission, clusterNamespaces)
  const { data: hygieneConfig } = useQuery({
    queryKey: ['hygiene', 'config'],
    queryFn: api.getHygieneConfig,
    staleTime: 60_000,
    retry: false,
    enabled: canReadHygiene && clusterSettled,
  })
  const hygieneOn = canReadHygiene && !!hygieneConfig?.enabled

  // The sidebar: the menus of the modules on (modules/registry), each entry whose switch is on.
  const modulesOn = useModulesOn().names
  const moduleSlots = useMemo(() => {
    const on = enabledModules(MODULES, modulesOn)
    return { routes: moduleRoutes(on).map((r) => r.path), alertTabs: alertTabs(on) }
  }, [modulesOn])
  // a dashboard's view with ?kiosk=1 draws without the sidebar: only with the module on and the read key held
  const kiosk = kioskActive({ pathname: location.pathname, search: location.search, moduleOn: modulesOn.includes('dashboards'), mayRead: hasPermission('resource.dashboard.read') })
  // The data sources of the selected cluster: a menu line of one signal shows only on `on`, never on a guess (unknown).
  const obs = useObsSources(undefined, { enabled: modulesOn.includes('dashboards') })
  const { obsAny, obsMetrics, obsLogs, obsTraces, obsProfiles } = obsMenuSwitches(obs)
  const { obsCalls, obsCoverage, obsStores } = obsLineSwitches(obs, { namespaceLimited: !!clusterNamespaces?.length, canListClusters: hasPermission('admin.clusters.list') })
  const navGroups: NavGroup[] = useMemo(() => menuGroups({
    obsAny,
    obsMetrics,
    obsLogs,
    obsTraces,
    obsProfiles,
    obsCalls,
    obsCoverage,
    obsStores,
    ai: aiOn,
    alerts: alertsOn,
    cost: costOn,
    policyReports: policyReportsOn,
    investigations: investigationsOn,
    hygiene: hygieneOn,
    accessRequests: accessRequestsOn,
    accessReview: accessReviewOn,
    networkPath: networkPathOn,
  }, enabledModules(MODULES, modulesOn)).map((group) => ({
    id: group.id,
    label: t(group.label),
    tag: group.beta ? t('common.beta') : undefined,
    adminOnly: group.adminOnly,
    requiredPermission: group.requiredPermission,
    items: group.items.map((item): NavItem => ({
      name: item.defaultLabel ? t(item.label, { defaultValue: item.defaultLabel }) : t(item.label),
      href: item.href,
      icon: item.icon,
      exact: item.exact,
      match: item.match,
      badge: item.badge === 'pendingAccessRequests' ? pendingAccessCount : undefined,
      tag: item.beta ? t('common.beta') : undefined,
      testId: item.testId,
      ownKey: item.ownKey,
      below: item.below,
      permissions: group.adminOnly ? ADMIN_PAGE_PERMISSIONS[item.href] : undefined,
    })),
  })), [t, accessRequestsOn, pendingAccessCount, accessReviewOn, hygieneOn, networkPathOn, aiOn, costOn, policyReportsOn, investigationsOn, alertsOn, modulesOn, obsAny, obsMetrics, obsLogs, obsTraces, obsProfiles, obsCalls, obsCoverage, obsStores])
  // The actions under a chat answer's graph: those of the modules on, for the floating chat and AI Chat alike.
  const chartActions = useMemo(() => chatChartActions(enabledModules(MODULES, modulesOn)), [modulesOn])
  // The windows over every screen: those of the modules on.
  const overlays = useMemo(() => moduleOverlays(enabledModules(MODULES, modulesOn)), [modulesOn])

  // What a group lists for this user: its menu key opens it, an entry with a key of its own shows without that.
  const groupItems = useCallback((group: NavGroup) => {
    const groupOpen = !group.requiredPermission || hasPermission(group.requiredPermission)
    return group.items.filter((item) => canOpen(item) && (groupOpen || item.ownKey))
  }, [canOpen, hasPermission])

  const active = useMemo(() => {
    for (const group of navGroups) {
      for (const item of groupItems(group)) {
        const isActive = item.match
          ? item.match(location.pathname, location.search)
          : item.exact
            ? location.pathname === item.href
            : location.pathname === item.href || location.pathname.startsWith(`${item.href}/`)
        if (isActive) return { group: group.id, name: item.name }
      }
    }
    return null
  }, [groupItems, location.pathname, location.search, navGroups])
  const activeGroup = active?.group ?? null

  // The Go to window (Ctrl+K / ⌘K): its screens are the menu as drawn for this person, its groups those of the modules on.
  const [goToOpen, setGoToOpen] = useState(false)
  const goToScreens = useMemo(() => navGroups.flatMap((g) => groupItems(g).map((item) => ({ name: item.name, href: item.href, group: g.label }))), [navGroups, groupItems])
  const goToModules = useMemo(() => goToSources(enabledModules(MODULES, modulesOn)), [modulesOn])
  useGoToShortcut(!kiosk && !menuOpen && !noAccessibleCluster && !!me, goToOpen, () => setGoToOpen(true))
  const goToKeys = goToShortcutNames(isMacPlatform())

  // What the person has opened lately stays in this tab, for the Go to window's Recent group.
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const api = params.get('detailApi')
    const target = fromParam(params.get('detail'), api)
    // a custom resource instance is kept with the resource that serves it: its Kind alone may be served by two groups
    if (target && currentCluster) rememberRecent({ cluster: currentCluster, kind: target.kind === 'CustomResourceInstance' ? String((target.rawJson as { kind?: unknown } | undefined)?.kind ?? target.kind) : target.kind, namespace: target.namespace, name: target.name, ...(api && target.kind === 'CustomResourceInstance' ? { api } : {}) })
  }, [location.search, currentCluster])

  // The selected cluster's label: a band along the top and a line the chat reads (told only for a cluster that has one).
  const clusterMark = markOf(accessibleClusters?.find((c) => c.id === currentCluster)?.display_mark)
  const markText = markSummary(clusterMark)
  useAIContext(markText && clusterMark ? { source: 'ClusterMark', part: true, summary: markText, data: { cluster_label: clusterMark.label } } : null, [markText])

  // Browser tab: "<screen> · Kubeast" (WCAG 2.4.2 Page Titled) — the sidebar's name for the page, or the route's
  // screen name for pages the sidebar does not list (Settings, a Helm release).
  useEffect(() => {
    const meta = resolveRouteMeta(location.pathname)
    const name = active?.name ?? (meta.titleKey ? t(meta.titleKey) : '')
    document.title = name ? `${name} · Kubeast` : 'Kubeast'
  }, [active, location.pathname, t])

  useEffect(() => {
    if (!activeGroup) return
    setOpenGroups({ [activeGroup]: true })
  }, [activeGroup])

  const toggleGroup = (groupId: string) => {
    setOpenGroups((prev) => {
      const next: Record<string, boolean> = {}
      const willOpen = !prev[groupId]
      for (const key of Object.keys(prev)) {
        next[key] = false
      }
      next[groupId] = willOpen
      return next
    })
  }

  if (isMeLoading || !me) {
    return <div className="min-h-screen bg-slate-900" />
  }

  // Approved = a non-Pending global role. A Member with no per-cluster grants is
  // still approved (they just see "no accessible cluster" until granted), so the
  // gate is the account state, not menu visibility (which is now per-cluster).
  if (!me.role || me.role.name === 'Pending') {
    return <PendingApproval />
  }

  return (
    <ResourceDetailProvider>
    <ModuleSlotsContext.Provider value={moduleSlots}>
    <ChatChartActionsContext.Provider value={chartActions}>
    <div className="min-h-screen bg-slate-900">
      {!kiosk && <ClusterBand mark={clusterMark} />}
      {goToOpen && (
        <Suspense fallback={null}>
          <GoToWindow screens={goToScreens} moduleSources={goToModules} onClose={() => setGoToOpen(false)} />
        </Suspense>
      )}
      {/* the layers beside the page take no focus or press while the narrow window's menu is open over them (SidebarShell) */}
      <div className="contents" inert={menuOpen ? true : undefined}>
      {/* a drawer, the floating chat or a screen that throws while drawing shows the error in its own place (ScreenBoundary) */}
      {clusterSettled && (
        <ScreenBoundary place="drawer" at={location.pathname + location.search}>
          <ResourceDetailDrawer />
        </ScreenBoundary>
      )}
      {/* the windows of the modules on that the address asks for (a module's trace view for ?trace=), each fetched then */}
      {clusterSettled && overlays.filter((o) => o.when(location.search)).map((o) => (
        <ScreenBoundary key={o.id} place="drawer" at={location.pathname + location.search}>
          <Suspense fallback={null}><o.overlay /></Suspense>
        </ScreenBoundary>
      ))}
      {aiOn && (
        <ScreenBoundary place="chat" at={location.pathname + location.search}>
          <FloatingAIChat />
        </ScreenBoundary>
      )}
      </div>
      <SidebarShell
        kiosk={kiosk}
        place={location.pathname + location.search}
        sidebar={
        <div className="flex flex-col h-full">
          <div className="flex items-center gap-3 px-6 border-b border-hairline h-[100px]">
            <img src="/icon.svg" alt="" className="w-8 h-8" data-testid="brand-logo" />
            <div>
              {/* not an <h1>: the page title is the one heading of each screen */}
              <p className="text-xl font-bold text-ink">Kubeast</p>
              <p className="text-xs text-slate-400">{t('nav.tagline', 'K8s DevOps platform')}</p>
            </div>
          </div>

          <ClusterPicker />

          <div className="px-4 pt-3">
            <button
              type="button"
              data-testid="goto-open"
              onClick={() => setGoToOpen(true)}
              aria-keyshortcuts={goToKeys.aria}
              className="flex w-full items-center gap-2 rounded-lg border border-control px-3 py-1.5 text-left text-sm text-slate-300 hover:bg-slate-700/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400"
            >
              <Search aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-400" />
              <span className="flex-1">Go to</span>
              <kbd className="rounded-sm border border-control px-1.5 py-0.5 font-mono text-[11px] text-slate-300">{goToKeys.label}</kbd>
            </button>
          </div>

          {/* min-h-0: a flex child defaults to min-height:auto, so without it the nav grows
              past the sidebar and the ADMIN items end up under the account box */}
          <nav data-testid="sidebar-nav" className="sidebar-nav flex-1 min-h-0 px-4 py-4 space-y-2 overflow-y-auto">
            {navGroups
              .filter((group) => groupItems(group).length > 0)
              .map((group) => (
                <div key={group.label} className="space-y-0.5 border-t border-hairline pt-2 first:border-t-0 first:pt-0">
                  {/* a group's name: smaller, spaced and dimmer than its entries, which sit indented under it */}
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.id)}
                    className={`w-full flex items-center rounded-lg px-4 py-1.5 text-[11px] font-semibold tracking-wider transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary-400 ${
                      openGroups[group.id] ? 'text-slate-400' : 'text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    <span>{group.label}</span>
                    {group.tag && <span className="ml-2"><BetaTag label={group.tag} /></span>}
                  </button>
                  <div
                    className={`grid transition-[grid-template-rows,opacity] motion-reduce:transition-none duration-200 ease-out ${
                      openGroups[group.id] ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
                    }`}
                  >
                    <div className="overflow-hidden">
                      <div className="space-y-1">
                      {groupItems(group).map((item) => {
                        const isActive = item.match
                          ? item.match(location.pathname, location.search)
                          : item.exact
                            ? location.pathname === item.href
                            : location.pathname === item.href || location.pathname.startsWith(`${item.href}/`)
                        const Icon = item.icon
                        const Below = item.below
                        return (
                          <div key={item.href} className="space-y-0.5">
                          <Link
                            to={item.href}
                            data-testid={item.testId}
                            title={item.name}
                            aria-current={isActive ? 'page' : undefined}
                            className={`
                              relative flex items-center gap-3 pl-6 pr-4 py-2.5 rounded-lg text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary-400
                              ${isActive ? 'bg-slate-700 text-ink sidebar-selected' : 'text-slate-300 hover:bg-slate-700/50 hover:text-ink'}
                            `}
                          >
                            {/* shrink-0: a long name squeezed the icon; a long kind name wraps at its word joins instead of running out of the bar */}
                            {Icon && <Icon className="w-4 h-4 shrink-0" />}
                            <span className="min-w-0 break-words font-medium">{breakableName(item.name)}</span>
                            {item.tag && <BetaTag label={item.tag} />}
                            {item.badge ? (
                              <span
                                className="ml-auto rounded-full bg-badge-surface-pending px-1.5 text-[10px] font-semibold text-badge-text-pending"
                                data-testid={item.testId ? `${item.testId}-badge` : undefined}
                              >
                                {item.badge}
                              </span>
                            ) : null}
                          </Link>
                          {Below && <Suspense fallback={null}><Below open={!!openGroups[group.id]} /></Suspense>}
                          </div>
                        )
                      })}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
          </nav>

          <div className="px-6 py-4">
            <Link
              to="/account"
              className="block rounded-lg border border-hairline px-3 py-2 hover:bg-slate-700/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-400"
              title={t('layout.accountTitle')}
            >
              <div className="text-[11px] text-slate-400">{t('layout.account')}</div>
              <div className="mt-0.5 truncate text-sm text-ink">{me?.name ?? '...'}</div>
              {me?.email && me.email !== me.name && <div className="truncate text-xs text-slate-400">{me.email}</div>}
            </Link>

            <button
              type="button"
              onClick={handleLogout}
              className="mt-3 w-full flex items-center justify-center gap-2 rounded-lg border border-control px-3 py-2 text-sm text-slate-200 hover:bg-slate-700/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400"
            >
              <LogOut className="w-4 h-4" />
              {t('layout.logout')}
            </button>

            <div className="-mx-6 mt-4 border-t border-hairline" />
            <div className="mt-3 flex items-center gap-2 text-sm text-slate-400" data-testid="cluster-status">
              {hasNoCluster ? (
                <>
                  <div className="w-2 h-2 bg-slate-500 rounded-full"></div>
                  <span>{t('layout.noAccessibleCluster', { defaultValue: 'No accessible cluster' })}</span>
                </>
              ) : clusterStatus === 'checking' ? (
                <>
                  <div className="w-2 h-2 bg-mark-warning rounded-full animate-pulse motion-reduce:animate-none"></div>
                  <span>{t('layout.clusterChecking')}</span>
                </>
              ) : clusterStatus === 'connected' ? (
                <>
                  <div className="w-2 h-2 bg-mark-healthy rounded-full animate-pulse motion-reduce:animate-none"></div>
                  <span>{t('layout.clusterConnected')}</span>
                </>
              ) : (
                <>
                  <div className="w-2 h-2 bg-red-500 rounded-full animate-pulse motion-reduce:animate-none"></div>
                  <span>{t('layout.clusterDisconnected')}</span>
                </>
              )}
            </div>
          </div>
        </div>
        }
      >
        <ClusterSwitchProgress />
        {/* floating-chat-room: the list footers on a page keep their page buttons clear of the floating chat button (index.css) */}
        <main className={`min-h-[calc(100vh_-_var(--app-bar-h,0px))] ${location.pathname === '/ai-chat' || kiosk ? '' : 'p-8'}${aiOn ? ' floating-chat-room' : ''}`}>
          {/* Remount page content on cluster switch so cluster-specific local UI
              state (selected namespace, filters, open modals) never carries over
              to a different cluster — its namespaces/resources differ. */}
          <div key={currentCluster || 'default'} className="contents">
            {/* with no cluster to reach, the page below says so: no "in this cluster" notice above it */}
            {!noAccessibleCluster && <ForbiddenBanner clusterKey={currentCluster || 'default'} />}
            {!noAccessibleCluster && <WatchProblemNotice />}
            <CreatedNotice fallback pathname={location.pathname} />
            {/* the selection is made here, and no page reads until it is settled: without a cluster chosen a read
                goes without ?cluster= to the server's default cluster */}
            <ClusterGate fallback={<RouteFallback />}>
              {noAccessibleCluster ? (
                <div
                  data-testid="no-accessible-cluster"
                  className="flex min-h-[60vh] flex-col items-center justify-center text-center px-6"
                >
                  <div className="rounded-xl bg-slate-800 border border-hairline p-4 mb-4">
                    <Activity className="w-8 h-8 text-slate-500" />
                  </div>
                  <h2 className="text-lg font-semibold text-ink">
                    {t('cluster.noAccess.title', { defaultValue: 'No accessible cluster' })}
                  </h2>
                  <p className="mt-1 max-w-md text-sm text-slate-400">
                    {t('cluster.noAccess.body', {
                      defaultValue:
                        'You have not been granted access to any cluster yet. Ask an administrator to grant you a role on a cluster.',
                    })}
                  </p>
                  <AccessHelp className="mt-3 max-w-md text-sm" />
                </div>
              ) : (
                <ScreenBoundary place="screen" at={location.pathname + location.search}>
                  <Suspense fallback={<RouteFallback />}>
                    <Outlet />
                  </Suspense>
                </ScreenBoundary>
              )}
            </ClusterGate>
          </div>
        </main>
      </SidebarShell>
    </div>
    </ChatChartActionsContext.Provider>
    </ModuleSlotsContext.Provider>
    </ResourceDetailProvider>
  )
}
