import { Outlet, Link, useLocation, useNavigate } from 'react-router-dom'
import { useCallback, useContext, useMemo, useState, useEffect, lazy, Suspense, type ComponentType } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Activity, LogOut, Search } from '@/components/ui/icons'
import SideNavigation from '@/components/ui/SideNavigation'
import { ActionButton } from '@/components/ui/ActionButton'
import { RailButton, RailLink } from '@/components/ui/SideNavigationRail'
import { PageBannerSlot } from '@/components/ui/pageBannerSlot'
import { useSideNavigation } from '@/components/ui/sideNavigationContext'
import { api } from '@/services/api'
import { askBeforeSignOut, logoutSession } from '@/services/auth'
import { ConfirmContext } from '@/services/confirm'
import { useSignInOnSessionEnd } from '@/hooks/useSignInOnSessionEnd'
import ForbiddenBanner from './ForbiddenBanner'
import WatchProblemNotice from './WatchProblemNotice'
import { CreatedNotice } from './CreatedNotice'
import { UnviewableClusterNotice } from './UnviewableClusterNotice'
import AccessHelp from './AccessHelp'
import { ResourceDetailProvider } from './ResourceDetailProvider'
import ResourceDetailDrawer, { DockDetail } from './LazyResourceDetailDrawer'
import PendingApproval from './PendingApproval'
import FloatingAIChat from './FloatingAIChat'
import ClusterPicker from './ClusterPicker'
import { ClusterBand } from './ClusterMark'
import { markOf, markSummary } from './clusterMarkStyle'
import { goToShortcutNames, useGoToShortcut } from './goto/useGoToShortcut'
import GoToPlace from './goto/GoToPlace'
import { quietImport } from '@/utils/quietImport'
import { clearRecent, rememberRecent } from './goto/recent'
import { fromParam } from './detailParam'
import { useAIContext } from '@/hooks/useAIContext'
import { isMacPlatform } from '@/hooks/useChatShortcut'
import ClusterSwitchProgress from './ClusterSwitchProgress'
import { DockHost } from './dock/DockHost'
import { DockProvider } from './dock/DockProvider'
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
import { connectionState } from '@/utils/clusterHealth'
import ClusterGate from './ClusterGate'
import { aiEnabled, alertInvestigationEnabled, alertStoreEnabledFor, costEnabled, policyReportsEnabled } from '@/utils/features'
import { resolveRouteMeta } from '@/utils/aiContext/routeMatcher'
import { ADMIN_PAGE_PERMISSIONS, isGlobalAdmin, readsHygiene } from '@/utils/adminAccess'
import { MODULES, alertTabs, chatChartActions, enabledModules, goToSources, menuGroups, moduleOverlays, moduleRoutes } from '@/modules/registry'
import { ModuleSlotsContext } from '@/modules/ModuleSlotsContext'
import { useModulesOn } from '@/modules/useModulesOn'
import { ModulesUnread } from '@/components/ModulesUnread'
import { isForbiddenError } from '@/services/api'
import type { MenuBelowProps } from '@/modules/contract'
import { kioskActive } from '@/utils/kiosk'
import { useObsSources } from '@/hooks/useObsSources'
import { obsLineSwitches, obsMenuSwitches } from '@/utils/obsMenu'
import { ChatChartActionsContext } from '@/contexts/ChatChartActionsContext'
import BrandIcon from '@/components/BrandIcon'
import { Avatar } from '@/components/ui/Avatar'
import { Divider } from '@/components/ui/Divider'

// the Go to window's code is fetched the first time it is opened
const GoToWindow = lazy(() => quietImport(() => import('./goto/GoToWindow')))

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

function GoToButton({ onClick, keys }: { onClick: () => void; keys: { aria: string; label: string } }) {
  const { collapsed } = useSideNavigation()
  if (collapsed) {
    return (
      <div className="px-1 pt-2">
        <RailButton data-testid="goto-open" onClick={onClick} aria-keyshortcuts={keys.aria} title={`Go to (${keys.label})`}>
          <Search aria-hidden="true" className="h-5 w-5 shrink-0" />
          <span className="sr-only">Go to</span>
        </RailButton>
      </div>
    )
  }
  return (
    <div className="px-4 pt-3">
      <ActionButton data-testid="goto-open" onClick={onClick} aria-keyshortcuts={keys.aria} className="w-full text-left">
        <Search aria-hidden="true" className="h-4 w-4 shrink-0 text-fg-neutral-muted" />
        <span className="flex-1">Go to</span>
        <kbd className="rounded-sm border border-stroke-neutral-weak px-1.5 py-0.5 font-mono text-[11px] text-fg-neutral-muted">{keys.label}</kbd>
      </ActionButton>
    </div>
  )
}

