import { lazy, Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { BellOff, BellRing, Bot, Check, ExternalLink, FileSearch, RefreshCw, Route, UserCheck } from '@/components/ui/icons'

import { api } from '@/services/api'
import type { AlertInboxDetail, AlertInboxItem, AlertInboxMarks } from '@/services/api/alertInbox'
import { useCluster } from '@/contexts/ClusterContext'
import { clusterLabel, useKnownClusters } from '@/hooks/useKnownClusters'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { useAIContext } from '@/hooks/useAIContext'
import { usePermission } from '@/hooks/usePermission'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import type { Tone } from '@/components/ui/badgeTone'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { Checkbox } from '@/components/ui/Checkbox'
import { Chip } from '@/components/ui/Chip'
import { Dialog } from '@/components/ui/Dialog'
import { Field } from '@/components/ui/Field'
import { LinkButton } from '@/components/ui/LinkButton'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { PageHead } from '@/components/ui/PageHead'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { SearchInput } from '@/components/ui/SearchInput'
import Select from '@/components/ui/Select'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { ListPager } from '@/components/ui/TablePagination'
import { Tabs } from '@/components/ui/Tabs'
import { TagGroup } from '@/components/ui/TagGroup'
import { Textarea } from '@/components/ui/TextField'
import InvestigationReportModal from '@/components/InvestigationReportModal'
import { ExternalHttpLink } from '@/components/ExternalHttpLink'
import { PastInvestigations } from './PastInvestigations'
import { AlertLabels } from './AlertLabels'
import IncidentList from './IncidentList'
import SilenceList from './SilenceList'
import RoutingTab from './RoutingTab'
import SilenceModal from './SilenceModal'
import SilenceWindow from './engine/SilenceWindow'
import { matcherText } from '@/components/alertEngine/notifyModel'
import EngineTab from './engine/EngineTab'
import EngineStatusLine from './engine/EngineStatusLine'
import { exporterPod } from '@/utils/scrapeLabels'
import { type EngineTabId } from '@/components/alertEngine/tabs'
import { inboxPage } from './inboxPage'
import { useFailedHold } from './useFailedHold'
import { useDashboardLink } from '@/hooks/useDashboardLink'
import { useModuleSlots } from '@/modules/ModuleSlotsContext'
import { useModulesOn } from '@/modules/useModulesOn'
import { MODULES, alertPanels, alertScreenTabs, enabledModules } from '@/modules/registry'
import { alertRange, metricsHref } from '@/utils/dashboardLink'
import { serverPageRead } from '@/utils/fitServerPage'
import { alertStoreEnabledFor } from '@/utils/features'
import { alertsTabs } from '@/utils/alertsTabs'
import { alertNamespace, alertResource, alertTargetUnsure, inboxState, liveLineOf, liveStateOf, outsideStoreRead, severityChoices, silenceStart, storeCut, storeLimited, storeLimitedSeconds, storeRefetchMs, type LiveState, INBOX_CLUSTERS_MAX, inboxClusterIds } from '@/utils/alertInbox'
import { severityClass, skipReason } from '@/utils/investigationFormat'
import { investigateErrorText, earlierFiringText, investigateNowView } from '@/utils/investigateNow'
import { formatAge, formatTime, utcTitle } from '@/utils/time'
import { failureText } from '@/utils/failureText'
import { failureFields } from '@/utils/aiContext/readFailure'
import { RefreshFailure } from '@/components/RefreshFailure'
import { failureOf } from '@/hooks/useRefresh'
import { keepSameRead } from '@/utils/keepSameRead'
import { everyUntilRefused, unlessRefused } from '@/services/queryDefaults'
import { openOnPress } from '@/components/openOnPress'
import { Divider } from '@/components/ui/Divider'

// Alerts: every alert Alertmanager sent for the selected cluster (features.alertInvestigation's webhook), firing or
// resolved, for whoever reads the cluster as a whole. Resolving is the alert rule's: the marks here (acknowledged,
// assignee, note, done) are Kubeast's own and audited server-side. With an alert store for the cluster
// (features.alertStore), a firing alert also shows what Alertmanager says now.

const COLUMNS = 8

const ReceiversTab = lazy(() => import('./ReceiversTab'))
// console's own tab among the modules' screen tabs: every other tab leaves it with setScreenTab
const RECEIVERS = 'receivers'

const statusTone: Record<string, Tone> = {
  firing: 'critical',
  stale: 'warning',
  resolved: 'positive',
}

const investigationTone: Record<string, Tone> = {
  queued: 'neutral',
  running: 'informative',
  done: 'positive',
  failed: 'critical',
  skipped: 'warning',
}

const liveClass: Record<LiveState, string> = {
  firing: 'text-fg-critical-contrast',
  silenced: 'text-fg-neutral-muted',
  inhibited: 'text-fg-neutral-muted',
  absent: 'text-fg-warning-contrast',
}

export default function AlertInbox() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const [params, setParams] = useSearchParams()
  const openId = params.get('alert')
  const { currentCluster } = useCluster()
  const features = useClusterFeatures()
  const { open: openDetail } = useResourceDetail()
  const { has, clusterNamespaces } = usePermission()
  const queryClient = useQueryClient()
  // only a read the person asked for shows on the button: the 30 s reads leave it pressable
  const [pressed, setPressed] = useState(false)
  // tabs a module on adds beside Incidents and Silences: shown for whoever reads the cluster without a namespace limit,
  // as the Alerts menu line; the tab's code is fetched and its read made only once it is pressed
  const modulesOnHere = useModulesOn()
  const moduleScreenTabs = alertScreenTabs(enabledModules(MODULES, modulesOnHere.names))
  const can = alertsTabs({ features: features.data, clusterId: currentCluster, has, clusterNamespaces, moduleTabs: moduleScreenTabs.length })
  const screenTabs = can.modules ? moduleScreenTabs : []
  const [screenTab, setModuleTab] = useState<string | null>(null)
  // the engine's own tabs, only with alerting.mode c: choosing any other tab leaves them (each goes through setScreenTab)
  const [engineTab, setEngineTab] = useState<EngineTabId | null>(null)
  const setScreenTab = (id: string | null) => { setModuleTab(id); setEngineTab(null) }
  const [status, setStatus] = useState('')
  const [showSilences, setShowSilences] = useState(false)
  const [showIncidents, setShowIncidents] = useState(false)
  // the read-only Routing tab, beside Silences: the same condition (the alert store is on for this cluster)
  const [showRouting, setShowRouting] = useState(false)
  const [newSilence, setNewSilence] = useState(false)
  const [severity, setSeverity] = useState('')
  const [mine, setMine] = useState(false)
  const [openOnly, setOpenOnly] = useState(false)
  const inbox = inboxState(features.data, features.isPlaceholderData)
  const storeOn = alertStoreEnabledFor(features.data, currentCluster)
  // without the inbox the page is the store's silences
  const inboxOff = inbox === 'off' || inbox === 'aiOff'
  // every read of the alert store (alerts, silences, routing) asks the whole cluster's pods (resource.pod.read): a grant limited to namespaces has no Silences or Routing tab
  const storeReadable = can.store
  const engineOn = features.data?.alerting?.mode === 'c'
  const engine = can.engine
  // alerting.mode b: the receivers as they are to be written (AlertmanagerConfig objects), beside the store's Routing tab
  const modeB = features.data?.alerting?.mode === 'b' && !features.isPlaceholderData
  const receiversTab = modeB && can.receivers
  // A person with neither the inbox nor the store's tabs, but another: the screen opens on that one, not on an empty or refused list.
  const noList = inbox !== 'wait' && !(!inboxOff && !clusterNamespaces?.length && has('resource.pod.read')) && !storeReadable
  const first = !noList ? null : receiversTab ? 'receivers' : engine.length ? 'engine' : screenTabs.length ? 'module' : null
  const untouched = screenTab === null && engineTab === null
  const activeScreenTab = screenTabs.find((x) => x.id === screenTab) ?? (untouched && first === 'module' ? screenTabs[0] : null)
  // the server searches the whole inbox (q), not only the page shown; asked once typing pauses
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  // "All clusters": the list alone; the other tabs and what Alertmanager says stay with the selected one
  const clusters = useKnownClusters()
  const [scope, setScope] = useState<'this' | 'all'>('this')
  const several = (clusters?.length ?? 0) > 1
  const all = scope === 'all' && several
  const allIds = all ? inboxClusterIds(clusters!.map((c) => c.id), currentCluster) : undefined
  // a row of the selected cluster: only then are its live state and its object asked of the right one
  const here = (cluster: string) => !all || cluster === currentCluster
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 300)
    return () => clearTimeout(t)
  }, [searchInput])
  // the page goes back to 1 with another tab, filter, search or cluster, in the same render (no read of the old page)
  const pageKey = JSON.stringify([status, severity, mine, openOnly, search, currentCluster, all])
  const [paged, setPaged] = useState({ key: pageKey, page: 1 })
  const page = paged.key === pageKey ? paged.page : 1
  const setPage = (p: number) => setPaged({ key: pageKey, page: p })
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage: fitted, fit } = useAdaptiveTable({ recalculationKey: `${status}|${all}` })
  const { perPage: rowsPerPage, settle } = useFailedHold(fitted)

  // with Fit the first page is one block that does not depend on the measured count (utils/fitServerPage), so a row
  // height that wavers by a row asks the same read again, a refused one included
  const filter = { status, severity, mine, open: openOnly, q: search, ...(allIds ? { clusters: allIds } : {}), ...serverPageRead(page, rowsPerPage, fit) }
  // The rows on screen stay while another page or page size of them loads; another tab, severity, Mine, Open only,
  // search or cluster waits for its own answer, as on first open. The pager, the counts and the AI context follow the
  // answer's own filter and page.
  const listKey = ['alert-inbox', 'list', currentCluster, filter]
  const { data, isLoading, isFetching, error, errorUpdatedAt, refetch } = useQuery({
    queryKey: listKey,
    queryFn: async () => ({ ...(await api.listAlertInbox(filter)), filter, page }),
    placeholderData: keepSameRead(listKey, ['limit', 'offset']),
    refetchInterval: everyUntilRefused(30_000),
    retry: false,
    enabled: inbox === 'on' && !first,
  })
  const activeEngine = activeScreenTab ? undefined : engine.find((x) => x.id === engineTab) ?? (first === 'engine' ? engine[0] : undefined)
  const receiversShown = (screenTab === RECEIVERS || (untouched && first === 'receivers')) && receiversTab
  const routingShown = showRouting && storeReadable && !activeScreenTab && !activeEngine && !receiversShown
  const silencesShown = (showSilences || inboxOff) && !activeScreenTab && !routingShown && !activeEngine && !receiversShown
  // the incidents view needs the inbox (and so AI and the webhook) on; with the inbox off it has no button and no view
  const incidentsShown = showIncidents && !inboxOff && !showSilences && !activeScreenTab && !routingShown && !activeEngine && !receiversShown
  const listHidden = silencesShown || incidentsShown || routingShown || receiversShown || !!activeScreenTab || !!activeEngine
  // making and ending silences: the store takes writes (features.alertStore.silences) and the user holds resource.alert.silence
  const silenceWith = storeOn && features.data?.alertStore?.silences && has('resource.alert.silence')
    ? { maxHours: features.data.alertStore.silenceMaxHours ?? 168, clusterLabel: features.data.alertStore.clusterLabel ?? 'cluster' }
    : undefined
  const storeQuery = useQuery({
    queryKey: ['alert-inbox', 'store', currentCluster],
    queryFn: api.listAlertStoreAlerts,
    enabled: storeOn && !inboxOff && !first,
    // read again when the server said after a refusal at the request limit, not at the next minute
    refetchInterval: (q) => unlessRefused(q.state.error, storeRefetchMs(q.state.error)),
    retry: false,
  })
  const store = storeQuery.data
  // Until a refused read's wait ends. Held while the next read is on its way (a query that never answered has no error
  // then), so the notice does not blink each time.
  const [limitedUntil, setLimitedUntil] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (storeQuery.isFetching) return
    const limited = storeLimited(storeQuery.error)
    setNow(Date.now())
    setLimitedUntil(limited ? storeQuery.errorUpdatedAt + limited.retryAfter * 1000 : null)
  }, [storeQuery.isFetching, storeQuery.error, storeQuery.errorUpdatedAt])
  useEffect(() => setLimitedUntil(null), [currentCluster])
  useEffect(() => {
    if (limitedUntil === null) return
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [limitedUntil])
  const limitedSeconds = storeLimitedSeconds(limitedUntil, now)
  // what the alert window says about Alertmanager now; while the features are not known yet, as loading
  const storeRead = { on: storeOn || !features.data, answer: store, failed: storeQuery.isError, limited: limitedSeconds }
  // the last read failed for another reason than the request limit: the rows keep what the store said before, if it did
  const storeFailed = storeQuery.isError && !storeLimited(storeQuery.error)
    ? { reason: failureText(storeQuery.error), shownFrom: store ? storeQuery.dataUpdatedAt : null }
    : null
  const storeFailedTold = storeFailed
    ? { reason: storeFailed.reason, shown_from: storeFailed.shownFrom !== null ? new Date(storeFailed.shownFrom).toISOString() : undefined }
    : undefined
  const cut = storeCut(store)
  const { rows, limit: shownLimit } = inboxPage(data, rowsPerPage)
  const total = data?.total ?? 0
  const counts = data?.counts ?? { firing: 0, stale: 0, resolved: 0 }
  // the tabs and the footer count an answer: before one, or after a read that brought none, they say -
  const counted = data !== undefined
  const shown = data ? { ...data.filter, limit: shownLimit, page: data.page } : { ...filter, limit: shownLimit, page }
  // of the clusters the answer was asked for, the server leaves out without a word those the person does not read as a
  // whole: only those with a count were read
  const answered = data?.filter.clusters
  const readIds = answered?.filter((id) => !data?.counts_by_cluster || id in data.counts_by_cluster)
  const notRead = answered?.filter((id) => !readIds?.includes(id)).map((id) => clusterLabel(clusters, id)) ?? []
  const scopeCut = all && clusters!.length > INBOX_CLUSTERS_MAX
  const totalPages = Math.max(1, Math.ceil(total / shown.limit))
  const severities = severityChoices(data?.severities, severity)
  const forbidden = (error as { response?: { status?: number } } | null)?.response?.status === 403
  // with the inbox off the page is the store's silences: a person the store's reads are not for is told so, not shown an empty page
  const storeForbidden = storeOn && !storeReadable
  const forbiddenText = tr('alertInbox.forbidden', 'Alerts cover the whole cluster: they are shown to users who can read this cluster without a namespace limit.')
  // A refused read is told to the floating chat in the notice's words with the server's reason, and never as a count:
  // with no answer before it that is the whole layer, after one the rows are that answer's.
  const refusedReason = forbidden ? failureText(error) : null
  settle(!!error, isFetching)

  const open = (id: string | null) => {
    const next = new URLSearchParams(params)
    if (id) next.set('alert', id)
    else next.delete('alert')
    setParams(next, { replace: true })
  }

  const silencesRefused = inboxOff && storeOn && !storeReadable
  useAIContext(first && !inboxOff ? null : inboxOff ? {
    summary: `no alert inbox — ${inbox === 'aiOff' ? 'AI(ai.enabled)' : 'alert investigation (features.alertInvestigation.enabled)'} is off, so no alerts come in${silencesRefused ? `. ${forbiddenText}` : ''}`,
    data: { cluster: currentCluster, inbox_off: inbox === 'aiOff' ? 'ai.enabled' : 'features.alertInvestigation.enabled', silences: silencesRefused ? 'refused' : undefined, ...(storeForbidden ? { refused: forbiddenText } : {}) },
  } : data ? {
    summary: `alerts: ${total} (firing ${counts.firing}, stale ${counts.stale}, resolved ${counts.resolved})${shown.status ? ` — ${shown.status} only` : ''}`,
    data: {
      cluster: all ? undefined : currentCluster,
      clusters: readIds,
      clusters_not_read: notRead.length ? notRead : undefined,
      clusters_cut: scopeCut ? { asked: INBOX_CLUSTERS_MAX, total: clusters!.length } : undefined,
      refused: refusedReason ?? undefined,
      filters: { status: shown.status || undefined, severity: shown.severity || undefined, mine: shown.mine || undefined, open: shown.open || undefined, search: shown.q || undefined, page: shown.page },
      counts,
      // the store's list was cut at its limit: "live" is left out for the alerts it did not send
      alert_store_cut: cut ?? undefined,
      // the store refused the last read (the request limit): "live" is what it last said, or left out; when it is read again
      alert_store_limited: limitedUntil !== null ? { read_again_at: new Date(limitedUntil).toISOString() } : undefined,
      // the last read of the store failed: "live" is what it said at shown_from, or left out
      alert_store_failed: storeFailedTold,
      items: rows.map((r) => ({
        alertname: r.alertname, severity: r.severity, namespace: alertNamespace(r) || undefined, status: r.status,
        cluster: all ? r.cluster : undefined,
        source: r.source || undefined,
        live: (here(r.cluster) ? liveStateOf(r, store) : null) ?? undefined,
        // the store was not asked about an alert without the cluster's label value
        live_not_asked: here(r.cluster) && r.status !== 'resolved' && r.source !== 'engine' && outsideStoreRead(r.labels, store?.filter) && !liveStateOf(r, store) ? true : undefined, summary: r.summary || undefined, starts_at: r.starts_at,
        resolved_at: r.resolved_at ?? undefined, received_count: r.received_count, acknowledged: r.acknowledged || undefined,
        assignee: r.assignee || undefined, done: r.done || undefined, investigation: r.investigation?.status,
        investigation_of_earlier_firing: r.investigation?.earlier_firing || undefined,
        investigation_skip: r.investigation?.status === 'skipped' ? r.investigation.skip_reason || undefined : undefined,
      })),
    },
  } : error ? {
    // no answer to the list read: the page's notices of the store (cut, limited, failed) show beside the refusal or failure either way
    summary: forbidden ? forbiddenText : `alerts: the list could not be read (${failureText(error)})`,
    data: {
      cluster: currentCluster,
      ...failureFields('', error),
      alert_store_cut: cut ?? undefined,
      alert_store_limited: limitedUntil !== null ? { read_again_at: new Date(limitedUntil).toISOString() } : undefined,
      alert_store_failed: storeFailedTold,
    },
  } : null, [first, inbox, data, clusters, store, currentCluster, limitedUntil, storeFailed?.reason, storeFailed?.shownFrom, refusedReason, error, cut?.listed, cut?.total, forbidden, forbiddenText, storeForbidden])

  const statusLabel = (s: string) => tr(`alertInbox.status.${s}`, s)
  const loading = isLoading || inbox === 'wait'
  const skeletonRows = loading ? Math.min(5, rowsPerPage) : 0
  const tab = (value: string, label: string, count: number) => (
    <Chip
      key={value || 'all'}
      size="medium"
      count={counted ? count : '-'}
      onClick={() => { setStatus(value); setShowSilences(false); setShowIncidents(false); setShowRouting(false); setScreenTab(null) }}
      data-testid={`alert-tab-${value || 'all'}`}
      data-on={!listHidden && status === value}
    >
      {label}
    </Chip>
  )

  return (
    <div className="flex flex-col h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead
        className="items-start shrink-0"
        title={tr('alertInbox.title', 'Alerts')}
        description={activeEngine
          ? tr('alertInbox.subtitleEngineTab', "Kubeast's own alert engine: its rules, where it sends, its silences and history.")
          : all && !listHidden
          ? tr('alertInbox.subtitleAll', 'Alerts of every cluster you can read as a whole, firing or resolved. What Alertmanager says now is shown for the selected cluster only.')
          : tr('alertInbox.subtitle', 'Every alert Alertmanager sent for this cluster, firing or resolved. The alert rule decides when it resolves; the marks here are kept in Kubeast.', { context: engineOn ? 'engine' : undefined })}
        actions={
          <div className="flex flex-wrap items-center gap-2">
          {several && !listHidden && !inboxOff && (
            <SegmentedControl
              activation="manual"
              aria-label={tr('alertInbox.scope.label', 'Clusters shown')}
              value={scope}
              onValueChange={setScope}
              options={[
                { value: 'this', label: tr('alertInbox.scope.this', 'This cluster'), testId: 'alert-scope-this' },
                { value: 'all', label: tr('alertInbox.scope.all', 'All clusters'), testId: 'alert-scope-all' },
              ]}
            />
          )}
          <ActionButton hcPrimary loading={pressed} prefixIcon={<RefreshCw className="w-4 h-4" />} onClick={() => { setPressed(true); if (!activeEngine) void queryClient.invalidateQueries({ queryKey: ['alert-engine', 'status'] }); void Promise.resolve(activeEngine ? queryClient.invalidateQueries({ queryKey: ['alert-engine'] }) : receiversShown ? queryClient.invalidateQueries({ queryKey: ['alert-receivers'] }) : routingShown ? queryClient.invalidateQueries({ queryKey: ['alert-inbox', 'routing'] }) : inboxOff ? queryClient.invalidateQueries({ queryKey: ['alert-inbox'] }) : refetch()).finally(() => setPressed(false)) }}>
            {tr('alertInbox.refresh', 'Refresh')}
          </ActionButton>
          </div>
        }
      />

      {/* the Rules tab draws the whole line itself */}
      {activeEngine?.id !== 'rules' && engine.some((x) => x.id === 'rules') && <EngineStatusLine brief />}

      {inboxOff && !activeEngine && (
        <Callout tone="warning" className="shrink-0" data-testid="alert-inbox-disabled">
          {inbox === 'aiOff'
            ? tr('alertInbox.disabledNoAI', 'AI is off on this installation (ai.enabled), so no alerts come in. The alert webhook is part of alert investigation, which needs AI.')
            : tr('alertInbox.disabled', 'The alert webhook is off on this installation (features.alertInvestigation.enabled), so no alerts come in.')}
        </Callout>
      )}
      {!listHidden && notRead.length > 0 && (
        <Callout tone="warning" className="shrink-0" data-testid="alert-scope-not-read">
          {tr('alertInbox.scope.notRead', 'Not shown: {{names}} (Permission needed)', { names: notRead.join(', ') })}
        </Callout>
      )}
      {scopeCut && !listHidden && (
        <Callout tone="warning" className="shrink-0" data-testid="alert-scope-cut">
          {tr('alertInbox.scope.cut', '{{shown}} of your {{total}} clusters are read, the selected one among them.', { shown: INBOX_CLUSTERS_MAX, total: clusters!.length })}
        </Callout>
      )}
      <RefreshFailure failure={!forbidden && rows.length ? failureOf(error, errorUpdatedAt) : null} />
      {!first && (forbidden || (inboxOff && storeForbidden)) && (
        <Callout tone="warning" className="shrink-0" data-testid="alert-inbox-forbidden">
          {forbiddenText}
        </Callout>
      )}
      {cut && !silencesShown && !routingShown && !receiversShown && !activeEngine && (
        <Callout tone="warning" className="shrink-0">
          {tr('alertInbox.storeCut', 'The alert store sent the first {{listed}} of its {{total}} alerts for this cluster (its limit, alertStore.maxAlerts). For an alert not among them, what Alertmanager says now is not shown.', cut)}
        </Callout>
      )}

      {limitedSeconds !== null && !silencesShown && !routingShown && !receiversShown && !activeEngine && (
        <Callout tone="warning" className="shrink-0" data-testid="alert-store-limited">
          {tr('alertInbox.storeLimited', 'Alertmanager\'s state could not be read for now (request limit). Reading again in {{seconds}} s.', { seconds: limitedSeconds })}
        </Callout>
      )}

      {storeFailed && !silencesShown && !routingShown && !receiversShown && !activeEngine && (
        <Callout tone="warning" className="shrink-0" data-testid="alert-store-failed">
          {storeFailed.shownFrom !== null
            ? tr('alertInbox.storeFailedShown', 'Alertmanager\'s state could not be read: {{reason}}. What it said at {{time}} is shown.', { reason: storeFailed.reason, time: formatTime(storeFailed.shownFrom) })
            : tr('alertInbox.storeFailed', 'Alertmanager\'s state could not be read: {{reason}}', { reason: storeFailed.reason })}
        </Callout>
      )}

      <SearchInput size="small"
        className={`shrink-0 ${listHidden ? 'hidden' : ''}`}
        value={searchInput}
        onValueChange={setSearchInput}
        aria-label={tr('alertInbox.searchPlaceholder', 'Search by alert name, namespace, label, annotation or assignee…')}
        placeholder={tr('alertInbox.searchPlaceholder', 'Search by alert name, namespace, label, annotation or assignee…')}
        maxLength={200}
        data-testid="alert-inbox-search"
      />

      <div className="flex flex-wrap items-end gap-3 shrink-0">
        {!inboxOff && !first && (
          <>
            {tab('firing', statusLabel('firing'), counts.firing)}
            {tab('stale', statusLabel('stale'), counts.stale)}
            {tab('resolved', statusLabel('resolved'), counts.resolved)}
            {tab('', tr('alertInbox.status.all', 'All'), counts.firing + counts.stale + counts.resolved)}
            <Chip
              size="medium"
              onClick={() => { setShowIncidents(true); setShowSilences(false); setShowRouting(false); setScreenTab(null) }}
              data-testid="alert-tab-incidents"
              data-on={incidentsShown}
            >
              {tr('alertIncidents.tab', 'Incidents')}
            </Chip>
          </>
        )}
        {storeReadable && (
          <Chip
            type="button"
            onClick={() => { setShowSilences(true); setShowIncidents(false); setShowRouting(false); setScreenTab(null) }}
            data-testid="alert-tab-silences"
            data-on={silencesShown}
            size="medium"
            prefixIcon={<BellOff className="w-4 h-4" />}
          >
            {tr('alertInbox.silence.tab', 'Silences')}
          </Chip>
        )}
        {storeReadable && (
          <Chip
            onClick={() => { setShowRouting(true); setShowSilences(false); setShowIncidents(false); setScreenTab(null) }}
            data-testid="alert-tab-routing"
            selected={routingShown}
            size="medium"
            prefixIcon={<Route className="w-4 h-4" />}
          >
            {tr('alertInbox.routing.tab', 'Routing')}
          </Chip>
        )}
        {receiversTab && (
          <Chip
            onClick={() => { setShowRouting(false); setShowSilences(false); setShowIncidents(false); setScreenTab(RECEIVERS) }}
            data-testid="alert-tab-receivers"
            selected={receiversShown}
            size="medium"
          >
            {tr('alertReceivers.tab', 'Receivers & routes')}
          </Chip>
        )}
        {screenTabs.map((x) => (
          <Chip
            key={x.id}
            onClick={() => { setScreenTab(x.id) }}
            data-testid={x.testId}
            selected={activeScreenTab?.id === x.id}
            size="medium"
          >
            {tr(x.label, x.defaultLabel)}
          </Chip>
        ))}
        {engine.map((x) => (
          <Chip
            key={x.id}
            onClick={() => { setScreenTab(null); setEngineTab(x.id); setShowSilences(false); setShowIncidents(false); setShowRouting(false) }}
            data-testid={`alert-tab-engine-${x.id}`}
            selected={activeEngine?.id === x.id}
            size="medium"
          >
            {t(x.label)}
          </Chip>
        ))}
        <div className={`w-40 ${listHidden ? 'hidden' : ''}`}>
          <Select
            size="small"
            label={tr('alertInbox.filter.severity', 'Severity')}
            value={severity}
            onChange={setSeverity}
            options={[{ value: '', label: tr('alertInbox.status.all', 'All') }, ...severities.map((s) => ({ value: s, label: s }))]}
          />
        </div>
        <Checkbox className={`h-9 items-center ${listHidden ? 'hidden' : ''}`} checked={mine} onCheckedChange={setMine} label={tr('alertInbox.filter.mine', 'Assigned to me')} data-testid="alert-filter-mine" />
        <Checkbox className={`h-9 items-center ${listHidden ? 'hidden' : ''}`} checked={openOnly} onCheckedChange={setOpenOnly} label={tr('alertInbox.filter.open', 'Not done')} data-testid="alert-filter-open" />
        {silencesShown && silenceWith && (
          <ActionButton variant="brandSolid" size="small" onClick={() => setNewSilence(true)} className="ml-auto" data-testid="silence-new" prefixIcon={<BellOff className="w-4 h-4" />}>
            {tr('alertInbox.silence.new', 'New silence')}
          </ActionButton>
        )}
      </div>

      {silencesShown && storeReadable && <SilenceList canExpire={!!silenceWith} />}
      {routingShown && modeB && <p className="shrink-0 text-sm text-fg-neutral-muted" data-testid="routing-vs-receivers">{t('alertReceivers.routingNote')}</p>}
      {routingShown && <RoutingTab key={currentCluster} />}
      {activeEngine && <EngineTab tab={activeEngine.id} onTab={setEngineTab} />}
      {receiversShown && modulesOnHere.known && !modulesOnHere.names.includes('dashboards') && <p className="shrink-0 text-sm text-fg-neutral-muted" data-testid="receivers-no-rules">{t('alertReceivers.needsDashboards')}</p>}
      {receiversShown && (
        <Suspense fallback={<LoadingSection size={24} label={tr('common.loading', 'Loading…')} />}>
          <ReceiversTab key={currentCluster} />
        </Suspense>
      )}
      {incidentsShown && <IncidentList cluster={currentCluster} onOpenAlert={open} />}
      {activeScreenTab && (
        <Suspense fallback={<LoadingSection size={24} label={tr('common.loading', 'Loading…')} />}>
          <activeScreenTab.panel />
        </Suspense>
      )}
      <Card ref={containerRef} fill className={listHidden ? 'hidden' : ''}>
        <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
          <Table fixed minWidth={all ? 940 : 820} data-testid="alert-inbox-table">
            <TableHead ref={theadRef}>
              <tr>
                <Th width={140}>{tr('alertInbox.col.status', 'Status')}</Th>
                <Th>{tr('alertInbox.col.alert', 'Alert')}</Th>
                {all && <Th width={120}>{tr('alertInbox.col.cluster', 'Cluster')}</Th>}
                <Th low width={130}>{tr('alertInbox.col.namespace', 'Namespace')}</Th>
                <Th width={200}>{tr('alertInbox.col.object', 'Object')}</Th>
                <Th width={90}>{tr('alertInbox.col.started', 'Started')}</Th>
                <Th className="col-optional" align="right" width={90}>{tr('alertInbox.col.received', 'Received')}</Th>
                <Th className="col-optional" width={110}>{tr('alertInbox.col.investigation', 'AI investigation')}</Th>
                <Th width={170}>{tr('alertInbox.col.handling', 'Handling')}</Th>
              </tr>
            </TableHead>
            <TableBody>
              {rows.map((r, idx) => {
                const live = here(r.cluster) ? liveStateOf(r, store) : null
                // not among the alerts the store's cut list sent: what Alertmanager says now is not known
                const asked = here(r.cluster) && !live && r.status !== 'resolved' && r.source !== 'engine'
                const condition = asked ? outsideStoreRead(r.labels, store?.filter) : ''
                const unknown = asked && (condition || cut)
                const skip = r.investigation?.status === 'skipped' ? skipReason(r.investigation, tr) : null
                const target = alertResource(r.labels)
                return (
                  <tr
                    key={r.id}
                    ref={idx === 0 ? firstRowRef : undefined}
                    className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                    {...openOnPress(() => open(r.id))}
                    data-testid={`alert-row-${r.id}`}
                  >
                    <td className="py-3 px-4">
                      <Badge tone={statusTone[r.status]} data-testid="alert-status">
                        {statusLabel(r.status)}
                      </Badge>
                      {live && live !== 'firing' && (
                        <span className={`block mt-1 text-xs ${liveClass[live]}`} data-testid="alert-live">
                          {/* an engine's alert: what is silenced or inhibited is what Alertmanager was handed, not the engine */}
                          {r.source === 'engine' ? tr('alertInbox.liveInAlertmanager', 'Alertmanager: {{state}}', { state: tr(`alertInbox.live.${live}`, live) }) : tr(`alertInbox.live.${live}`, live)}
                        </span>
                      )}
                      {unknown && (
                        <span className="block mt-1 text-xs text-fg-neutral-muted" title={condition
                          ? tr('alertInbox.liveUnknown.filtered', 'Unknown: the alert store was asked only for alerts with {{condition}}, and this alert does not carry that label value', { condition })
                          : tr('alertInbox.liveUnknown.cut', 'Unknown: the alert store sent {{listed}} of its {{total}} alerts for this cluster, not this one', cut!)} data-testid="alert-live-unknown">
                          {tr('alertInbox.liveInAlertmanager', 'Alertmanager: {{state}}', { state: tr('alertInbox.live.unknown', 'Unknown') })}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <span className="break-all line-clamp-2 font-medium text-fg-neutral" title={r.alertname}>{r.alertname || '-'}</span>
                      {r.source === 'engine' && <Badge tone="brand" className="mr-1.5">{tr('alertInbox.engine', 'Engine')}</Badge>}
                      <span className={`text-xs ${severityClass[r.severity] ?? 'text-fg-neutral-muted'}`}>{r.severity || '-'}</span>
                      {r.summary && <span className="block truncate text-xs text-fg-neutral-muted" title={r.summary}>{r.summary}</span>}
                    </td>
                    {all && (
                      <td className="py-3 px-4 text-xs truncate" title={clusterLabel(clusters, r.cluster)} data-testid="alert-row-cluster">{clusterLabel(clusters, r.cluster)}</td>
                    )}
                    <td className="col-low py-3 px-4 font-mono text-xs whitespace-nowrap" title={alertNamespace(r) || undefined}>{alertNamespace(r) || '-'}</td>
                    <td className="py-3 px-4 text-xs">
                      {target && !here(r.cluster) ? (
                        <span className="block max-w-full truncate text-fg-neutral-muted" title={`${target.kind} ${target.name}`}>{target.kind}/{target.name}</span>
                      ) : target ? (
                        <LinkButton
                          onClick={(e) => { e.stopPropagation(); openDetail(target) }}
                          className="block max-w-full truncate text-left"
                          title={`${target.kind} ${target.name}`}
                          data-testid="alert-object"
                        >
                          {target.kind}/{target.name}
                        </LinkButton>
                      ) : alertTargetUnsure(r.labels) ? <span title={tr('alertInbox.noObject', NO_OBJECT)}>-</span> : '-'}
                    </td>
                    <td className="py-3 px-4 text-xs whitespace-nowrap" title={utcTitle(r.starts_at)}>{formatAge(r.starts_at)}</td>
                    <td className="col-optional py-3 px-4 text-right text-xs">{r.received_count}</td>
                    <td className="col-optional py-3 px-4 text-xs">
                      {r.investigation ? (
                        <Badge tone={investigationTone[r.investigation.status]} title={skip?.text}>
                          {tr(`investigations.status.${r.investigation.status}`, r.investigation.status)}
                        </Badge>
                      ) : '-'}
                      {r.investigation?.earlier_firing && <span className="block mt-1 truncate text-fg-neutral-muted" title={earlierFiringText(r.investigation, tr) ?? undefined} data-testid="alert-investigation-earlier">{tr('alertInbox.earlierFiring.short', 'Earlier firing')}</span>}
                      {skip && <span className="block mt-1 truncate text-fg-neutral-muted" title={skip.text} data-testid="alert-investigation-skip">{skip.label}</span>}
                    </td>
                    <td className="py-3 px-4 text-xs" data-testid="alert-handling">
                      <Marks item={r} tr={tr} />
                    </td>
                  </tr>
                )
              })}
              {loading && <TableSkeletonRows columns={all ? COLUMNS + 1 : COLUMNS} rows={skeletonRows} label={tr('common.loading', 'Loading…')} />}
              {!isLoading && inbox === 'on' && rows.length === 0 && <TableEmptyRow colSpan={all ? COLUMNS + 1 : COLUMNS} resource="alerts" searching={!!search} error={forbidden ? undefined : error} onRetry={() => void refetch()} />}
            </TableBody>
            <TableFillerRows count={rowsPerPage - rows.length - skeletonRows} columnCount={all ? COLUMNS + 1 : COLUMNS} />
          </Table>
        </div>
        <ListPager columnsId="alerts" currentPage={shown.page} totalPages={totalPages} total={total} counted={counted} rowsPerPage={shown.limit} onPageChange={setPage} />
      </Card>

      {newSilence && silenceWith && <SilenceModal initial={{}} maxHours={silenceWith.maxHours} onClose={() => setNewSilence(false)} />}
      {/* one window per alert: a note being typed, a sub-window and a save under way stay with the alert they were for */}
      {openId && inbox === 'on' && <AlertDetailModal key={openId} id={openId} store={storeRead} silenceWith={silenceWith} engineSilence={engineOn && has('resource.alert.silence') ? { clusterLabel: features.data?.alertStore?.clusterLabel ?? 'cluster' } : undefined} onClose={() => open(null)} />}
    </div>
  )
}

function Marks({ item, tr }: { item: Pick<AlertInboxItem, 'acknowledged' | 'assignee' | 'done'>; tr: (k: string, f: string) => string }) {
  if (!item.acknowledged && !item.assignee && !item.done) return <>-</>
  return (
    <span className="flex flex-wrap gap-1">
      {item.done && <Badge tone="positive">{tr('alertInbox.mark.done', 'Done')}</Badge>}
      {item.acknowledged && !item.done && <Badge>{tr('alertInbox.mark.acknowledged', 'Acknowledged')}</Badge>}
      {item.assignee && <Badge className="max-w-full truncate" title={item.assignee}>{item.assignee}</Badge>}
    </span>
  )
}

// by alert: the note of a window left by its own Switch button, read by the window drawn after it
const keptNotes = new Map<string, string>()

const NO_OBJECT = 'No object is offered: the labels name only the exporter that collected the metric, or do not say which object it is about.'

function AlertDetailModal({ id, store, silenceWith, engineSilence, onClose }: {
  id: string
  // the page's alert store read: whether the cluster has one, its answer, whether it failed
  store: Parameters<typeof liveLineOf>[1]
  // set when this user may silence the cluster's alerts
  silenceWith?: { maxHours: number; clusterLabel: string }
  // set when the engine is on and this user may make its silences
  engineSilence?: { clusterLabel: string }
  onClose: () => void
}) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const queryClient = useQueryClient()
  const { open: openDetail } = useResourceDetail()
  const { currentCluster, setCurrentCluster } = useCluster()
  const clusters = useKnownClusters()
  // a note typed before a switch of cluster, which draws the screen again
  const [note, setNote] = useState<string | null>(() => keptNotes.get(id) ?? null)
  useEffect(() => { keptNotes.delete(id) }, [id])
  const [reportOpen, setReportOpen] = useState(false)
  const [pastOpen, setPastOpen] = useState<string | null>(null)
  const [silenceOpen, setSilenceOpen] = useState(false)
  const [engineSilenceOpen, setEngineSilenceOpen] = useState(false)
  const dashboardLinkShown = useDashboardLink()
  // tabs a module on registers for this window; none is registered yet, so the window draws no tab row
  const extraTabs = useModuleSlots().alertTabs
  const modulesOn = useModulesOn()
  // panels a module on draws in the Details, above the handling section (none with the module off)
  const extraPanels = alertPanels(enabledModules(MODULES, modulesOn.names))
  const [tab, setTab] = useState('')
  const activeExtra = extraTabs.find((x) => x.id === tab)
  const activeTab = activeExtra ? tab : ''
  const { data, isLoading, error } = useQuery<AlertInboxDetail>({
    queryKey: ['alert-inbox', 'one', id],
    queryFn: () => api.getAlertInboxItem(id),
    retry: false,
    // a queued or running investigation is read again until it ends (the window keeps what it shows meanwhile)
    refetchInterval: (q) => unlessRefused(q.state.error, ['queued', 'running'].includes(q.state.data?.investigation?.status ?? '') ? 5_000 : false),
  })
  // a save names its alert, and its answer goes to that alert's window
  const save = useMutation({
    mutationFn: ({ alert, marks }: { alert: string; marks: AlertInboxMarks }) => api.setAlertInboxMarks(alert, marks),
    onSuccess: (fresh, { alert }) => {
      queryClient.setQueryData(['alert-inbox', 'one', alert], fresh)
      queryClient.invalidateQueries({ queryKey: ['alert-inbox', 'list'] })
      setNote(null)
    },
  })
  // "Investigate now": the answer is the window with its new investigation; a refusal reads the window again
  const start = useMutation({
    mutationFn: (alert: string) => api.investigateAlertInboxItem(alert),
    onSuccess: (fresh, alert) => {
      queryClient.setQueryData(['alert-inbox', 'one', alert], fresh)
      queryClient.invalidateQueries({ queryKey: ['alert-inbox', 'list'] })
    },
    onError: (_err, alert) => queryClient.invalidateQueries({ queryKey: ['alert-inbox', 'one', alert] }),
  })
  const now = investigateNowView(data?.investigate_now, tr)
  const nowNote = start.isError ? investigateErrorText(start.error, tr) : now.note
  // a refusal's words give way once the window's own state says why (or that it works again)
  const { reset: resetStart } = start
  const nowReason = data?.investigate_now?.reason
  useEffect(() => resetStart(), [nowReason, resetStart])
  // the store read is the selected cluster's: it says nothing about another one's alert
  const liveLine = data && !(currentCluster && data.cluster !== currentCluster) ? liveLineOf(data, store) : null
  const liveState = liveLine && 'state' in liveLine ? liveLine.state : null
  const liveUnknown = liveLine && 'unknown' in liveLine ? liveLine.unknown : null
  const cut = storeCut(store.answer)
  const skip = data?.investigation?.status === 'skipped' ? skipReason(data.investigation, tr) : null
  const earlier = earlierFiringText(data?.investigation, tr)
  const target = data ? alertResource(data.labels) : null
  const namespace = data ? alertNamespace(data) : ''
  // The window opens by ?alert= on whatever cluster the console is on. A silence and the object are asked of the selected
  // one, so for an alert of another cluster neither is offered until that cluster is selected.
  const elsewhere = !!data?.cluster && !!currentCluster && data.cluster !== currentCluster
  // a cluster taken out of the list has no switch to offer: the picker would move to another one
  const registered = !clusters || clusters.some((c) => c.id === data?.cluster)
  const noteValue = note ?? data?.note ?? ''

  useAIContext(data ? {
    source: 'AlertDetailModal',
    summary: `alert — ${data.alertname} (${data.cluster}${namespace ? ` / ${namespace}` : ''}, ${data.status})`,
    data: {
      alertname: data.alertname, severity: data.severity, status: data.status, live: liveState ?? undefined,
      cluster: data.cluster,
      other_cluster: elsewhere ? `this alert is of cluster ${data.cluster} and the console is on ${currentCluster}: reads go to ${currentCluster}` : undefined,
      // the object the window offers, or that it offers none: a label beside it may be the collector's
      object: target ? { kind: target.kind, namespace: target.namespace, name: target.name } : undefined,
      object_unknown: alertTargetUnsure(data.labels) ? NO_OBJECT : undefined,
      source: data.source || undefined,
      // why "live" is missing: the store's list was cut before this alert, not answered yet, failed, or no store
      live_unknown: liveUnknown ?? undefined,
      alert_store_cut: cut ?? undefined,
      // the past investigations section says it could not read them
      past_investigations_unreadable: data.past_investigations === null ? true : undefined,
      labels: data.labels, annotations: data.annotations, starts_at: data.starts_at, resolved_at: data.resolved_at ?? undefined,
      received_count: data.received_count, last_received_at: data.last_received_at, acknowledged: data.acknowledged,
      assignee: data.assignee || undefined, done: data.done, note: data.note || undefined, investigation: data.investigation?.status,
      investigation_skip: skip ? data.investigation?.skip_reason || undefined : undefined,
      investigation_requested_by: data.investigation?.requested_by || undefined,
      // set when the investigation above is not of this firing
      investigation_of_earlier_firing: earlierFiringText(data.investigation, tr) ?? undefined,
      // the "Investigate now" button as the server decided it for this user (until = when it works again, UTC)
      investigate_now: data.investigate_now ? {
        allowed: data.investigate_now.allowed, reason: data.investigate_now.reason || undefined, until: data.investigate_now.until ?? undefined,
        automatic: data.investigate_now.automatic, budget: data.investigate_now.budget, used: data.investigate_now.used,
        shown: now.show, note: nowNote || undefined,
      } : undefined,
    },
  } : null, [data, liveState, liveUnknown, cut?.listed, cut?.total, skip?.text, nowNote, data?.past_investigations === null, elsewhere])

  const failed = save.error as { response?: { status?: number } } | null
  // the button of the mark being saved shows it is working
  const saving = (mark: keyof AlertInboxMarks) => save.isPending && save.variables?.marks[mark] !== undefined
  return (
    <>
      <Dialog
        title={data ? data.alertname || id : tr('alertInbox.detail', 'Alert')}
        subtitle={data ? `${data.cluster}${namespace ? ' / ' + namespace : ''} · ${formatTime(data.starts_at)}` : undefined}
        icon={<BellRing className="w-5 h-5 text-fg-neutral-muted" />}
        size="lg"
        body="scroll"
        onClose={onClose}
        busy={save.isPending || start.isPending}
        testId="alert-detail"
        footer={<ActionButton size="small" className="hit-area-40" onClick={onClose}>{tr('common.close', 'Close')}</ActionButton>}
      >
        {isLoading && <LoadingSection size={24} label={tr('common.loading', 'Loading…')} />}
        {error && (
          <Callout tone="critical">
            {tr('alertInbox.loadFailed', 'Could not open the alert. Try again.')}
          </Callout>
        )}
        {data && extraTabs.length > 0 && (
          <Tabs
            activation="manual"
            className="mb-3"
            aria-label={tr('alertInbox.detail', 'Alert')}
            data-testid="alert-detail-tabs"
            value={activeTab}
            onValueChange={setTab}
            tabs={[{ value: '', label: tr('alertInbox.tab.details', 'Details') }, ...extraTabs.map((x) => ({ value: x.id, label: tr(x.label ?? `alertInbox.tab.${x.id}`, x.defaultLabel) }))]}
          />
        )}
        {data && activeExtra && (
          <Suspense fallback={<LoadingSection size={24} label={tr('common.loading', 'Loading…')} />}>
            <activeExtra.panel alert={data} />
          </Suspense>
        )}
        {data && (
          <div className={activeExtra ? 'hidden' : 'space-y-5'}>
            <TagGroup
              size="t2"
              className="flex-wrap"
              data-testid="alert-detail-meta"
              items={[
                { label: <>{tr('alertInbox.col.status', 'Status')}: <Badge tone={statusTone[data.status]}>{tr(`alertInbox.status.${data.status}`, data.status)}</Badge></> },
                liveLine && {
                  label: (
                    <>
                      {tr('alertInbox.liveLabel', 'Alertmanager now')}:{' '}
                      {'state' in liveLine
                        ? <span className={liveClass[liveLine.state]}>{tr(`alertInbox.live.${liveLine.state}`, liveLine.state)}</span>
                        : <span className="text-fg-neutral-muted">{tr(`alertInbox.liveUnknown.${liveLine.unknown}`, liveLine.unknown, liveLine)}</span>}
                    </>
                  ),
                },
                { label: <>{tr('alertInbox.filter.severity', 'Severity')}: <span className={severityClass[data.severity] ?? 'text-fg-neutral'}>{data.severity || '-'}</span></> },
                { label: <>{tr('alertInbox.col.started', 'Started')}: <span className="text-fg-neutral">{formatTime(data.starts_at)}</span></> },
                !!data.resolved_at && { label: <>{tr('alertInbox.resolvedAt', 'Resolved')}: <span className="text-fg-neutral">{formatTime(data.resolved_at)}</span></> },
                { label: <>{tr('alertInbox.lastReceived', 'Last received')}: <span className="text-fg-neutral">{formatTime(data.last_received_at)}</span></> },
                { label: <>{tr('alertInbox.col.received', 'Received')}: <span className="text-fg-neutral">{data.received_count}</span></> },
              ]}
            />
            {data.status === 'stale' && (
              <Callout tone="warning" data-testid="alert-stale-note">
                {tr('alertInbox.staleNote', 'No notification for this firing alert for a while: the resolved notification may have been missed (it resolved while silenced, the route changed, or delivery failed).')}
              </Callout>
            )}
            {(data.annotations.summary || data.annotations.description) && (
              <div className="space-y-1 break-words text-sm text-fg-neutral">
                {data.annotations.summary && <p className="font-medium">{data.annotations.summary}</p>}
                {data.annotations.description && <p className="text-fg-neutral whitespace-pre-wrap">{data.annotations.description}</p>}
              </div>
            )}
            {elsewhere && (
              <Callout tone="warning" data-testid="alert-other-cluster">
                <div className="flex flex-wrap items-center gap-2">
                {registered ? (
                  <>
                    <span>{tr('alertInbox.otherCluster', 'This alert is of cluster {{cluster}} and the console is on {{selected}}. Switch to silence it or open its object.', { cluster: clusterLabel(clusters, data.cluster), selected: clusterLabel(clusters, currentCluster) })}</span>
                    <ActionButton
                      onClick={() => {
                        if (note !== null) keptNotes.set(id, note)
                        setCurrentCluster(data.cluster)
                      }}
                      data-testid="alert-switch-cluster"
                    >
                      {tr('alertInbox.switchCluster', 'Switch to {{cluster}}', { cluster: clusterLabel(clusters, data.cluster) })}
                    </ActionButton>
                  </>
                ) : (
                  <span>{tr('alertInbox.goneCluster', 'This alert is of cluster {{cluster}}, which is not among your clusters, so it cannot be silenced and its object cannot be opened here.', { cluster: data.cluster })}</span>
                )}
                </div>
              </Callout>
            )}
            <div className="flex flex-wrap items-center gap-4 text-xs">
              {target && !elsewhere && !!currentCluster && (
                <LinkButton onClick={() => openDetail(target)} className="inline-flex min-h-6 items-center gap-1" data-testid="alert-detail-object">
                  <ExternalLink className="w-3.5 h-3.5" /> {target.kind}/{target.name}
                </LinkButton>
              )}
              {alertTargetUnsure(data.labels) && <span className="text-fg-neutral-muted" data-testid="alert-detail-no-object">{tr('alertInbox.noObject', NO_OBJECT)}</span>}
              {data.generator_url && <ExternalHttpLink url={data.generator_url}>{tr('investigations.link.source', 'Source query')}</ExternalHttpLink>}
              {data.alertmanager_url && <ExternalHttpLink url={data.alertmanager_url}>{tr('investigations.link.sender', 'Alert sender')}</ExternalHttpLink>}
              {dashboardLinkShown && (
                <LinkButton to={metricsHref(alertRange(data.starts_at, data.resolved_at, Date.now()), namespace, data.cluster)} className="inline-flex items-center gap-1" data-testid="alert-open-in-dashboards">
                  <ExternalLink className="w-3.5 h-3.5" /> {tr('alertInbox.openInDashboards', 'Open in dashboards')}
                </LinkButton>
              )}
            </div>

            {extraPanels.map(({ id: panelId, panel: Panel }) => (
              <Suspense key={panelId} fallback={null}><Panel alert={data} /></Suspense>
            ))}

            <section data-testid="alert-handling-section">
              <h3 className="mb-1 text-label-title text-fg-neutral-muted">{tr('alertInbox.section.handling', 'Handling')}</h3>
              <p className="mb-2 text-xs text-fg-neutral-subtle">{tr('alertInbox.handlingNote', 'Kept in Kubeast for your team; Alertmanager and the alert rule are not changed.')}</p>
              <div className="flex flex-wrap gap-2">
                <ActionButton loading={saving('acknowledged')} disabled={save.isPending} onClick={() => save.mutate({ alert: id, marks: { acknowledged: !data.acknowledged } })} data-testid="alert-ack" prefixIcon={<Check className="w-4 h-4" />}>
                  {data.acknowledged ? tr('alertInbox.action.unack', 'Undo acknowledge') : tr('alertInbox.action.ack', 'Acknowledge')}
                </ActionButton>
                <ActionButton loading={saving('assignee')} disabled={save.isPending} onClick={() => save.mutate({ alert: id, marks: { assignee: data.assignee ? '' : 'me' } })} data-testid="alert-assign" prefixIcon={<UserCheck className="w-4 h-4" />}>
                  {data.assignee ? tr('alertInbox.action.unassign', 'Unassign') : tr('alertInbox.action.assign', 'Assign to me')}
                </ActionButton>
                <ActionButton loading={saving('done')} disabled={save.isPending} onClick={() => save.mutate({ alert: id, marks: { done: !data.done } })} data-testid="alert-done">
                  {data.done ? tr('alertInbox.action.reopen', 'Reopen') : tr('alertInbox.action.done', 'Mark done')}
                </ActionButton>
                {engineSilence && data.source === 'engine' && !elsewhere && !!currentCluster && data.status !== 'resolved' && (
                  <ActionButton onClick={() => setEngineSilenceOpen(true)} data-testid="alert-engine-silence" prefixIcon={<BellOff className="w-4 h-4" />}>
                    {tr('alertInbox.action.silence', 'Silence')}
                  </ActionButton>
                )}
                {/* an Alertmanager silence says nothing to the engine: for its alert, only when Alertmanager holds it */}
                {silenceWith && !elsewhere && data.status !== 'resolved' && (data.source !== 'engine' || !!liveState) && (
                  <ActionButton onClick={() => setSilenceOpen(true)} data-testid="alert-silence" prefixIcon={<BellOff className="w-4 h-4" />}>
                    {data.source === 'engine' ? t('alertEngine.silences.inAlertmanager') : tr('alertInbox.action.silence', 'Silence')}
                  </ActionButton>
                )}
              </div>
              <div className="mt-2 grid gap-1 text-xs text-fg-neutral-muted">
                {data.acknowledged && <span>{tr('alertInbox.ackedBy', 'Acknowledged by {{who}} · {{when}}', { who: data.acked_by, when: formatTime(data.acked_at) })}</span>}
                {data.assignee && <span data-testid="alert-assignee">{tr('alertInbox.assignee', 'Assignee: {{who}}', { who: data.assignee })}</span>}
                {data.done && <span>{tr('alertInbox.doneBy', 'Done by {{who}} · {{when}}', { who: data.done_by, when: formatTime(data.done_at) })}</span>}
              </div>
              <Field className="mt-3" label={tr('alertInbox.note', 'Note')}>
                {(ids) => (
                  <Textarea
                    {...ids}
                    value={noteValue}
                    onChange={(e) => setNote(e.target.value)}
                    maxLength={2000}
                    rows={3}
                    className="w-full"
                    data-testid="alert-note"
                  />
                )}
              </Field>
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-fg-neutral-subtle">
                <span>{data.note_by ? tr('alertInbox.noteBy', 'Last written by {{who}} · {{when}}', { who: data.note_by, when: formatTime(data.note_at) }) : ''}</span>
                <ActionButton loading={saving('note')} disabled={save.isPending || note === null || note.trim() === data.note} onClick={() => save.mutate({ alert: id, marks: { note: noteValue } })} data-testid="alert-note-save">
                  {tr('alertInbox.action.saveNote', 'Save note')}
                </ActionButton>
              </div>
              {failed && (
                <Callout tone="critical" className="mt-2" data-testid="alert-save-error">
                  {failed.response?.status === 503
                    ? tr('alertInbox.auditUnavailable', 'Not saved: the audit log cannot take the record right now.')
                    : tr('alertInbox.saveFailed', 'Not saved: {{reason}}', { reason: failureText(failed) })}
                </Callout>
              )}
            </section>

            <section data-testid="alert-investigation-section">
              <Divider className="mb-4" />
              <h3 className="mb-2 text-label-title text-fg-neutral-muted">{tr('alertInbox.col.investigation', 'AI investigation')}</h3>
              {/* a row of one height and a note of two lines: the status, the buttons and the notes change in place
                  while an investigation is asked for, queued, runs and ends (no empty row for someone with neither) */}
              {(data.investigation || now.show) && <div className="flex h-8 flex-nowrap items-center gap-3 text-sm">
                {data.investigation && (
                  <>
                    <Badge tone={investigationTone[data.investigation.status]} className="min-w-[4.5rem] shrink-0 justify-center" data-testid="alert-investigation-status">
                      {tr(`investigations.status.${data.investigation.status}`, data.investigation.status)}
                    </Badge>
                    <ActionButton
                      size="small"
                      onClick={() => setReportOpen(true)}
                      disabled={data.investigation.status === 'queued' || data.investigation.status === 'running'}
                      className="shrink-0"
                      data-testid="alert-report"
                      prefixIcon={<FileSearch className="w-3.5 h-3.5" />}
                    >
                      {tr('investigations.open', 'Report')}
                    </ActionButton>
                  </>
                )}
                {now.show && (
                  <>
                    <ActionButton
                      variant="brandSolid"
                      size="small"
                      loading={start.isPending}
                      onClick={() => start.mutate(id)}
                      disabled={!now.enabled || start.isPending}
                      title={now.enabled ? undefined : now.note}
                      className="shrink-0"
                      data-testid="alert-investigate-now"
                      prefixIcon={<Bot className="w-3.5 h-3.5" />}
                    >
                      {tr('alertInbox.investigateNow.button', 'Investigate now')}
                    </ActionButton>
                    <span className={`min-w-0 text-xs ${start.isError ? 'break-words text-fg-critical-contrast' : 'truncate text-fg-neutral-muted'}`} title={nowNote || undefined} data-testid="alert-investigate-note">{nowNote}</span>
                  </>
                )}
              </div>}
              {/* two lines kept while it may be asked for and after it was: the note does not shrink as it changes */}
              <div className={`space-y-1 text-xs ${data.investigation || now.show ? 'mt-2' : ''} ${now.show || data.investigation?.requested_by ? 'min-h-8' : ''}`}>
                {earlier && <p className="text-fg-warning-contrast" data-testid="alert-investigation-earlier-firing">{earlier}</p>}
                {!data.investigation && (
                  <p className="text-fg-neutral-subtle">
                    {data.investigate_now?.automatic === false
                      ? tr('alertInbox.noInvestigationAutomaticOff', 'Not investigated: automatic investigations are off on this installation (features.alertInvestigation.automatic).')
                      : tr('alertInbox.noInvestigation', 'Not investigated (only firing alerts of the investigated severities are, within the hourly cap and token budget).')}
                  </p>
                )}
                {skip && <p className="text-fg-neutral" data-testid="alert-investigation-skip">{skip.text}</p>}
                {data.investigation?.requested_by && (
                  <p className="text-fg-neutral-muted" data-testid="alert-investigation-requested">
                    {tr('alertInbox.investigateNow.requestedBy', 'Asked for by {{who}} · {{when}}', { who: data.investigation.requested_by, when: formatTime(data.investigation.received_at) })}
                  </p>
                )}
              </div>
            </section>

            {data.past_investigations !== undefined && <PastInvestigations items={data.past_investigations} onOpen={setPastOpen} />}

            <AlertLabels labels={data.labels} annotations={data.annotations} />
          </div>
        )}
      </Dialog>
      {silenceOpen && data && silenceWith && !elsewhere && (
        <SilenceModal initial={silenceStart(data.labels, silenceWith.clusterLabel)} maxHours={silenceWith.maxHours} exporterPod={exporterPod(data.labels)} onClose={() => setSilenceOpen(false)} />
      )}
      {engineSilenceOpen && data && engineSilence && !elsewhere && (
        <SilenceWindow
          cluster={data.cluster}
          exporterPod={exporterPod(data.labels)}
          initial={Object.entries(silenceStart(data.labels, engineSilence.clusterLabel)).map(([name, value]) => matcherText({ name, value, isRegex: false, isEqual: true })).join('\n')}
          onClose={() => setEngineSilenceOpen(false)}
        />
      )}
      {reportOpen && data?.investigation && (
        <InvestigationReportModal id={data.investigation.id} load={() => api.getAlertInboxInvestigation(id)} onClose={() => setReportOpen(false)} />
      )}
      {pastOpen && (
        <InvestigationReportModal key={pastOpen} id={pastOpen} load={() => api.getAlertInboxInvestigation(id, pastOpen)} onClose={() => setPastOpen(null)} />
      )}
    </>
  )
}