// Not said to a person with no cluster to reach, nor over a refusal: the page says those, and a retry would not help.
function UnreadModules({ error, retry, noCluster }: { error?: unknown; retry?: () => void; noCluster: boolean }) {
  const { collapsed } = useSideNavigation()
  if (noCluster || isForbiddenError(error)) return null
  return <ModulesUnread error={error} retry={retry} compact={collapsed} />
}

interface AccountBoxProps {
  name?: string
  email?: string
  onLogout: () => void
  status: { dot: string; text: string }
}

function AccountBox({ name, email, onLogout, status }: AccountBoxProps) {
  const { t } = useTranslation()
  const { collapsed } = useSideNavigation()
  const statusLine = (
    <div
      className={`flex items-center gap-2 text-sm text-fg-neutral-muted ${collapsed ? 'justify-center py-2' : 'mt-3'}`}
      data-testid="cluster-status"
      title={collapsed ? status.text : undefined}
    >
      <div className={`w-2 h-2 rounded-full ${status.dot}`}></div>
      <span className={collapsed ? 'sr-only' : undefined}>{status.text}</span>
    </div>
  )
  if (collapsed) {
    return (
      <div className="shrink-0 space-y-1 border-t border-stroke-neutral-muted px-1 py-2">
        <RailLink to="/account" title={`${t('layout.accountTitle')}: ${name ?? '...'}`}>
          <Avatar letter={name} size={24} />
          <span className="sr-only">{t('layout.account')} {name}</span>
        </RailLink>
        <RailButton onClick={onLogout} title={t('layout.logout')}>
          <LogOut aria-hidden="true" className="h-5 w-5" />
          <span className="sr-only">{t('layout.logout')}</span>
        </RailButton>
        {statusLine}
      </div>
    )
  }
  return (
    <div className="shrink-0 px-6 py-4">
      <Link
        to="/account"
        className="block rounded-lg border border-stroke-neutral-muted px-3 py-2 hover:bg-bg-neutral-weak/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-stroke-focus-ring"
        title={t('layout.accountTitle')}
      >
        <div className="text-[11px] text-fg-neutral-muted">{t('layout.account')}</div>
        <div className="mt-0.5 flex items-center gap-2">
          <Avatar letter={name} />
          <div className="min-w-0">
            <div className="truncate text-sm text-fg-neutral">{name ?? '...'}</div>
            {email && email !== name && <div className="truncate text-xs text-fg-neutral-muted">{email}</div>}
          </div>
        </div>
      </Link>

      <ActionButton onClick={onLogout} className="mt-3 w-full">
        <LogOut className="w-4 h-4" />
        {t('layout.logout')}
      </ActionButton>

      <Divider className="-mx-6 mt-4 w-auto" />
      {statusLine}
    </div>
  )
}

export default function Layout() {
  const location = useLocation()
  const navigate = useNavigate()
  const { currentCluster } = useCluster()
  const queryClient = useQueryClient()
  const menuOpen = useMenuWindowOpen()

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
  // the line under the menu is the selected cluster's last connection check, which the server makes every 60 s
  const [serverDown, setServerDown] = useState(false)
  const { data: accessibleClusters, isError: clusterListFailed } = useClusterList(60_000)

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

  // asks only whether the server answers: what it says is of the default cluster
  useEffect(() => {
    const ask = () => api.getHealth().then(() => setServerDown(false), () => setServerDown(true))
    void ask()
    const interval = setInterval(ask, 5000)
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
  const alertsOn = (investigationsOn || alertStoreEnabledFor(clusterFeatures, currentCluster) || clusterFeatures?.alerting?.mode === 'b' || clusterFeatures?.alerting?.mode === 'c') && hasPermission('resource.pod.read') && !(clusterNamespaces?.length)
  const fleetOn = (accessibleClusters?.length ?? 0) > 1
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
  const [bannerSlot, setBannerSlot] = useState<HTMLDivElement | null>(null)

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
  const modules = useModulesOn()
  const modulesOn = modules.names
  const moduleSlots = useMemo(() => {
    const on = enabledModules(MODULES, modulesOn)
    return { routes: moduleRoutes(on).map((r) => r.path), alertTabs: alertTabs(on) }
  }, [modulesOn])
  // a dashboard's view with ?kiosk=1 draws without the sidebar: only with the module on and the read key held
  const kiosk = kioskActive({ pathname: location.pathname, search: location.search, moduleOn: modulesOn.includes('dashboards'), mayRead: hasPermission('resource.dashboard.read') })
  // The data sources of the selected cluster: a menu line of one signal shows only on `on`, never on a guess (unknown).
  const obs = useObsSources(undefined, { enabled: modulesOn.includes('dashboards') })
  const { obsAny, obsMetrics, obsLogs, obsTraces, obsProfiles } = obsMenuSwitches(obs)
  // chart alerting.mode b: the Data sources line leads to its own screen, from the Admin group
  const alertingB = clusterFeatures?.alerting?.mode === 'b'
  const { obsCalls, obsCoverage, obsStores, alertTargets } = obsLineSwitches(obs, { namespaceLimited: !!clusterNamespaces?.length, canListClusters: hasPermission('admin.clusters.list'), alertingB })
  const navGroups: NavGroup[] = useMemo(() => menuGroups({
    obsAny,
    obsMetrics,
    obsLogs,
    obsTraces,
    obsProfiles,
    obsCalls,
    obsCoverage,
    obsStores,
    alertTargets,
    ai: aiOn,
    alerts: alertsOn,
    fleet: fleetOn,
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
  })), [t, accessRequestsOn, pendingAccessCount, accessReviewOn, hygieneOn, networkPathOn, aiOn, costOn, policyReportsOn, investigationsOn, alertsOn, fleetOn, modulesOn, obsAny, obsMetrics, obsLogs, obsTraces, obsProfiles, obsCalls, obsCoverage, obsStores, alertTargets])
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

  // Screens say "all namespaces" and count what they read. For a namespace-limited person that is their namespaces only: told once here, for every screen.
  const limitedTo = clusterNamespaces?.length ? clusterNamespaces.join(', ') : ''
  // The summary is cut at 300 letters: what it means goes first, the names go in the data only. It names the cluster, so it is not read onto another's numbers (Fleet).
  useAIContext(limitedTo ? { source: 'NamespaceScope', part: true, summary: `not the whole cluster: on cluster "${currentCluster}" this person sees visible_namespaces only, which "all namespaces", lists and counts cover; a namespace the cluster refuses may be left out without a word. This says nothing about other clusters.`, data: { cluster: currentCluster, visible_namespaces: clusterNamespaces } } : null, [currentCluster, limitedTo])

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
    return <div className="min-h-screen bg-bg-layer-basement" />
  }

  // Approved = a non-Pending global role. A Member with no per-cluster grants is
  // still approved (they just see "no accessible cluster" until granted), so the
  // gate is the account state, not menu visibility (which is now per-cluster).
  if (!me.role || me.role.name === 'Pending') {
    return <PendingApproval />
  }

  const pulse = ' animate-pulse motion-reduce:animate-none'
  const connection = connectionState({ serverDown, listed: !!accessibleClusters, listFailed: clusterListFailed, health: accessibleClusters?.find((c) => c.id === currentCluster)?.health_status })
  const status = hasNoCluster
    ? { dot: 'bg-bg-neutral-solid-muted', text: t('layout.noAccessibleCluster', { defaultValue: 'No accessible cluster' }) }
    : {
        checking: { dot: `bg-mark-warning${pulse}`, text: t('layout.clusterChecking') },
        connected: { dot: `bg-mark-healthy${pulse}`, text: t('layout.clusterConnected') },
        disconnected: { dot: `bg-bg-critical-solid${pulse}`, text: t('layout.clusterDisconnected') },
        unknown: { dot: 'bg-bg-neutral-solid-muted', text: t('layout.clusterNotChecked') },
      }[connection]

  const menu = navGroups
    .filter((group) => groupItems(group).length > 0)
    .map((group) => ({
      id: group.id,
      label: group.label,
      tag: group.tag,
      items: groupItems(group).map((item) => ({
        href: item.href,
        name: item.name,
        icon: item.icon,
        current: item.match
          ? item.match(location.pathname, location.search)
          : item.exact
            ? location.pathname === item.href
            : location.pathname === item.href || location.pathname.startsWith(`${item.href}/`),
        badge: item.badge,
        tag: item.tag,
        testId: item.testId,
        below: item.below,
      })),
    }))

  return (
    <ResourceDetailProvider>
    <DockProvider personId={me?.id} kiosk={kiosk}>
    <ModuleSlotsContext.Provider value={moduleSlots}>
    <ChatChartActionsContext.Provider value={chartActions}>
    <div className="min-h-screen bg-bg-layer-basement">
      {!kiosk && <ClusterBand mark={clusterMark} />}
      {goToOpen && (
        <GoToPlace onClose={() => setGoToOpen(false)}>
          <GoToWindow screens={goToScreens} moduleSources={goToModules} onClose={() => setGoToOpen(false)} />
        </GoToPlace>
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
      {/* outside the box remounted for another cluster: a terminal there stays open */}
      <DockHost kiosk={kiosk} detail={DockDetail} path={location.pathname} />
      {aiOn && (
        <ScreenBoundary place="chat" at={location.pathname + location.search}>
          <FloatingAIChat />
        </ScreenBoundary>
      )}
      </div>
      <SidebarShell
        kiosk={kiosk}
        place={location.pathname + location.search}
        pending={pendingAccessCount}
        sidebar={
          <SideNavigation
            brand={<BrandIcon className="w-8 h-8" data-testid="brand-logo" />}
            title="Kubeast"
            tagline={t('nav.tagline', 'K8s DevOps platform')}
            top={(
              <>
                <ClusterPicker />
                <GoToButton onClick={() => setGoToOpen(true)} keys={goToKeys} />
              </>
            )}
            groups={menu}
            openGroups={openGroups}
            onToggleGroup={toggleGroup}
            footer={<><UnreadModules error={modules.error} retry={modules.retry} noCluster={hasNoCluster} /><AccountBox name={me?.name} email={me?.email} onLogout={handleLogout} status={status} /></>}
          />
        }
      >
        <ClusterSwitchProgress />
        {/* dock-room: the page keeps clear of the Dock (index.css) */}
        <div className="dock-room">
        {/* floating-chat-room: the list footers on a page keep their page buttons clear of the floating chat button (index.css) */}
        <main className={`min-h-[calc(100vh_-_var(--app-bar-h,0px))] ${location.pathname === '/ai-chat' ? 'pr-[min(1.25rem,var(--app-split-w,0px))]' : kiosk ? '' : 'p-8'}${aiOn ? ' floating-chat-room' : ''}`}>
          {/* page banners span main's whole width: pulled out over its margin, gone while empty */}
          <div
            ref={setBannerSlot}
            data-testid="page-banner-slot"
            className={`empty:hidden *:!mb-0 ${location.pathname === '/ai-chat' || kiosk ? '' : '-mx-8 -mt-8 mb-8'}`}
          />
          <PageBannerSlot value={bannerSlot}>
          {/* Remount page content on cluster switch so cluster-specific local UI
              state (selected namespace, filters, open modals) never carries over
              to a different cluster — its namespaces/resources differ. */}
          <div key={currentCluster || 'default'} className="contents">
            {/* with no cluster to reach, the page below says so: no "in this cluster" notice above it */}
            {!noAccessibleCluster && <ForbiddenBanner clusterKey={currentCluster || 'default'} />}
            {!noAccessibleCluster && <WatchProblemNotice />}
            <CreatedNotice fallback pathname={location.pathname} />
            <UnviewableClusterNotice />
            {/* the selection is made here, and no page reads until it is settled: without a cluster chosen a read
                goes without ?cluster= to the server's default cluster */}
            <ClusterGate fallback={<RouteFallback />}>
              {noAccessibleCluster ? (
                <div
                  data-testid="no-accessible-cluster"
                  className="flex min-h-[60vh] flex-col items-center justify-center text-center px-6"
                >
                  <div className="rounded-xl bg-bg-layer-default border border-stroke-neutral-muted p-4 mb-4">
                    <Activity className="w-8 h-8 text-fg-neutral-subtle" />
                  </div>
                  <h2 className="text-section-title text-fg-neutral">
                    {t('cluster.noAccess.title', { defaultValue: 'No accessible cluster' })}
                  </h2>
                  <p className="mt-1 max-w-md text-sm text-fg-neutral-muted">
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
          </PageBannerSlot>
        </main>
        </div>
      </SidebarShell>
    </div>
    </ChatChartActionsContext.Provider>
    </ModuleSlotsContext.Provider>
    </DockProvider>
    </ResourceDetailProvider>
  )
}
