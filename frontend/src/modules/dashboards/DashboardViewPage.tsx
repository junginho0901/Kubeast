import { lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { ActionButton, LinkActionButton } from '@/components/ui/ActionButton'
import { LinkButton } from '@/components/ui/LinkButton'
import { Badge } from '@/components/ui/Badge'
import { PageHead } from '@/components/ui/PageHead'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { Field } from '@/components/ui/Field'
import { TextField } from '@/components/ui/TextField'
import { Callout } from '@/components/ui/Callout'
import { Tabs } from '@/components/ui/Tabs'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { keepPreviousData, notifyManager, useIsFetching, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { BellRing, ChevronDown, ChevronLeft, ChevronRight, LayoutGrid, Lock, Plus, ZoomOut } from '@/components/ui/icons'

import { api } from '@/services/api'
import { ConfirmContext } from '@/services/confirm'
import { Dialog } from '@/components/ui/Dialog'
import { useCluster } from '@/contexts/ClusterContext'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import DashboardLinks from './DashboardLinks'
import { linkLooksOf, panelLinksOf } from './linkLooks'
import { withView } from './panels/dataLinks'
import { headClass, nudgeClass } from './toolbarSizes'
import { useAIContext } from '@/hooks/useAIContext'
import { formatTime, useShownZone } from './zoneTime'
import { useAIState, useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { useModulesOn } from '@/modules/useModulesOn'
import { parsePermissions } from '@/utils/permissions'
import { usePermission } from '@/hooks/usePermission'
import { alertsTabs } from '@/utils/alertsTabs'
import { aiEnabled } from '@/utils/features'
import { openFloatingChatWith } from '@/utils/floatingChatDraft'
import './strings'
import { dashboardsApi } from './api'
import { changesDashboard, exportsOn, lockedOf, makesOn, mayOnlyView, type Grants } from './access'
import { unlockDashboard } from './unlock'
import { panelShownStore, type PanelShownStore } from './panelState'
import { NoticeContext, createNoticeStore, type NoticeStore } from './screenNotices'
import { dashboardLayer, type DashboardAbout } from './dashboardLayer'
import { linkedPanels } from './libraryPanels'
import { libraryVersions } from './libraryVariables'
import { saveAsCopy } from './provisioned'
import { unreadableLayer, unreadableState } from './screenLayers'
import ExportDialog from './ExportDialog'
import ViewMenu from './ViewMenu'
import PermissionsDialog from './PermissionsDialog'
import { wideningMessage } from './widening'
import AccessNotices from './AccessNotices'
import FitHeight from './FitHeight'
import { fitCells, fitKey, fitsContent, measuredRows } from './autoHeight'
import { GRID_GAP_PIXELS, isDrawn, KIOSK_MIN_REFRESH_SECONDS, type Dashboard, type DashboardEnvelope, type Panel, type ShowRule } from './model'
import { panelForPaste, readPanelClip, readStyle, styleOf, withStyle, writePanelClip, writeStyle } from './edit/panelClip'
import { variableNames } from './edit/structureEdit'
import StaleDraftNotice from './edit/StaleDraftNotice'
import { dataOf, extendProbes, planProbes, probesOn, type ProbeTarget } from './dataProbe'
import { useDataProbes } from './useDataProbes'
import { useProbeStoresOff } from './useProbeStoresOff'
import { useFilterLabels } from './useFilterLabels'
import { PLAIN_LOG_NAMES } from '@/utils/logNames'
import { MAX_MESSAGE, saveDashboard, type SaveOutcome } from './writes'
import { movedRange, shifted, zoomedOut } from './zoom'
import { ownExplainTime } from './timeCompare'
import { parseRangeClip, rangeClip, withPanelTime, zoomedIn, type PanelTimeOver } from './timeKeys'
import PanelTimeDialog from './PanelTimeDialog'
import { SERVICE_TEMPLATE_TAG } from './serviceDetail/serviceDetail'
import { fanCells, fanLabels, fanModeOf, fanParam, narrowTo } from './fanOut'
import { FieldSelect } from './edit/controls'
import type { PanelResult } from './panels/common'
import type { PanelActions } from './PanelMenu'
import { copyOf, blankPanel, panelForm, type PlaceForm } from './edit/draft'
import { editSections } from './edit/layoutEdit'
import { clearDraft, draftKey, handOverLiveDraft, loadDraft, saveDraft, sessionStore } from './edit/docHistory'
import { PLAYLIST_PARAM } from './playlistPlayer'
import { onSelectedCluster } from './exploreTarget'
import { annotationConfigOf, annotationStartOf, takesMarks } from './annotations'
import AnnotationLayerToggle from './AnnotationLayerToggle'
import GrafanaAnnotationSwitches from './GrafanaAnnotationSwitches'
import { annotationVariables, drawsGrafana, panelLeftLinesOut } from './grafanaAnnotations'
import { useGrafanaAnnotations } from './useGrafanaAnnotations'
import { useAnnotationLayers, useAnnotations, usePanelMarks } from './useAnnotations'
import { applyPanelTo, deletePanelFrom, duplicatePanelIn, newPlaceForm, placeFormOf } from './edit/docOps'
import { ServiceProblems } from './edit/fields'
import { delayMs, endedRangeEnd, kioskRaisedRefresh, kioskRefreshSays, kioskRefreshSeconds, marksLive, panelsLive, refreshedOnPress, refreshSeconds, rangeFromParams, refreshTicks, resolveSpecRange, validZone, offsetText } from './timeRange'
import { changedElsewhere, useChangedElsewhere } from './dashboardStale'
import { clusterOf, clustersOf, cutAllVariables, errorText, dropStale, movedBy, movedByConsole, resolveVariables, toScope, variableFocusCss, type ResolvedVariable } from './variableState'
import { MAX_CLUSTERS_PER_PANEL, refreshFloorSeconds, type PanelCluster } from './multiCluster'
import { dashboardQueries, isPanelReadKey, isRefreshKey, makeVariableFetcher, readLabelNames, searchVariableStore, type PanelContext } from './queries'
import { useTimeZone, zoneOrder } from '@/utils/timeZonePref'
import { withTrace } from './traces/traceParam'
import { ALL, interpolate, interpolateAddress, interpolateText, variableUsage, variablesNamedBy } from './variables'
import { carriedQuickEdit, carryQuickEdit, dropCarriedQuickEdit, quickEditBlock, quickEditOffered, rebasePatch, saveQuickEdit, type QuickPatch, type QuickSave } from './quickEdit'
import { legendOfPanelTo, legendsTo, quickOffered, quickValue, toggled, withQuick, type Quick, type QuickKey } from './quickView'
import { gridPlace, narrowRows, sectionsOf, utcOffsetSec, type Section } from './layout'
import { ADHOC_MAX, adhocExcluded, adhocFor, adhocReaches, layerFilters, parseUrlFilters, sendable, setFilter, VIEWER_FILTER_PARAM, type AdhocFilter } from './adhoc'
import { FILTER_KINDS, variableTargetsOf } from './panels/valueFilters'
import { adhocTargets, chainedNames } from './viewScope'
import type { Shortcut } from './shortcuts'
import { oneValue } from './pins'
import { asksData, autoStyle, blocksOf, chosenTab, copyName, drawnCells, readPanels, repeatValues, rowVerdictOf, type Over, sectionRepeats, sectionsToRead, showVerdict, tabVerdictOf, type ShowInput, type Verdict } from './structure'
import { usePageVisible } from './screenHooks'
import { failuresAfter } from './refreshState'
import VariablesBar from './VariablesBar'
import QuestionChips from './ai/QuestionChips'
import { questionScope } from './ai/questionScope'
import PanelFrame from './PanelFrame'
import { AlarmOnlyContext } from './alarmContext'
import ShortcutHelp from './ShortcutHelp'
import { useShortcuts } from './useShortcuts'
import { draftOffered, fixOffered } from './ai/draft/draft'
import { useViewAssistAccess } from './ai/useViewAssist'
import { AskNoteScope } from './ai/AskNote'
import { clearPicked, hasPicked, writeView, type ViewWrite } from './ai/viewParams'
import { analysisOffered, useAnalysisAccess } from './ai/analysis/useAnalysis'
import { withSharedQueries } from './sharedQuery'
import { withoutSources } from './panelSources'
import { lineAddress } from './panels/logLines'
import { VALUE_KINDS } from './panels/valueKinds'
import { clearSelectionParams, selectionKeyOf, setSelectionParam } from './panels/heatmapSelect'
import { panelNavSource } from './panels/valueNav'
import { screenInterval } from './interval'
import { useNavSources } from './panels/useNavSources'
import TimeRangePicker from './TimeRangePicker'
import { useRangeLabel } from './useRangeLabel'
import RefreshControls from './RefreshControls'
import NotesBar from './NotesBar'
import AlertLaneStrip from './AlertLaneStrip'
import { alertLaneOn } from './alertLane'
import { usePlaylistRun } from './usePlaylistRun'
import { exportPicture } from './export'
import { KIOSK_PARAM } from '@/utils/kiosk'
import { copyToOpens, explorePanel as sendExplore, inspectPanel, kioskHides, panelBox, pictureOffered, ruleSeedOf } from './viewWiring'
import type { RuleSeed } from './alerts/ruleDraft'
import { rangeLink } from './rangeLink'
import { CommonReasonProvider, ReadIssuesBar } from './readIssues'
import { unitsUsed } from './edit/unit/units'
import { personStorage } from '@/services/personStorage'
import { SnackbarNotice } from '@/components/ui/SnackbarNotice'
import { retryUnlessTimedOut } from '@/services/queryDefaults'

// the edit mode's parts load when the person presses Edit, not with the view
const LayoutEditor = lazy(() => import('./edit/LayoutEditor'))
const PanelEditor = lazy(() => import('./edit/PanelEditor'))
const ViewExplain = lazy(() => import('./ai/ViewAssist'))
const ViewActionsBar = lazy(() => import('./ai/ViewActionsBar'))
const StructureEditor = lazy(() => import('./edit/StructureEditor'))
const QuickEditDialog = lazy(() => import('./QuickEditDialog'))
const ServiceDetailPanel = lazy(() => import('./serviceDetail/ServiceDetailPanel'))
const StylePresets = lazy(() => import('./edit/StylePresets'))
const RuleDraftDialog = lazy(() => import('./alerts/RuleDraftDialog'))
const EngineRuleDraft = lazy(() => import('./alerts/EngineRuleDraft'))
const CopyToDashboardDialog = lazy(() => import('./edit/CopyToDashboardDialog'))

// The time range's step buttons (back, zoom out, forward), the pause button's look.
// Past this many panels a dashboard says it may be slow.
const MANY_PANELS = 40

type ExplainRead = Pick<PanelContext, 'filterLabels' | 'logStore' | 'traceStore'>

// One dashboard: its time range, refresh and variables in the address (from, to, refresh, var-<name>, as Grafana
// writes them, so a link opens it as it was), its panels on Grafana's grid, each read once it nears the screen. The
// refresh is at least 10 s, stops while the tab is hidden and asks again once it is shown.

export default function DashboardViewPage() {
  const { t } = useTranslation()
  const { id = '' } = useParams()
  const one = useQuery({ queryKey: ['dashboards', 'one', id], queryFn: () => dashboardsApi.get(id, true), retry: false, refetchOnWindowFocus: false })
  const failedStatus = (one.error as { response?: { status?: number } } | null)?.response?.status
  // the version an open edit was made on: a read behind it (a reconnect, a save elsewhere) does not take the screen
  const [held, setHeld] = useState<DashboardEnvelope | null>(null)
  // a refusal takes the dashboard down; any other failed read leaves what was read before
  // one that is gone, or no longer shared with the person (404), goes too unless an edit holds it
  const gone = failedStatus === 404
  const editingThis = held && held.dashboard.metadata.id === id ? held : undefined
  const shown = failedStatus === 403 ? undefined : editingThis ?? (gone ? undefined : one.data)
  // a dashboard that could not be read: the floating chat is told why (a read that is going on tells nothing)
  useAIContext(one.isError && !shown ? unreadableLayer('dashboard', id, unreadableState(failedStatus), errorText(one.error)) : null, [one.isError, one.error, failedStatus, id, !shown])
  if (!shown) {
    if (one.isPending) return <LoadingSection label={t('dashboards.view.loading')} testId="dashboard-loading" />
    return (
      <div className="flex flex-col gap-3" data-testid="dashboard-unreadable">
        <BackLink />
        <PlaylistGoesOn id={id} />
        <ResultSection
          tone="critical"
          title={failedStatus === 404 ? t('dashboards.error.notFound') : failedStatus === 403 ? t('dashboards.error.refused', { reason: errorText(one.error) }) : t('dashboards.error.failed', { reason: errorText(one.error) })}
          action={failedStatus !== 404 && failedStatus !== 403 ? <ActionButton onClick={() => void one.refetch()} data-testid="dashboard-read-retry">{t('dashboards.view.readRetry')}</ActionButton> : undefined}
        />
      </div>
    )
  }
  return <DashboardView key={`${id}:${shown.dashboard.metadata.version ?? 0}`} envelope={shown} latest={one.data} readFailed={one.isError ? errorText(one.error) : ''} gone={gone} onRetry={() => void one.refetch()} onHold={setHeld} />
}

// A playlist does not stop at a dashboard that cannot be read: its timer runs on this screen too.
function PlaylistGoesOn({ id }: { id: string }) {
  usePlaylistRun(id)
  return null
}

// The view's floating chat layer, a component of its own: a panel's read changing draws it again, not the panels.
function DashboardChatLayer({ store, about, notices }: { store: PanelShownStore; about: DashboardAbout; notices: NoticeStore }) {
  const panels = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot)
  const told = useSyncExternalStore(notices.subscribe, notices.snapshot, notices.snapshot)
  // the notes bar, links, alert lane and the like that show a failed read say it inside this layer
  const layer = useMemo(() => {
    const base = dashboardLayer(about, panels)
    return Object.keys(told).length > 0 ? { ...base, data: { ...base.data, notices: told } } : base
  }, [about, panels, told])
  useAIContext(layer, [layer])
  return null
}

function BackLink({ onLeave }: { onLeave?: () => void }) {
  const { t } = useTranslation()
  return (
    <LinkButton to="/dashboards" onClick={onLeave ? (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button > 0) return; e.preventDefault(); onLeave() } : undefined} size="xs" className="w-fit" data-testid="dashboard-back">
      {t('dashboards.view.back')}
    </LinkButton>
  )
}

// the view's fields (the time, var-*, tz and the rest): the address's own, or held in memory for a view drawn inside
// another screen, whose address is not the dashboard's
function useViewParams(embedded: boolean): ReturnType<typeof useSearchParams> {
  const inAddress = useSearchParams()
  const [held, setHeld] = useState(() => new URLSearchParams())
  const setMemory = useCallback<ReturnType<typeof useSearchParams>[1]>((next) => setHeld((before) => new URLSearchParams((typeof next === 'function' ? next(before) : next) as URLSearchParams)), [])
  return embedded ? [held, setMemory] : inAddress
}

// preview: an AI draft that is not saved (DashboardPreviewPage): drawn as the person, with nothing to change, save,
// export or look the history of. embedded (with preview): inside another screen, only the variables and the panels, with
// no refresh, and the other screen's address, shortcuts, shown time zone and floating-chat layer left as they are.
export function DashboardView({ envelope, preview = false, embedded = false, latest, readFailed = '', gone = false, onRetry, onHold }: {
  envelope: DashboardEnvelope
  preview?: boolean
  embedded?: boolean
  // the newest read (envelope is the one on screen), why the last read failed, and who holds the screen while editing
  latest?: DashboardEnvelope
  readFailed?: string
  gone?: boolean
  onRetry?: () => void
  onHold?: (envelope: DashboardEnvelope | null) => void
}) {
  const { t } = useTranslation()
  const [told, tell] = useState<{ message: string; testId: string } | null>(null)
  const queryClient = useQueryClient()
  const d = envelope.dashboard
  // the app's confirm window; a screen drawn outside the app's providers asks nothing and goes on with neither delete nor discard
  const confirm = useContext(ConfirmContext) ?? (() => Promise.resolve(false))
  // the edit mode: a draft of the document the panels and layout are changed in; nothing reaches the service before
  // the person presses Save (the editor's own save, which checks the document and writes it at the version read)
  // the unsaved draft is kept in the tab while it holds changes, so a move inside the app (the sidebar, Back, another
  // cluster, a session that ended) loses nothing: the dashboard opens in the edit mode with it again. A kiosk or a
  // playlist shows the saved dashboard and leaves the draft where it is.
  const viewDraft = draftKey(`view.${d.metadata.id}`)
  const here = useLocation().search
  const address = embedded ? '' : here
  const leftOver = () => (preview ? null : loadDraft<Dashboard>(sessionStore(), viewDraft, null, queryClient.getQueryData<{ id?: string }>(['me'])?.id))
  const [kept, setKept] = useState(() => {
    const q = new URLSearchParams(address)
    return q.has(KIOSK_PARAM) || q.has(PLAYLIST_PARAM) ? null : leftOver()
  })
  // a dashboard locked or no longer the person's to change since: the draft waits in the tab, not on screen
  const [heldBack] = useState(() => {
    const cached = queryClient.getQueryData<Grants>(['me'])
    return kept !== null && (lockedOf(d) || (!preview && !!envelope.provisioned) || ((!!cached || typeof envelope.can_edit === 'boolean') && !changesDashboard(cached, envelope, d.metadata.scope.cluster)))
  })
  const [draft, setDraft] = useState<Dashboard | null>(heldBack ? null : kept?.doc ?? null)
  // what an edit starts from: the changes left in the tab (a kiosk or a playlist did not show them), else the saved document
  const startFrom = () => {
    const left = leftOver()
    if (left) setKept(left)
    return left?.doc ?? copyOf(d)
  }
  const [keptMine, setKeptMine] = useState(false)
  const [notKept, setNotKept] = useState(false)
  const dropDraft = () => clearDraft(sessionStore(), viewDraft)
  const editing = draft !== null
  // another one saved this dashboard while the tab was away: said once, the page is not swapped under the person
  const changedOnReturn = useChangedElsewhere(preview ? '' : d.metadata.id ?? '', envelope)
  const changedByOther = changedOnReturn || (!!latest && changedElsewhere(envelope, latest))
  const spec = draft ? draft.spec : d.spec
  const dirty = useMemo(() => draft !== null && JSON.stringify(draft) !== JSON.stringify(d), [draft, d])
  const [panelEdit, setPanelEdit] = useState<{ key: string | null; panel: Panel; place: PlaceForm; fix?: boolean; suggest?: boolean } | null>(null)
  const [saving, setSaving] = useState(false)
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<SaveOutcome | null>(null)
  const [message, setMessage] = useState('')
  const [params, setParams] = useViewParams(embedded)
  const { currentCluster } = useCluster()
  const clusters = useClusterList()
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  // a grant limited to namespaces changes and exports no dashboard (dashboards-service refuses both)
  // a locked dashboard (spec.ext.editable false) offers no change: only the unlock, to whoever may change it
  const locked = lockedOf(d)
  // a dashboard kept from files is changed in its file: here it is read, annotated and copied. Notes are no change of it.
  const provisioned = preview ? undefined : envelope.provisioned
  const changes = changesDashboard(me.data, envelope, d.metadata.scope.cluster)
  const mayNote = !preview && changes && !locked
  const mayWrite = mayNote && !provisioned
  const mayUnlock = !preview && locked && !provisioned && changes
  // a copy of their own, for one kept from files or one that is "view only" for this person
  const viewOnly = !preview && mayOnlyView(me.data, envelope, d.metadata.scope.cluster)
  // what the full editor holds in this tab for it: the view shows none of it, so it says so
  const editorDraft = viewOnly ? loadDraft<Dashboard>(sessionStore(), draftKey(d.metadata.id), null, me.data?.id) : null
  const mayCopy = (!!provisioned || viewOnly) && makesOn(me.data, d.metadata.scope.cluster)
  // a save the service refused because "view only" was turned on meanwhile: the draft stays and can be copied
  const [refusedViewOnly, setRefusedViewOnly] = useState(false)
  // the edit address sent the person here
  const arrived = useLocation()
  const [sentBack] = useState(() => !!(arrived.state as { viewOnly?: boolean } | null)?.viewOnly)
  const [lockNote, setLockNote] = useState('')
  const [permissionsOpen, setPermissionsOpen] = useState(false)
  // the service says who gives it and whether others see it; only its owner shares a hidden one again
  const manages = !preview && envelope.can_manage === true
  const hidden = !preview && envelope.hidden_from_others === true
  const sharesAgain = hidden && !!me.data?.id && envelope.owner_user_id === me.data.id && mayWrite
  const shareAgain = async () => {
    const message = await wideningMessage(t, d, d.metadata.scope.cluster || '*')
    if (!(await confirm({ title: t('dashboards.folders.widenTitle'), message, confirmLabel: t('dashboards.folders.shareAgain'), danger: true }))) return
    setBusy(true)
    setLockNote('')
    const out = await saveDashboard(dashboardsApi, { id: d.metadata.id, dashboard: d, visibility: 'shared', confirmWiden: true })
    setBusy(false)
    if (out.kind === 'saved') await queryClient.invalidateQueries({ queryKey: ['dashboards'] })
    else setLockNote(t('dashboards.folders.shareFailed', { reason: out.kind === 'invalid' ? out.problems.map((p) => `${p.path}: ${p.message}`).join('; ') : out.reason }))
  }
  const unlock = async () => {
    if (!(await confirm({ title: t('dashboards.view.unlock', 'Unlock'), message: t('dashboards.view.unlockConfirm', 'Unlock this dashboard for editing?'), confirmLabel: t('dashboards.view.unlock', 'Unlock') }))) return
    setBusy(true)
    const result = await unlockDashboard(dashboardsApi, d)
    setBusy(false)
    if (result.ok) {
      setLockNote('')
      await queryClient.invalidateQueries({ queryKey: ['dashboards'] })
    } else if (result.viewOnly) {
      setLockNote(t('dashboards.viewOnly.ask'))
      void queryClient.invalidateQueries({ queryKey: ['dashboards', 'one', d.metadata.id] })
    } else setLockNote(result.locked ? t('dashboards.view.lockedRefused', 'The dashboard is locked. Unlock it first.') : result.reason)
  }
  const navigate = useNavigate()
  const copy = async () => {
    setBusy(true)
    setLockNote('')
    // changes left in the tab before the files took the dashboard over go into the copy
    const out = await saveAsCopy(dashboardsApi, draft ?? kept?.doc ?? d)
    setBusy(false)
    if (out.kind === 'saved') {
      dropDraft()
      await queryClient.invalidateQueries({ queryKey: ['dashboards'] })
      navigate(`/dashboards/${encodeURIComponent(out.envelope.dashboard.metadata.id ?? '')}`)
    } else setLockNote(t('dashboards.provisioning.copyFailed', { reason: out.kind === 'invalid' ? out.problems.map((p) => `${p.path}: ${p.message}`).join('; ') : out.reason }))
  }
  const mayExport = !preview && exportsOn(me.data, d.metadata.scope.cluster)
  // the panel menu's "ask the AI" only where the floating chat is drawn
  const clusterFeatures = useClusterFeatures().data
  const aiOn = aiEnabled(clusterFeatures)
  // the Alerts entry's own condition, so "g a" goes only where the menu would; this module's Rules tab is one of its tabs
  const { has: hasPermission, clusterNamespaces, namespacesOn } = usePermission()
  const alertsOn = alertsTabs({ features: clusterFeatures, clusterId: currentCluster, has: hasPermission, clusterNamespaces, moduleTabs: 1 }).any
  // an empty dashboard offers the editor's "make it with the AI" box where the person may use it
  const aiState = useAIState()
  const modulesOn = useModulesOn()
  const [exporting, setExporting] = useState(false)
  const shown = usePageVisible()
  const range = rangeFromParams(params, spec.time)
  const refresh = embedded ? '' : params.has('refresh') ? params.get('refresh') ?? '' : spec.refresh ?? ''
  // the time zone the viewer chose in the time picker (?tz=), else the dashboard's own
  // (the address first, then the dashboard's own, then the viewer's own zone from the Account page, else the browser's)
  const askedZone = params.get('tz') ?? spec.timezone ?? ''
  const zoneKnown = validZone(askedZone)
  const myZone = useTimeZone()
  const timezone = zoneOrder({ asked: params.get('tz'), dashboard: spec.timezone, mine: myZone, valid: validZone })
  useShownZone(timezone, embedded)
  const rangeLabel = useRangeLabel(timezone)
  // the alarm-only view (?alarms=1): panels not past their first threshold step are drawn dim; nothing is read for it
  const alarmOnly = params.get('alarms') === '1'
  const toggleAlarms = () => setParams((before) => {
    const next = new URLSearchParams(before)
    if (alarmOnly) next.delete('alarms')
    else next.set('alarms', '1')
    return next
  }, { replace: true })
  // the viewer's pause: no tick while it is on, a press on Refresh still reads (nothing of it is saved)
  const [paused, setPaused] = useState(false)
  // the rows each panel that fits its height measured from its drawing, by cell key (autoHeight.ts)
  const [fitRows, setFitRows] = useState<Record<string, number>>({})
  const onFitRows = useCallback((key: string, rows: number | undefined) => setFitRows((prev) => {
    if (rows === undefined) {
      if (!(key in prev)) return prev
      const { [key]: _gone, ...rest } = prev
      return rest
    }
    return prev[key] === rows ? prev : { ...prev, [key]: rows }
  }), [])
  const [nowMs, setNowMs] = useState(() => Date.now())
  // the presses of Refresh: the panels take a pressed range at once, not after the spread of an automatic refresh's tick
  const [pressed, setPressed] = useState(0)
  // the week start and the fiscal year the range's roundings read, and the now delay a range ends behind now
  const timeOpts = useMemo(() => ({ weekStart: spec.weekStart, fiscalYearStartMonth: spec.fiscalYearStartMonth }), [spec.weekStart, spec.fiscalYearStartMonth])
  const nowDelay = delayMs(spec.nowDelay)
  const resolved = useMemo(() => resolveSpecRange(range, nowMs, timezone, { ...timeOpts, nowDelay: spec.nowDelay }), [range.from, range.to, nowMs, spec.nowDelay, timezone, timeOpts]) // eslint-disable-line react-hooks/exhaustive-deps
  // Auto takes its interval from the length of the range
  const spanMs = resolved ? resolved.toMs - resolved.fromMs : 0
  // a kiosk in the address leaves out the head and the way back, and refreshes no faster than the kiosk's floor
  const kiosk = kioskHides(params.toString(), editing)
  const askedRefreshSecs = kiosk ? kioskRefreshSeconds(refresh, spanMs) : refreshSeconds(refresh, spanMs)
  // over several clusters each refresh is that many times the reads: it runs no faster than a person's reads a minute
  // allow, counted from the panels' reads on the screen
  const perMinute = clusterFeatures?.multiCluster?.perPersonPerMinute
  useEffect(() => dashboardQueries.setPerMinute(perMinute ?? 0), [perMinute])
  const [severalClustersRead, setSeveralClustersRead] = useState(false)
  const [panelReads, setPanelReads] = useState(0)
  const floorSecs = severalClustersRead ? refreshFloorSeconds(panelReads, perMinute) : 0
  const refreshSecs = askedRefreshSecs > 0 ? Math.max(askedRefreshSecs, floorSecs) : 0
  useEffect(() => {
    if (!severalClustersRead) return
    const cache = queryClient.getQueryCache()
    // a count of none (a hidden tab, between two reads) keeps the last one
    const count = () => setPanelReads((before) => cache.findAll({ type: 'active', predicate: (q) => isPanelReadKey(q.queryKey) }).length || before)
    count()
    return cache.subscribe(notifyManager.batchCalls(count))
  }, [severalClustersRead, queryClient])
  const kioskSays = kioskRefreshSays(kiosk && kioskRaisedRefresh(refresh, spanMs), refresh, refreshSecs, !!resolved?.relative)

  // the refresh: a tick every refreshSecs while the tab is shown, the view is not paused and the range names now; a
  // tab shown again after a tick was due asks at once
  useEffect(() => {
    if (!refreshTicks({ refreshSecs, shown, paused, relative: !!resolved?.relative })) return
    if (Date.now() - nowMs >= refreshSecs * 1000) setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), refreshSecs * 1000)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nowMs is what the tick sets
  }, [refreshSecs, shown, paused, resolved?.relative])

  const selections = useMemo(() => {
    const out: Record<string, string[]> = {}
    for (const key of new Set(params.keys())) if (key.startsWith('var-')) out[key.slice(4)] = params.getAll(key)
    return out
  }, [params])
  const variables = spec.variables ?? []
  const byTime = variables.some((v) => v.refresh === 'timeRange')
  // a library variable is changed without the dashboard's version moving: the variables are read again at its new one.
  // An unsaved draft has no id or version to be told by, so its own variables stand in the key
  const versions = d.metadata.id ? libraryVersions(variables) : [variables, (spec.layout.rows ?? []).map((r) => r.variables)]
  const varRange = resolved && byTime ? [Math.floor(resolved.fromMs / 60_000), Math.floor(resolved.toMs / 60_000)] : [range.from, range.to]
  const clusterRows = useMemo(() => (clusters.data ?? []).map((c) => ({ id: c.id, name: c.display_name || c.id })), [clusters.data])
  const builtIns = useMemo(() => ({ __dashboard: d.metadata.title, __user: me.data?.email || me.data?.name || '' }), [d.metadata.title, me.data])
  const fetcher = useMemo(() => makeVariableFetcher((key, read) => queryClient.fetchQuery({ queryKey: key, queryFn: read, staleTime: 60_000, retry: retryUnlessTimedOut(1) })), [queryClient])
  const maxClusters = clusterFeatures?.multiCluster?.maxClustersPerPanel ?? MAX_CLUSTERS_PER_PANEL
  // what the address still held under a variable when one above it was changed: its going is that change's, not said
  const left = useRef<Record<string, string[]>>({})
  const varContext = () => ({
    maxClusters, left: left.current,
    fromMs: resolved?.fromMs ?? nowMs - 3_600_000, toMs: resolved?.toMs ?? nowMs, clusters: clusterRows,
    scopeCluster: d.metadata.scope.cluster, selectedCluster: currentCluster, selections, builtIns,
  })
  // the console's own cluster switch moves lists too: written before the read below is keyed
  const consoleWas = useRef(currentCluster)
  if (consoleWas.current !== currentCluster) {
    const all = [...variables, ...(spec.layout.rows ?? []).flatMap((r) => r.variables ?? [])]
    if (consoleWas.current) for (const name of movedByConsole(all, selections, clusterRows, d.metadata.scope.cluster)) left.current[name] = selections[name] ?? []
    consoleWas.current = currentCluster
  }
  const vars = useQuery({
    queryKey: ['dashboards', 'variables', d.metadata.id, d.metadata.version, versions, selections, varRange, clusterRows, currentCluster, builtIns, maxClusters, { ...left.current }],
    queryFn: () => resolveVariables(variables, varContext(), fetcher),
    enabled: !!resolved && (clusters.isFetched || d.metadata.scope.cluster !== '*'),
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: Infinity,
  })
  const resolvedVars: ResolvedVariable[] = useMemo(() => vars.data ?? [], [vars.data])

  const setParam = useCallback((change: (p: URLSearchParams) => void) => {
    setParams((before) => {
      const next = new URLSearchParams(before)
      change(next)
      return next
    }, { replace: true })
  }, [setParams])

  // a value the person picks is one step of the browser's history, so Back undoes it; what the page writes itself replaces
  const movesOf = (name: string) => movedBy([...variables, ...(spec.layout.rows ?? []).flatMap((r) => r.variables ?? [])], name)
  // what the variables below the changed ones hold is left over from before; the ones written are not
  const leftBehind = (names: string[]) => {
    for (const name of names) for (const below of movesOf(name)) left.current[below] = selections[below] ?? []
    for (const name of names) delete left.current[name]
  }
  const chooseVariable = (name: string, values: string[]) => {
    leftBehind([name])
    setParams((before) => {
      const next = new URLSearchParams(before)
      writeView(next, { variables: { [name]: values } })
      return next
    })
  }

  // Refresh asks again whatever the range: the panels on screen and the variables (a range that names now moves too)
  const refreshNow = () => {
    setNowMs(Date.now())
    setPressed((n) => n + 1)
    void queryClient.invalidateQueries({ queryKey: ['dashboards'], predicate: (q) => isRefreshKey(q.queryKey) || refreshedOnPress(q.queryKey) })
  }

  // Refresh while the panels' reads are on their way cancels all of them: each goes back to the answer it had
  const readsOnTheirWay = useIsFetching({ predicate: (q) => isPanelReadKey(q.queryKey) }) > 0
  const cancelReads = () => { void queryClient.cancelQueries({ predicate: (q) => isPanelReadKey(q.queryKey) }) }
  // the refresh dot: when the reads of the panels on screen have settled, one failed read among them is one more refresh in a
  // row that failed (counted once per refresh tick or press, however many reads settle after it). Nothing is set before a first
  // read has settled, so a dashboard with no panel read draws no dot.
  const [readOutcome, setReadOutcome] = useState<{ failures?: number; updatedAtMs?: number }>({})
  const countedAt = useRef<number | null>(null)
  useEffect(() => {
    if (readsOnTheirWay) return
    const shownReads = queryClient.getQueryCache().findAll({ predicate: (q) => isPanelReadKey(q.queryKey) && q.getObserversCount() > 0 && q.state.status !== 'pending' })
    if (shownReads.length === 0) return
    const anyFailed = shownReads.some((q) => q.state.status === 'error')
    if (anyFailed && countedAt.current === nowMs) return
    countedAt.current = anyFailed ? nowMs : null
    setReadOutcome((o) => ({ failures: failuresAfter(o.failures ?? 0, anyFailed), updatedAtMs: anyFailed ? o.updatedAtMs : Date.now() }))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nowMs is read at the moment the reads settle, not a reason to run
  }, [readsOnTheirWay, queryClient])

  const cluster = clusterOf(resolvedVars, { scopeCluster: d.metadata.scope.cluster, selectedCluster: currentCluster })
  // a `*` dashboard's cluster variable with several values: every panel query is asked of each
  const asked = useMemo(() => clustersOf(resolvedVars, { scopeCluster: d.metadata.scope.cluster, selectedCluster: currentCluster, maxClusters }), [resolvedVars, d.metadata.scope.cluster, currentCluster, maxClusters])
  const clusterVariable = resolvedVars.find((v) => v.kind === 'cluster')?.name
  const severalClusters: PanelCluster[] | undefined = asked.ids.length > 1
    ? asked.ids.map((id) => ({ id, name: clusterRows.find((c) => c.id === id)?.name ?? id, ...(namespacesOn(id)?.length && d.metadata.scope.namespaces?.length ? { namespaces: d.metadata.scope.namespaces } : {}) }))
    : undefined
  useEffect(() => setSeveralClustersRead(asked.ids.length > 1), [asked.ids.length])
  // an ad hoc variable's boxes suggest label names and values of the cluster's metrics store (read when a box is focused; the fetcher keeps a read a minute)
  const suggest = (r: { fn: 'label_names' | 'label_values'; label?: string }, source?: string): Promise<{ values: string[]; truncated?: boolean }> => fetcher({ fn: r.fn, expr: '', label: r.label, store: 'prometheus', source, cluster, fromMs: resolved?.fromMs ?? nowMs - 3_600_000, toMs: resolved?.toMs ?? nowMs }).then((x) => (Array.isArray(x) ? { values: x } : x))
  // a cut variable's list is looked through in the store only when a person types (variableSearch.ts), and a group-by pick reads the label names when it opens
  const searchRange = { fromMs: resolved?.fromMs ?? nowMs - 3_600_000, toMs: resolved?.toMs ?? nowMs }
  // what an answer depends on, so a remembered one is not shown for another namespace, cluster, query or range (to the minute)
  const minutes = `${Math.floor(searchRange.fromMs / 60_000)}-${Math.floor(searchRange.toMs / 60_000)}`
  const searchOf = (v: ResolvedVariable) => (v.search ? { key: JSON.stringify([v.name, v.search, minutes]), run: (text: string, signal: AbortSignal) => searchVariableStore(v.search as NonNullable<ResolvedVariable['search']>, text, searchRange, signal) } : undefined)
  const labelsOf = (source?: string) => ({ key: JSON.stringify([cluster, source ?? '', minutes]), run: (signal: AbortSignal) => readLabelNames(cluster, searchRange, signal, source) })
  // the address holds a variable's value or the viewer's own filters: one press takes them out (one history entry, the range, tab and large panel stay)
  const picked = hasPicked(params)
  const resetPicked = () => setParams((before) => {
    const next = new URLSearchParams(before)
    clearPicked(next)
    return next
  })
  const viewAi = useViewAssistAccess(cluster, d.metadata.scope.cluster, envelope)
  // a person whose grant on this cluster is limited to namespaces reads the dashboard's own namespaces (scope.namespaces) of it; anyone else's reads carry nothing of it
  const scopeNamespaces = namespacesOn(cluster)?.length && d.metadata.scope.namespaces?.length ? d.metadata.scope.namespaces : undefined
  // a playlist in the address moves the view to the next dashboard by its interval, not while the view is being edited
  usePlaylistRun(d.metadata.id ?? '', editing || preview)
  const [ruleDraft, setRuleDraft] = useState<{ seed: RuleSeed; cluster: string } | null>(null)
  const [copyTo, setCopyTo] = useState<string | null>(null)
  const blocksBox = useRef<HTMLDivElement>(null)
  const [explainOf, setExplainOf] = useState<string | null>(null)
  // the queries of that panel the viewer reads from the default store on this screen
  const explainFromDefault = useRef<readonly string[]>([])
  const explainRead = useRef<ExplainRead | undefined>(undefined)
  // the panel menu's analyses: the AI on and the analysis and read grants held on this dashboard's cluster
  const analysisAllowed = useAnalysisAccess(cluster)
  // an exemplar opens its trace in the trace view (?trace=, one history entry) on the cluster the panel reads: the address
  // names that cluster (?traceCluster=) when it is not the one chosen in the console
  const sameCluster = onSelectedCluster(cluster, currentCluster)
  // (the trace view is over the whole console: from inside another screen it opens on that screen's own address)
  const [, setAddress] = useSearchParams()
  const setTraceIn = embedded ? setAddress : setParams
  const openTrace = useCallback((traceId: string) => setTraceIn((before) => new URLSearchParams(withTrace(before.toString(), traceId, sameCluster ? undefined : cluster))), [setTraceIn, sameCluster, cluster])
  // the panel menu's Explore reads the console's cluster too: a panel of another cluster says so instead of running its query there
  // (inside another screen it would leave that screen, and an unsaved draft with it)
  const exploreBlocked = embedded ? t('dashboards.ai.draft.exploreLeaves') : sameCluster ? undefined : t('dashboards.panel.exploreOtherCluster', { selected: currentCluster || '-', cluster: cluster || '-' })
  // where a value's menu may lead: the stores of the console's cluster the person may read and its Metrics screen (a panel of another cluster gets none)
  const navSources = useNavSources(sameCluster, cluster)
  // the annotations: one timeline read for the dashboard when it asks for them, has a panel that takes marks and reads the selected cluster
  const annotationConfig = useMemo(() => annotationConfigOf(spec), [spec])
  const hasSeries = useMemo(() => Object.values(spec.panels ?? {}).some(takesMarks), [spec.panels])
  const liveMarks = marksLive(refreshSecs, paused, !!resolved?.relative, resolved?.toMs ?? 0, nowMs, range.to)
  const endedAt = endedRangeEnd(!!resolved?.relative, range.to, resolved?.toMs ?? 0, nowMs)
  const { marks: annotationMarks, unread: marksUnread, cut: marksCut } = useAnnotations(annotationConfig, hasSeries && sameCluster && !editing && !embedded, resolved?.fromMs ?? 0, resolved?.toMs ?? 0, nowMs, cluster, d.metadata.id ?? '', liveMarks, endedAt)
  const annotationStart = useMemo(() => annotationStartOf(spec), [spec])
  const annotationLayers = useAnnotationLayers(annotationStart.off)
  const titleScope = useMemo(() => ({ variables: toScope(resolvedVars), fromMs: resolved?.fromMs ?? 0, toMs: resolved?.toMs ?? 0, interval: '', intervalMs: 0, builtIns, ...(resolved?.relative ? { range: { from: range.from, to: range.to } } : {}) }), [resolvedVars, resolved?.fromMs, resolved?.toMs, resolved?.relative, range.from, range.to, builtIns])
  const write = useCallback((text: string) => interpolate(text, titleScope, true).text, [titleScope])
  const writeAddress = useCallback((text: string) => interpolateAddress(text, titleScope), [titleScope])
  const writeText = useCallback((text: string) => interpolateText(text, titleScope), [titleScope])
  const sections = useMemo(() => sectionsOf(spec.layout), [spec.layout])
  const [folded, setFolded] = useState<Record<number, boolean>>(() => Object.fromEntries(sections.filter((s) => s.row).map((s) => [s.index, !!s.row?.collapsed])))
  const panelCount = Object.keys(spec.panels ?? {}).length
  // the panels' text is searched again when the panels or the variables' names change, not at each value chosen
  const namesKey = useMemo(() => resolvedVars.map((v) => v.name).join('\n'), [resolvedVars])
  const variableUsed = useMemo(() => variableUsage(spec.panels ?? {}, namesKey ? namesKey.split('\n') : []), [spec.panels, namesKey])
  // a quick toggle (legend, stacking, axis, tooltip) and the ad hoc filters left off a panel are the viewer's own, kept nowhere
  const [quick, setQuick] = useState<Record<string, Quick>>({})
  // the panel's own relative time and shift set from its menu, also the viewer's own (Time settings), and the panel its window is for
  const [timeOver, setTimeOver] = useState<Record<string, PanelTimeOver>>({})
  const [timeOf, setTimeOf] = useState<string | null>(null)
  const [adhocOff, setAdhocOff] = useState<Record<string, boolean>>({})
  // the variable the pointer or the keyboard is on: the panels outside its reach dim
  const [focusVar, setFocusVar] = useState<string | null>(null)
  // the quick edit's window (the panel it is for) and the panel as its fields would draw it, which only that one panel is drawn with
  // a conflict that was read again at the newer version comes back here with what the person had typed (quickEdit.ts carries it)
  const [carriedEdit] = useState(() => {
    const c = carriedQuickEdit(d.metadata.id ?? '', d.metadata.version ?? 0)
    const panel = c ? d.spec.panels[c.name] : undefined
    return c && panel ? { name: c.name, ...rebasePatch(c.base, c.patch, panelForm(panel)) } : null
  })
  const [quickEditOf, setQuickEditOf] = useState<string | null>(carriedEdit && d.spec.panels[carriedEdit.name] ? carriedEdit.name : null)
  useEffect(() => { dropCarriedQuickEdit() }, [])
  const [noteTyped, setNoteTyped] = useState(false)
  const holding = draft !== null || quickEditOf !== null || ruleDraft !== null || noteTyped
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the envelope is the one on screen when the edit began
  useEffect(() => { onHold?.(holding ? envelope : null) }, [holding])
  const [qePreview, setQePreview] = useState<{ name: string; panel: Panel } | null>(null)
  const previewQuickEdit = useCallback((panel: Panel | null) => setQePreview((cur) => (panel && quickEditOf ? { name: quickEditOf, panel } : cur === null ? cur : null)), [quickEditOf])
  // the panel into the dashboard through the dashboard's own save, at the version read, never over a newer one
  const saveQuickEditOf = async (name: string, panel: Panel): Promise<QuickSave> => {
    const out = await saveQuickEdit(dashboardsApi, { id: d.metadata.id, dashboard: d, name, panel, visibility: envelope.visibility, libraryWords: t('dashboards.quick.edit.library') })
    if (out.kind === 'saved') {
      // the person's own save: the new version takes the screen as it is read, not after every other read
      onHold?.(null)
      await queryClient.invalidateQueries({ queryKey: ['dashboards'] })
    } else if (out.kind === 'refused' && out.viewOnly) {
      // what was typed becomes the view's unsaved draft, which can be saved as a copy
      setDraft({ ...d, spec: { ...d.spec, panels: { ...d.spec.panels, [name]: panel } } })
      setQuickEditOf(null)
      keepRefused()
    }
    return out
  }
  const keepRefused = () => {
    setRefusedViewOnly(true)
    void queryClient.invalidateQueries({ queryKey: ['dashboards', 'one', d.metadata.id] })
  }
  // read again at the newer version, with what was typed kept (laid over the newer panel) or dropped
  const readQuickEditAgain = (name: string, patch: QuickPatch | null) => {
    if (patch && d.spec.panels[name]) carryQuickEdit(d.metadata.id ?? '', name, patch, panelForm(d.spec.panels[name]), d.metadata.version ?? 0)
    setQuickEditOf(null)
    void queryClient.invalidateQueries({ queryKey: ['dashboards', 'one', d.metadata.id] })
  }
  // the panels each variable reaches: the ones that name it, and for an ad hoc filter variable the ones its filters are written into
  const variableScope = useMemo(() => {
    const scope = Object.fromEntries(Object.entries(variableUsed).map(([name, titles]) => [name, titles.map(write)]))
    const adhocPanels = adhocTargets(spec.panels ?? {}, adhocOff).map((k) => write(String(spec.panels[k].title || k)))
    for (const v of resolvedVars) if (v.kind === 'adhoc') scope[v.name] = adhocPanels
    return scope
  }, [variableUsed, write, resolvedVars, spec.panels, adhocOff])
  // the variables another variable's definition or an annotation is built on: not folded away as unused
  const chained = useMemo(() => {
    const rows = (spec.layout.rows ?? []).flatMap((r) => r.variables ?? [])
    const names = namesKey.split('\n')
    return [...chainedNames(names, spec.variables ?? [], rows), ...annotationVariables(spec, names.filter(Boolean))]
  },[namesKey, spec])
  // what each panel's header counts as filters taken: the variables its text names (a constant is no filter), then the ad hoc filters sent to it
  const filterNames = useMemo(() => resolvedVars.filter((v) => v.kind !== 'constant' && v.kind !== 'adhoc').map((v) => v.name), [resolvedVars])
  const panelNames = useMemo(() => Object.fromEntries(Object.entries(spec.panels ?? {}).map(([k, p]) => [k, variablesNamedBy(p.queries ?? [], filterNames)])), [spec.panels, filterNames])
  const focusCss = useMemo(() => {
    if (!focusVar) return ''
    const adhoc = resolvedVars.some((v) => v.kind === 'adhoc' && v.name === focusVar) ? new Set(adhocTargets(spec.panels ?? {}, adhocOff)) : null
    return variableFocusCss(Object.keys(spec.panels ?? {}).filter((k) => (adhoc ? adhoc.has(k) : (panelNames[k] ?? []).includes(focusVar))))
  }, [focusVar, resolvedVars, spec.panels, adhocOff, panelNames])
  const syncKey = spec.cursorSync && spec.cursorSync !== 'none' ? `dash-${d.metadata.id}` : undefined

  const rangeKey = `${range.from}|${range.to}`

  const queryScope = useMemo(() => ({ variables: toScope(resolvedVars, true), fromMs: resolved?.fromMs ?? 0, toMs: resolved?.toMs ?? 0, builtIns }), [resolvedVars, resolved?.fromMs, resolved?.toMs, builtIns])
  // the viewer's ad hoc filters, as many as are sent (adhoc.ts); one that fails its check is said in the variables bar
  // the filters a viewer put on from a value's menu where the dashboard has no ad hoc variable are in the address only (filter=key|op|value), never in the dashboard
  // an address of someone else's is read to the most a dashboard sends; the rest is counted and said in the variables bar
  const viewerAll = useMemo(() => parseUrlFilters(params.getAll(VIEWER_FILTER_PARAM)), [params])
  const viewerFilters = useMemo(() => viewerAll.slice(0, ADHOC_MAX), [viewerAll])
  const viewerOver = viewerAll.length - viewerFilters.length
  // a hidden ad hoc variable (hide 2) has no chips to take a filter off from: the viewer's own filters in the address carry them then
  const adhocVariable = resolvedVars.find((v) => v.kind === 'adhoc' && v.hide !== 2)
  // the ad hoc variable's filters without the base ones: what a write puts back into the address
  const givenOf = (v: ResolvedVariable): AdhocFilter[] => v.given ?? v.filters ?? []
  const baseOf = (v: ResolvedVariable): AdhocFilter[] => (v.filters ?? []).slice(0, (v.filters ?? []).length - givenOf(v).length)
  // the filters the value menu cannot change: the target's base ones and every filter of the other (hidden) ad hoc variables
  const menuBase = [...resolvedVars.filter((v) => v.kind === 'adhoc' && v !== adhocVariable).flatMap((v) => v.filters ?? []), ...(adhocVariable ? baseOf(adhocVariable) : [])]
  const adhoc = useMemo(() => sendable([...resolvedVars.flatMap((v) => v.filters ?? []), ...viewerFilters]).ok, [resolvedVars, viewerFilters])
  const writeViewerFilters = (next: AdhocFilter[]) => setParam((p) => writeView(p, { filters: next }))
  // a value menu turns a filter on or off here: into the dashboard's ad hoc variable when it has one (its address entry), else into the viewer's own
  const changeFilter = (f: AdhocFilter, on: boolean) => {
    if (adhocVariable) {
      const next = setFilter(givenOf(adhocVariable), f, on, menuBase)
      if (next) setParam((p) => writeView(p, { filters: next }, adhocVariable.name))
      return
    }
    const next = setFilter(viewerFilters, f, on, menuBase)
    if (next) writeViewerFilters(next)
  }
  // the AI help's write (an answer, or its undo): the filters and the variables it sets, in the one navigation of one setParam
  const viewTargets = useMemo(() => variableTargetsOf(spec.variables ?? [], resolvedVars), [spec.variables, resolvedVars])
  const applyView = (write: ViewWrite) => {
    leftBehind(Object.keys(write.variables ?? {}))
    setParam((p) => writeView(p, write, adhocVariable?.name))
  }
  // what show rules are judged on, and the values a repeat draws
  const showInput = useMemo<ShowInput>(() => ({
    variables: resolvedVars.map((v) => ({ name: v.name, value: v.value, options: v.options.filter((o) => o.value !== ALL).map((o) => o.value) })),
    rangeMs: resolved ? resolved.toMs - resolved.fromMs : null,
  }), [resolvedVars, resolved])
  const valuesOf = useCallback((name: string): string[] => {
    const v = resolvedVars.find((x) => x.name === name)
    if (!v) return []
    const values = v.value.includes(ALL) ? v.options.filter((o) => o.value !== ALL).map((o) => o.value) : v.value
    // a repeat over the clusters draws those that are read, not the ones past the panel's limit
    return name === clusterVariable ? values.filter((x) => asked.ids.includes(x)) : values
  }, [resolvedVars, asked.ids, clusterVariable])
  // the tab chosen in each bar, by the bar's key; the first one until a person picks
  const [tabAt, setTabAt] = useState<Record<string, number>>({})
  const offset = resolved ? utcOffsetSec(timezone, resolved.toMs) : 0
  const ready = !!resolved && !!vars.data
  // the annotations kept from Grafana: each switched-on one is read as a panel's query is, when a time series panel draws it
  const grafana = useGrafanaAnnotations(spec, resolved && drawsGrafana({ ready, editing, embedded }) ? { cluster, range: rangeKey, fromMs: resolved.fromMs, toMs: resolved.toMs, utcOffsetSec: offset, dashboard: d.metadata.id, scope: queryScope, ...(scopeNamespaces ? { namespaces: scopeNamespaces } : {}) } : null, cluster, { asking: shown })
  const drawnMarks = useMemo(() => (grafana.marks.length === 0 ? annotationMarks : [...annotationMarks, ...grafana.marks].sort((a, b) => a.t - b.t)), [annotationMarks, grafana.marks])
  const panelMarks = usePanelMarks(drawnMarks, spec.panels, annotationLayers.off)
  const probeStoresOff = useProbeStoresOff(cluster)
  // the label names the filters take in a log query of the dashboard's cluster
  const logNames = probeStoresOff.logNames
  const scrapeIntervals = probeStoresOff.scrapeIntervals
  // data conditions: one instant read for each panel, row or tab that asks (at most PROBE_MAX), only for what is on an open
  // section, and none in the edit mode; until it is read the rule is unknown and the thing shows
  const several = !!severalClusters
  const probeTargets = useMemo(() => {
    const targets: ProbeTarget[] = []
    const panelsOf = (s: Section) => s.items.map((i) => spec.panels[i.panel]).filter((p): p is Panel => !!p)
    const open = (s: Section) => {
      if (s.row && !s.row.tab && folded[s.index]) return
      for (const i of s.items) if (asksData(spec.panels[i.panel]?.show)) targets.push({ id: `panel:${i.panel}`, panels: [spec.panels[i.panel]] })
    }
    for (const b of blocksOf(sections)) {
      if (b.kind === 'section') {
        if (b.section.row && asksData(b.section.row.show)) targets.push({ id: `row:${b.section.index}`, panels: panelsOf(b.section) })
        open(b.section)
        continue
      }
      // every tab's own rule decides whether the bar shows it; only the chosen tab's sections are open
      for (const x of b.tabs) if (asksData(x.row.show)) targets.push({ id: `row:${x.index}`, panels: panelsOf(x.sections[0]) })
      const shownTabs = b.tabs.filter((x) => showVerdict(x.row.show, showInput) !== 'hide')
      const at = Math.min(tabAt[b.key] ?? 0, Math.max(shownTabs.length - 1, 0))
      for (const s of shownTabs[at]?.sections ?? []) {
        if (s.row && !s.row.tab && asksData(s.row.show)) targets.push({ id: `row:${s.index}`, panels: panelsOf(s) })
        open(s)
      }
    }
    return targets
  }, [sections, spec.panels, folded, tabAt, showInput])
  // the names the filters are written with, as the panels write them: for the data conditions and the question chips
  const chipsAsk = viewAi.explain && !preview && (!!spec.questions?.length || sections.some((s) => !!s.row?.questions?.length))
  const namedPanels = [...new Set([...(several ? [] : probeTargets.flatMap((x) => x.panels)), ...(chipsAsk ? Object.values(spec.panels ?? {}) : [])])]
    .filter((p): p is Panel => !!p && !!adhocFor(p, adhoc, Object.entries(spec.panels).some(([k, q]) => q === p && adhocOff[k]))?.length)
  const askedNames = useFilterLabels({
    // every query of those panels, under letters of no meaning: only its store and source are read here
    panel: { kind: 'table', queries: namedPanels.flatMap((p) => p.queries ?? []).map((q, i) => ({ ...q, refId: String(i), hide: false })) } as Panel,
    clusters: [cluster], filters: adhoc, logNames: logNames ?? PLAIN_LOG_NAMES, loki: probeStoresOff.loki,
    fromMs: resolved?.fromMs ?? 0, toMs: resolved?.toMs ?? 0, enabled: probesOn(ready, editing, shown),
  })
  const filterLabels = askedNames.labels
  const probePlan = useMemo(() => {
    // over several clusters a data condition would be judged on the first alone: nothing is asked, and the thing shows;
    // nothing is asked either while the filters' names are on their way
    return planProbes(several || askedNames.waiting ? [] : probeTargets, { cluster, range: rangeKey, fromMs: resolved?.fromMs ?? 0, toMs: resolved?.toMs ?? 0, scope: queryScope, adhoc, logNames, filterLabels, scrapeIntervals, utcOffsetSec: offset, dashboard: d.metadata.id, screen: 'dashboard', widthPx: 800, storesOff: probeStoresOff, ...(scopeNamespaces ? { namespaces: scopeNamespaces } : {}) }, undefined, (p) => Object.entries(spec.panels).some(([k, q]) => q === p && adhocOff[k]))
  }, [scopeNamespaces, adhocOff, spec.panels, probeTargets, filterLabels, askedNames.waiting, cluster, rangeKey, resolved?.fromMs, resolved?.toMs, queryScope, adhoc, logNames, offset, d.metadata.id, probeStoresOff, several, scrapeIntervals])
  const probed = useDataProbes(probePlan, probesOn(ready, editing, shown))
  // the rows and tabs as they were read: their other panels too where the first ones held no value
  const wholePlan = extendProbes(probePlan, probed)
  const verdict = useCallback((rule: ShowRule | undefined, id: string): Verdict => showVerdict(rule, showInput, dataOf(wholePlan.byId[id], probed, wholePlan.partial.has(id))), [showInput, wholePlan, probed])
  // the one row and tab judgement of the view: the bar, the section variables, the edit boxes and each section use it
  const rowVerdict = useMemo(() => rowVerdictOf(verdict), [verdict])
  const tabVerdict = useMemo(() => tabVerdictOf(rowVerdict), [rowVerdict])
  // section variables: the variables of the rows and tabs that are open (the chosen tab's sections, rows not folded) are
  // read, at most OPEN_SECTION_VARIABLES sections at a time and each variable once (the fetcher keeps a read a minute); a
  // section that is not open reads nothing
  // the panel opened large (?viewPanel=, as Grafana writes it, so the link opens it as it was)
  const enlargedName = params.get('viewPanel')
  // the enlarged panel's own row and tab are read too, whichever tab is chosen and whether or not its row is folded
  const enlargedHome = useMemo((): Section[] => {
    if (!enlargedName) return []
    for (const b of blocksOf(sections)) {
      const tabs = b.kind === 'tabs' ? b.tabs : [{ index: -2, sections: [b.section] }]
      for (const tab of tabs) {
        for (const s of tab.sections) {
          if (!s.items.some((i) => i.panel === enlargedName)) continue
          const head = tab.sections.find((x) => x.index === tab.index)
          return [...(head && head !== s ? [head] : []), s].filter((x) => x.row?.variables?.length)
        }
      }
    }
    return []
  }, [enlargedName, sections])
  const sectionsWithVariables = useMemo(() => {
    const open = sectionsToRead(blocksOf(sections), tabAt, rowVerdict, folded)
    return [...open, ...enlargedHome.filter((s) => !open.some((o) => o.index === s.index))]
  }, [sections, folded, tabAt, rowVerdict, enlargedHome])
  const ownReads = useQueries({
    queries: sectionsWithVariables.map((s) => ({
      queryKey: ['dashboards', 'sectionVariables', d.metadata.id, d.metadata.version, versions, s.index, selections, varRange, clusterRows, currentCluster, builtIns, maxClusters, vars.data, { ...left.current }],
      queryFn: async () => {
        const own = new Set((s.row?.variables ?? []).map((v) => v.name))
        const all = await resolveVariables([...variables, ...(s.row?.variables ?? [])], varContext(), fetcher)
        return all.filter((v) => own.has(v.name))
      },
      enabled: !!resolved && !!vars.data && !editing,
      retry: false,
      staleTime: Infinity,
      placeholderData: keepPreviousData,
    })),
  })
  const ownBySection = useMemo(() => Object.fromEntries(sectionsWithVariables.map((s, i) => [s.index, ownReads[i]?.data ?? []] as const)), [sectionsWithVariables, ownReads])

  // an old value a change above left, which the new list does not hold, leaves the address: a reload must not read it as typed
  useEffect(() => {
    const read = [...(vars.isPlaceholderData ? [] : resolvedVars), ...ownReads.flatMap((r) => (r.isPlaceholderData ? [] : r.data ?? []))]
    const found = read.filter((v) => v.stale?.some((x) => selections[v.name]?.includes(x)))
    if (found.length === 0) return
    for (const v of found) left.current[v.name] = (left.current[v.name] ?? []).filter((x) => !v.stale?.includes(x))
    setParam((p) => dropStale(p, found))
  }, [resolvedVars, ownReads, vars.isPlaceholderData, selections, setParam])

  // what the floating chat is told: the dashboard, and each panel on the page as the panel says it
  const [panelsShown] = useState(panelShownStore)
  const [notices] = useState(createNoticeStore)
  const viewState: DashboardAbout['state'] = !resolved ? 'range_invalid' : !vars.data ? 'variables_loading' : 'shown'
  const enlargedPanel = enlargedName ? spec.panels[enlargedName] : undefined
  // the variables of the row and tab the enlarged panel sits in, as that panel reads them on the page (the tab's, then the row's own)
  const enlargedOwn = useMemo((): ResolvedVariable[] | undefined => {
    if (!enlargedName) return undefined
    for (const b of blocksOf(sections)) {
      const tabs = b.kind === 'tabs' ? b.tabs : [{ index: -2, sections: [b.section] }]
      for (const tab of tabs) {
        for (const s of tab.sections) {
          if (!s.items.some((i) => i.panel === enlargedName)) continue
          const own = [...(s.index === tab.index || tab.index === -2 ? [] : ownBySection[tab.index] ?? []), ...(ownBySection[s.index] ?? [])]
          return own.length > 0 ? own : undefined
        }
      }
    }
    return undefined
  }, [enlargedName, sections, ownBySection])
  // the fan-out of the enlarged panel (?fanout=series or label:<name>) and the answer its cells are made from
  const fan = fanModeOf(params.get('fanout'))
  const [fanSource, setFanSource] = useState<PanelResult | null>(null)
  useEffect(() => { setFanSource(null) }, [enlargedName])
  const zoomed = (params.has('from') || params.has('to') || params.has('time')) && rangeKey !== `${d.spec.time.from}|${d.spec.time.to}`
  // what the floating chat is told of tabs, show rules, repeats and ad hoc filters
  const structure = useMemo<NonNullable<DashboardAbout['structure']>>(() => {
    const title = (x: string | undefined, fallback: string) => write(x ?? '') || fallback
    const tabs: Array<{ title: string; chosen: boolean }> = []
    for (const b of blocksOf(sections)) {
      if (b.kind !== 'tabs') continue
      const { shown, at } = chosenTab(b, tabVerdict, tabAt[b.key])
      shown.forEach((x, i) => tabs.push({ title: title(x.row.title, 'tab'), chosen: i === at }))
    }
    const hidden = [
      ...sections.flatMap((s) => (s.row && verdict(s.row.show, `row:${s.index}`) === 'hide' ? [title(s.row.title, 'row')] : [])),
      ...sections.flatMap((s) => s.items.flatMap((i) => (spec.panels[i.panel] && verdict(spec.panels[i.panel].show, `panel:${i.panel}`) === 'hide' ? [title(spec.panels[i.panel].title, i.panel)] : []))),
    ]
    const repeats = sections.flatMap((s) => s.items.flatMap((i) => {
      const rep = spec.panels[i.panel]?.repeat
      if (!rep?.variable) return []
      const r = repeatValues(valuesOf(rep.variable))
      return [{ title: title(spec.panels[i.panel].title, i.panel), drawn: r.shown.length, left_out: r.more }]
    }))
    // the viewer's own filters of the address count too: the chat is told their keys and operators, as the variable's
    const all = [...resolvedVars.flatMap((v) => v.filters ?? []), ...viewerFilters]
    const { ok, refused } = sendable(all)
    return { tabs, hidden, repeats, filters: layerFilters(ok), filters_refused: refused.length, data_checks_left_out: wholePlan.left, section_variables: sectionsWithVariables.map((s) => ({ section: title(s.row?.title, 'section'), names: (s.row?.variables ?? []).map((v) => v.name) })) }
  }, [sectionsWithVariables, wholePlan.left, sections, verdict, tabVerdict, tabAt, spec.panels, valuesOf, resolvedVars, viewerFilters, write])
  const libraryPanels = useMemo(() => linkedPanels({ spec }), [spec])
  const libraryVariables = useMemo(() => (spec.variables ?? []).flatMap((v) => (v.libraryVariable ? [{ name: v.name, library: v.libraryVariable.name ?? '', uses: v.libraryVariable.uses ?? 0, missing: !!v.libraryVariable.missing && !v.libraryVariable.unread, ...(v.libraryVariable.unread ? { unread: true } : {}) }] : [])), [spec])
  const about = useMemo<DashboardAbout>(() => ({
    structure,
    ...(libraryPanels.length > 0 ? { libraryPanels } : {}),
    ...(libraryVariables.length > 0 ? { libraryVariables } : {}),
    id: d.metadata.id ?? '', title: d.metadata.title, cluster, from: range.from, to: range.to,
    fromMs: resolved?.fromMs, toMs: resolved?.toMs, panels: panelCount, state: viewState,
    // a range with both ends fixed reads nothing again, so none is told for it
    refresh: refreshSecs && resolved?.relative ? kioskSays.told : '', paused: refreshSecs > 0 && !!resolved?.relative && paused, timezone,
    ...(editing ? { editing: { dirty } } : {}),
    ...(enlargedPanel ? { enlarged: write(enlargedPanel.title ?? '') } : {}),
    ...(zoomed ? { zoomed } : {}),
    ...(annotationLayers.off.size > 0 ? { layersOff: [...annotationLayers.off] as string[] } : {}),
    ...(changedByOther ? { changedElsewhere: true } : {}),
    ...(locked ? { locked: true } : {}),
  }), [annotationLayers.off, changedByOther, locked, structure, libraryPanels, libraryVariables, d.metadata.id, d.metadata.title, cluster, range.from, range.to, resolved?.fromMs, resolved?.toMs, resolved?.relative, panelCount, viewState, kioskSays.told, refreshSecs, paused, timezone, editing, dirty, enlargedPanel, write, zoomed])

  // ---- by hand: the range, the link, the panel opened large, the edit mode ----
  // each is one change of the address or the draft; the panels read again only for the range, once
  const setRange = (fromMs: number, toMs: number) => setParam((p) => {
    p.set('from', String(fromMs))
    p.set('to', String(toMs))
  })
  // a span dragged on a panel: the time and the heatmap areas leave in one write (two writes would let the later one overwrite the earlier)
  const zoomTo = (fromMs: number, toMs: number) => setParam((p) => {
    p.set('from', String(fromMs))
    p.set('to', String(toMs))
    clearSelectionParams(p)
  })
  const moveRange = (how: (r: { fromMs: number; toMs: number }) => { fromMs: number; toMs: number }) => {
    if (!resolved) return
    const next = movedRange({ fromMs: resolved.fromMs, toMs: resolved.toMs }, how, Date.now() - nowDelay)
    if (next) setRange(next.fromMs, next.toMs)
  }
  const setEnlarged = (name: string | null) => setParam((p) => {
    if (name) p.set('viewPanel', name)
    else { p.delete('viewPanel'); p.delete('fanout') }
  })
  // a range that names now is written as it is now, so the link shows what was on the screen
  const copyLink = (name?: string) => {
    void navigator.clipboard?.writeText(rangeLink(`${window.location.origin}${window.location.pathname}`, params, resolved ?? null, name)).then(() => tell({ message: t('dashboards.panel.linkCopied'), testId: 'dashboard-link-copied' }), () => undefined)
  }

  const sectionNames = useMemo(() => editSections(spec.layout).map((s) => (s.row ? s.row.title || t('dashboards.view.row') : t('dashboards.edit.layout.top'))), [spec.layout, t])
  const startEdit = () => setDraft(startFrom())
  // the panels' menus are made with the render that drew the layout, so the editor opens from the draft as it is now
  const draftNow = useRef(draft)
  draftNow.current = draft
  const openPanelEditor = (key: string, fix = false, suggest = false) => {
    const base = draftNow.current ?? startFrom()
    setDraft(base)
    // the changes taken up may have removed the panel whose menu was on screen: the edit opens without its window
    if (!base.spec.panels[key]) return
    setPanelEdit({ key, panel: base.spec.panels[key], place: placeFormOf(base, key), ...(fix ? { fix } : {}), ...(suggest ? { suggest } : {}) })
  }
  const addPanel = () => setPanelEdit({ key: null, panel: blankPanel('timeseries'), place: newPlaceForm(draft ?? leftOver()?.doc ?? d) })
  const applyPanel = (panel: Panel, place: PlaceForm) => {
    const key = panelEdit?.key ?? null
    setDraft((cur) => applyPanelTo(cur ?? startFrom(), key, panel, place, d))
    setPanelEdit(null)
  }
  const deletePanel = async (key: string) => {
    const title = spec.panels[key]?.title || key
    if (!(await confirm({ title: t('dashboards.edit.panel.deleteTitle'), message: t('dashboards.edit.panel.deleteMessage', { title }), confirmLabel: t('dashboards.edit.panel.deleteConfirm'), danger: true }))) return
    setDraft((cur) => (cur ? deletePanelFrom(cur, key) : cur))
  }
  const discard = async () => {
    if (dirty && !(await confirm({ title: t('dashboards.edit.live.discardTitle'), message: t('dashboards.edit.live.discardMessage'), confirmLabel: t('dashboards.edit.live.discardConfirm'), danger: true }))) return
    dropDraft()
    setDraft(null)
    setPanelEdit(null)
    setOutcome(null)
    setRefusedViewOnly(false)
  }
  // a reload or a closed tab asks first while the draft holds changes
  useEffect(() => {
    if (!dirty) return
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', onUnload)
    return () => window.removeEventListener('beforeunload', onUnload)
  }, [dirty])
  useEffect(() => {
    if (preview || draft === null) return
    // a draft that names no owner would be offered to whoever signs in next: none is kept until the person is known
    const owner = me.data?.id
    if (!dirty) clearDraft(sessionStore(), viewDraft)
    else if (owner) setNotKept(!saveDraft(sessionStore(), viewDraft, { v: 1, base: draft.metadata.version ?? 0, doc: draft, visibility: envelope.visibility, teams: envelope.teams, owner }))
  }, [preview, draft, dirty, viewDraft, envelope.visibility, envelope.teams, me.data?.id])
  // the page's own ways out ask first, as the full editor's Back does
  const leaveTo = async (path: string) => {
    if (dirty) {
      if (!(await confirm({ title: t('dashboards.edit.leaveTitle'), message: t('dashboards.edit.leaveMessage'), confirmLabel: t('dashboards.edit.leave'), danger: true }))) return
      dropDraft()
    }
    navigate(path)
  }
  const save = async () => {
    if (!draft) return
    setBusy(true)
    const result = await saveDashboard(dashboardsApi, { id: d.metadata.id, dashboard: draft, visibility: envelope.visibility, message: message.slice(0, MAX_MESSAGE) })
    setBusy(false)
    if (result.kind === 'saved') {
      // the read of the new version gives the view another key: it starts again, not editing
      setSaving(false)
      dropDraft()
      onHold?.(null)
      await queryClient.invalidateQueries({ queryKey: ['dashboards'] })
      setDraft(null)
      return
    }
    if (result.kind === 'refused' && result.viewOnly) {
      setSaving(false)
      keepRefused()
      return
    }
    if (result.kind === 'refused' && result.locked) setLockNote(t('dashboards.view.lockedRefused', 'The dashboard is locked. Unlock it first.'))
    setOutcome(result)
    if (result.kind === 'invalid' || result.kind === 'conflict') setSaving(false)
  }
  const readAgain = () => {
    dropDraft()
    setDraft(null)
    void queryClient.invalidateQueries({ queryKey: ['dashboards', 'one', d.metadata.id] })
  }

  // the saved version read again; an open draft is dropped for it, after a question when it holds changes
  const reload = async () => {
    if (draft !== null) {
      if (dirty && !(await confirm({ title: t('dashboards.edit.live.discardTitle'), message: t('dashboards.edit.live.discardMessage'), confirmLabel: t('dashboards.edit.live.discardConfirm'), danger: true }))) return
      dropDraft()
      setDraft(null)
      setPanelEdit(null)
      setOutcome(null)
    }
    if (noteTyped) {
      if (!(await confirm({ title: t('dashboards.notes.discardTitle'), message: t('dashboards.notes.discardMessage'), confirmLabel: t('dashboards.notes.discardConfirm'), danger: true }))) return
      onHold?.(null)
    }
    await queryClient.invalidateQueries({ queryKey: ['dashboards', 'one', d.metadata.id] })
  }

  // the hand-carried looks and panels (panelClip.ts): the browser's own clipboard, written when asked and read when asked
  const [clipNote, setClipNote] = useState('')
  const [structureOpen, setStructureOpen] = useState(false)
  const [styleDialog, setStyleDialog] = useState<string | null>(null)
  // a copy or a paste that went through is told once; what did not stays on the screen
  const clipDone = (message: string) => {
    setClipNote('')
    tell({ message, testId: 'dashboard-clip-done' })
  }
  const copyStyle = (name: string) => {
    if (!spec.panels[name]) return
    if (!writeStyle(personStorage, styleOf(spec.panels[name]))) return setClipNote(t('dashboards.edit.clip.notSaved'))
    clipDone(t('dashboards.edit.clip.styleCopied', { title: write(spec.panels[name].title ?? '') || name }))
  }
  const pasteStyle = (name: string) => {
    const style = readStyle(personStorage)
    if (!style) return setClipNote(t('dashboards.edit.clip.noStyle'))
    setDraft((cur) => {
      const base = cur ?? startFrom()
      const panel = base.spec.panels[name]
      return panel ? { ...base, spec: { ...base.spec, panels: { ...base.spec.panels, [name]: withStyle(panel, style) } } } : base
    })
    clipDone(t('dashboards.edit.clip.stylePasted', { kind: style.kind }))
  }
  const copyPanel = (name: string) => {
    if (!spec.panels[name]) return
    if (!writePanelClip(personStorage, spec.panels[name], d.metadata.title)) return setClipNote(t('dashboards.edit.clip.notSaved'))
    clipDone(t('dashboards.edit.clip.panelCopied', { title: write(spec.panels[name].title ?? '') || name }))
  }
  const pastePanel = () => {
    const clip = readPanelClip(personStorage)
    if (!clip) return setClipNote(t('dashboards.edit.clip.noPanel'))
    const base = draft ?? startFrom()
    const pasted = panelForPaste(clip.panel, variableNames(base.spec))
    setDraft(applyPanelTo(base, null, pasted.panel, newPlaceForm(base), d))
    const notes = [t('dashboards.edit.clip.panelPasted', { title: clip.panel.title || clip.panel.kind, from: clip.from })]
    if (pasted.dropped.length > 0) notes.push(t('dashboards.edit.clip.dropped', { what: pasted.dropped.join(', ') }))
    if (pasted.missing.length > 0) notes.push(t('dashboards.edit.clip.missing', { names: pasted.missing.join(', ') }))
    // what was dropped or is missing stays on the screen
    if (notes.length === 1) return clipDone(notes[0])
    setClipNote(notes.join(' '))
  }

  // the picture of an element of the view: what is drawn now, as a PNG or a one-page PDF; nothing is read for it
  const savePicture = (el: HTMLElement | null, format: 'png' | 'pdf', title: string) => {
    if (!el) return setClipNote(t('dashboards.panel.pictureNone'))
    void exportPicture(el, format, title).then((ok) => { if (!ok) setClipNote(t('dashboards.panel.pictureNone')) }, () => setClipNote(t('dashboards.panel.pictureNone')))
  }
  // the header mark: the variables a panel names and the ad hoc filters sent to it, as a count with the words that say which
  const filterBadgeOf = (name: string): { filterBadge: { count: number; text: string } } | null => {
    const p = spec.panels[name]
    if (!p) return null
    const named = panelNames[name] ?? []
    const sent = adhoc.length > 0 && adhocTargets({ [name]: p }, adhocOff).length > 0 ? adhoc.length : 0
    const count = named.length + sent
    if (count === 0) return null
    const parts = [...named.map((n) => `$${n}`), ...(sent > 0 ? [t('dashboards.quick.adhocWord', { count: sent })] : [])]
    return { filterBadge: { count, text: t('dashboards.quick.filters', { count, names: parts.join(', ') }) } }
  }
  // "Ask AI" of a value's menu: the panel's title, the value's labels and the time of the point; no number
  const askAboutOf = (name: string) => (labels: string, atMs?: number): void => {
    const title = write(spec.panels[name]?.title ?? '') || name
    const time = atMs === undefined ? '' : new Date(atMs).toISOString()
    const key = `dashboards.valueMenu.${labels ? 'askDraft' : 'askDraftBare'}${time ? 'At' : ''}`
    openFloatingChatWith(t(key, { title, labels, time, interpolation: { escapeValue: false } }))
  }
  // `box` is the name the panel's box carries: a repeated copy's is `name#value` (copyName), which a picture looks for
  const actionsFor = (name: string, large: boolean, box: string = name): PanelActions => {
    // nothing of a panel's menu leads anywhere from inside another screen
    if (embedded) return {}
    const at = { panel: spec.panels[name], large, editing, preview, cluster, me: me.data }
    const seed = ruleSeedOf({ ...at, panel: spec.panels[name] ? withSharedQueries(spec.panels[name], spec.panels) : undefined })
    return {
    ...(large || !spec.panels[name] ? {} : { enlarge: () => setEnlarged(name), copyStyle: () => copyStyle(name), copyPanel: () => (copyToOpens(at) ? setCopyTo(name) : copyPanel(name)) }),
    ...(seed ? { ruleDraft: { cluster, open: () => setRuleDraft({ seed, cluster }) } } : {}),
    ...(pictureOffered(at) ? { picture: (format: 'png' | 'pdf') => savePicture(panelBox(document, box), format, write(spec.panels[name].title ?? '') || name) } : {}),
    ...(large || !editing || !spec.panels[name] ? {} : { pasteStyle: () => pasteStyle(name), presets: () => setStyleDialog(name) }),
    ...(mayWrite && !large ? { edit: () => openPanelEditor(name), suggest: () => openPanelEditor(name, false, true) } : {}),
    copyLink: () => copyLink(name),
    openExplore: (to: string) => navigate(to),
    ...(quickEditOffered(spec.panels[name], { mayWrite, editing, preview, large })
      ? (quickEditBlock(spec.panels[name]) ? { quickEditBlocked: t('dashboards.quick.edit.library') } : { quickEdit: () => setQuickEditOf(name) })
      : {}),
    ...(filterBadgeOf(name) ?? {}),
    ...(!editing && quickOffered(spec.panels[name]) ? { quick: { value: (k: QuickKey) => quickValue(spec.panels[name], quick[name], k), toggle: (k: QuickKey) => setQuick((q) => ({ ...q, [name]: toggled(spec.panels[name], q[name], k) })) } } : {}),
    ...(!editing && spec.panels[name] && adhoc.length > 0 && adhocReaches(spec.panels[name]) && !adhocExcluded(spec.panels[name]) ? { adhoc: { off: !!adhocOff[name], toggle: () => setAdhocOff((o) => ({ ...o, [name]: !o[name] })) } } : {}),
    ...(spec.panels[name]?.kind === 'logs' ? {
      lineLink: (ts: string) => lineAddress({ origin: window.location.origin, pathname: window.location.pathname, search: params.toString() }, name, ts),
      ...(params.get('viewPanel') === name && params.get('logline') ? { focusLine: params.get('logline') as string } : {}),
    } : {}),
    ...(aiOn && spec.panels[name] ? { ask: () => openFloatingChatWith(t('dashboards.panel.askDraft', { title: write(spec.panels[name].title ?? '') || name, interpolation: { escapeValue: false } })) } : {}),
    ...(analysisOffered({ allowed: analysisAllowed, large, editing, kind: spec.panels[name]?.kind })
      ? { analysis: { ask: (text: string) => openFloatingChatWith(text) } } : {}),
    ...(viewAi.explain && !large && spec.panels[name] ? { explain: (fromDefault?: readonly string[], read?: ExplainRead) => { explainFromDefault.current = fromDefault ?? []; explainRead.current = read; setExplainOf(name) } } : {}),
    ...(!editing && spec.panels[name] && isDrawn(spec.panels[name].kind) && spec.panels[name].kind !== 'text' ? { timeSettings: () => setTimeOf(name) } : {}),
    ...(editing && mayWrite && !large && spec.panels[name] && !spec.panels[name].libraryPanel ? { newLibraryPanel: () => { openPanelEditor(name); window.setTimeout(() => document.querySelector('[data-testid="library-section"]')?.scrollIntoView?.({ block: 'center' }), 50) } } : {}),
    ...(viewAi.fix && mayWrite && !large && spec.panels[name] ? { fix: () => openPanelEditor(name, true) } : {}),
    ...(editing ? {} : { zoom: zoomTo }),
    ...(!editing && !embedded && !large && panelLinksOf(spec.panels[name]).length > 0 ? { links: { cluster, list: panelLinksOf(spec.panels[name]).map((l) => ({ ...l, url: withView(writeAddress(l.url), l, { range, params }), title: write(l.title || l.url) })) } } : {}),
    area: { value: params.get(selectionKeyOf(box)), set: (text: string | null) => setParam((p) => setSelectionParam(p, selectionKeyOf(box), text)) },
    ...(spec.panels[name] && takesMarks(spec.panels[name]) && drawnMarks.length > 0 ? { annotations: panelMarks[name] } : {}),
    ...(VALUE_KINDS.includes(spec.panels[name]?.kind ?? '') ? {
      rowEnv: {
        write,
        writeAddress,
        ...(editing || large ? {} : { choose: chooseVariable }),
        ...(editing ? {} : { navigate }),
        ...(aiOn ? { ask: (text: string) => openFloatingChatWith(text) } : {}),
        ...(aiOn ? { askAbout: askAboutOf(name) } : {}),
        ...(!editing && sameCluster && resolved ? { nav: { ...panelNavSource(spec.panels[name].queries, write), offered: navSources.offered, metrics: navSources.metrics, logNames: navSources.logNames, traceNamespace: navSources.traceNamespace, traceJaeger: navSources.traceJaeger, range: { fromMs: resolved.fromMs, toMs: resolved.toMs }, stepMs: screenInterval(resolved.toMs - resolved.fromMs, 500).intervalMs, filters: adhocFor(spec.panels[name], adhoc, !!adhocOff[name]), openTrace } } : {}),
        current: (v: string) => resolvedVars.find((x) => x.name === v)?.value ?? [],
        variableNames: resolvedVars.map((x) => x.name),
        ...(!editing && !large && FILTER_KINDS.includes(spec.panels[name].kind) ? { variableTargets: variableTargetsOf(spec.variables ?? [], resolvedVars) } : {}),
        ...(!editing && !large && FILTER_KINDS.includes(spec.panels[name].kind) && !spec.panels[name].transforms?.length && adhocReaches(spec.panels[name]) && !adhocExcluded(spec.panels[name]) && !adhocOff[name]
          ? { filter: { current: adhocVariable ? adhocVariable.filters ?? [] : viewerFilters, ...(menuBase.length > 0 ? { base: menuBase } : {}), change: changeFilter } } : {}),
      },
    } : {}),
    }
  }

  // one panel as the view draws it; the edit mode and the large copy draw the same
  // a repeated copy reads its variable as the one value it is drawn with
  const withValue = <S extends { variables: Array<{ name: string; value: string[]; text: string[]; multi?: boolean }> }>(scope: S, overs: Over[] = []): S => (overs.length > 0
    ? { ...scope, variables: scope.variables.map((v) => { const o = overs.find((x) => x.variable === v.name); return o ? oneValue(v, o.value) : v }) }
    : scope)
  // a section's own variables stand over the dashboard's of the same name (the names are shared, so none is hidden in practice)
  const withOwn = <S extends { variables: ReturnType<typeof toScope> }>(scope: S, own: ResolvedVariable[] | undefined, forQueries: boolean): S => (own && own.length > 0
    ? { ...scope, variables: [...scope.variables.filter((v) => !own.some((o) => o.name === v.name)), ...toScope(own, forQueries)] }
    : scope)
  // the variables this panel is built on whose All stands for a cut list: the dashboard's (by the panel's name) and the section's own (by what its queries name); an own variable stands over the dashboard's of the same name
  const cutAllOf = (name: string, panel: Panel, own: ResolvedVariable[] | undefined): string[] => {
    const ownNames = new Set((own ?? []).map((v) => v.name))
    const dashboard = cutAllVariables(resolvedVars).map((c) => c.name).filter((n) => !ownNames.has(n) && (panelNames[name] ?? []).includes(n))
    const mine = cutAllVariables(own ?? []).map((c) => c.name).filter((n) => variablesNamedBy(panel.queries ?? [], [n]).length > 0)
    return [...dashboard, ...mine]
  }
  const frame = (name: string, panel: Panel, large = false, overs: Over[] = [], own?: ResolvedVariable[], fan?: { narrow?: (r: PanelResult) => PanelResult; onResult?: (r: PanelResult) => void }): ReactNode => {
    const tScope = withValue(withOwn(titleScope, own, false), overs)
    const scoped = overs.length > 0 || !!own?.length
    // a copy repeated over the cluster variable reads its own cluster alone
    const copyCluster = severalClusters ? overs.find((o) => o.variable === clusterVariable)?.value : undefined
    return (
      <PanelFrame
        key={copyName(name, overs)}
        name={copyName(name, overs)}
        panel={withSharedQueries(editing ? panel : withPanelTime(withQuick(qePreview?.name === name ? qePreview.panel : panel, quick[name]), timeOver[name]), spec.panels)}
        title={scoped ? interpolate(panel.title ?? '', tScope, true).text : write(panel.title ?? '')}
        description={panel.description ? (scoped ? interpolate(panel.description, tScope, true).text : write(panel.description)) : undefined}
        ctx={{ cluster: copyCluster ?? cluster, ...(severalClusters && !copyCluster ? { clusters: severalClusters } : {}), range: rangeKey, fromMs: resolved?.fromMs ?? 0, toMs: resolved?.toMs ?? 0, scope: withValue(withOwn(queryScope, own, true), overs), adhoc: adhocFor(panel, adhoc, !!adhocOff[name]), utcOffsetSec: offset, dashboard: d.metadata.id, live: panelsLive(refreshSecs, paused), refreshMs: refreshSecs * 1000, press: pressed, nowMs, ...(copyCluster ? (severalClusters?.find((c) => c.id === copyCluster)?.namespaces ? { namespaces: d.metadata.scope.namespaces } : {}) : scopeNamespaces ? { namespaces: scopeNamespaces } : {}) }}
        timezone={timezone}
        syncKey={large && syncKey ? `${syncKey}:enlarged` : syncKey}
        writeText={scoped ? (text: string) => interpolateText(text, tScope) : writeText}
        tell={large ? undefined : panelsShown.tell}
        openTrace={cluster ? openTrace : undefined}
        exploreBlocked={exploreBlocked}
        cutAll={cutAllOf(name, panel, own)}
        actions={actionsFor(name, large, copyName(name, overs))}
        {...(fan?.narrow ? { narrow: fan.narrow } : {})}
        {...(fan?.onResult ? { onResult: fan.onResult } : {})}
      />
    )
  }

  // the author's question chips of the dashboard, a row or a tab: only for a viewer who may ask the AI about its panels
  const chips = (questions: string[] | undefined, sectionsHeld: Section[], title: string, over?: Over) => (
    !viewAi.explain || !resolved || editing || preview || !d.metadata.id || !questions?.length ? null : (
      <QuestionChips
        questions={questions}
        ask={(question) => {
          const ctx = { cluster, range: rangeKey, fromMs: resolved.fromMs, toMs: resolved.toMs, utcOffsetSec: offset, dashboard: d.metadata.id, logNames, filterLabels, scrapeIntervals }
          // each panel with the variables of the tab and the row it sits in (a repeated row's copy: its value) and its filters
          const inTab = blocksOf(sections).flatMap((b) => (b.kind === 'tabs' ? b.tabs : []))
          const parts = sectionsHeld.filter((s) => !s.row || verdict(s.row.show, `row:${s.index}`) !== 'hide').flatMap((s) => {
            const tab = inTab.find((x) => x.index !== s.index && x.sections.some((y) => y.index === s.index))
            const own = [...(tab ? ownBySection[tab.index] ?? [] : []), ...(ownBySection[s.index] ?? [])]
            const scope = withValue(withOwn(queryScope, own, true), over ? [over] : [])
            const tScope = withValue(withOwn(titleScope, own, false), over ? [over] : [])
            return s.items.map((i) => i.panel).filter((n) => spec.panels[n] && verdict(spec.panels[n].show, `panel:${n}`) !== 'hide')
              .map((n) => ({ name: n, panel: { ...withPanelTime(spec.panels[n], timeOver[n]), title: interpolate(spec.panels[n].title ?? '', tScope, true).text }, ctx: { ...ctx, scope, adhoc: adhocFor(spec.panels[n], adhoc, !!adhocOff[n]) } }))
          })
          return questionScope({ cluster, dashboardId: d.metadata.id ?? '', title, question, time: range, panels: d.spec.panels, parts, ctx: { ...ctx, scope: queryScope } })
        }}
      />
    )
  )

  // one section's panels: a fixed grid (24 columns) or an auto grid, a repeated panel as its copies (at most REPEAT_MAX, the
  // rest counted), and a panel whose show rule says hide not drawn at all, so it reads nothing
  const section = (s: Section, over?: Over, own?: ResolvedVariable[]) => {
    const auto = s.row ? s.row.auto : s.index === -1 ? spec.layout.auto : undefined
    const { cells, more } = drawnCells(s.items, spec.panels, (p) => verdict(spec.panels[p].show, `panel:${p}`), valuesOf, over)
    const notes = Object.entries(more).map(([k, n]) => (
      <p key={k} className="text-xs text-fg-warning-contrast" data-testid="dashboard-repeat-more">{t('dashboards.view.repeatMore', { title: write(spec.panels[k]?.title ?? '') || k, count: n })}</p>
    ))
    if (auto || (s.row ? s.row.auto : false)) {
      const style = autoStyle(auto)
      return (
        <>
          <div className="grid" style={{ gap: GRID_GAP_PIXELS, gridTemplateColumns: style.columns, gridAutoRows: `minmax(${style.rowPx}px, ${style.fillScreen ? '1fr' : 'auto'})` }} data-testid="dashboard-grid" data-auto-grid="">
            {cells.map((c) => <div key={c.key} className="min-w-0" style={{ minHeight: style.rowPx }}>{frame(c.panel, spec.panels[c.panel], false, c.overs, own)}</div>)}
          </div>
          {notes}
        </>
      )
    }
    // a panel that fits its height to its content takes the rows its drawing measured, and the panels below move with it
    const fitted = fitCells(cells, measuredRows(cells, fitRows, s.index, over?.value))
    return (
      <>
        <div className="grid grid-cols-1 md:grid-cols-24 [grid-auto-rows:30px]" style={{ gap: GRID_GAP_PIXELS }} data-testid="dashboard-grid">
          {fitted.map((c) => {
            const place = gridPlace(c, s.top)
            const fit = fitsContent(spec.panels[c.panel])
            return (
              <div
                key={c.key}
                className="min-w-0 [grid-row:span_var(--dash-hn)] md:[grid-column:var(--dash-col)] md:[grid-row:var(--dash-row)]"
                style={{ '--dash-col': place.col, '--dash-row': place.row, '--dash-hn': narrowRows(place.h) } as CSSProperties}
              >
                {fit
                  ? <FitHeight id={fitKey(s.index, over?.value, c.key)} active onRows={onFitRows}>{frame(c.panel, spec.panels[c.panel], false, c.overs, own)}</FitHeight>
                  : frame(c.panel, spec.panels[c.panel], false, c.overs, own)}
              </div>
            )
          })}
        </div>
        {notes}
      </>
    )
  }

  // one row's heading and, unless it is folded, its panels; a repeated row is drawn once for each value of its variable
  const sectionBlock = (s: Section, inherited: ResolvedVariable[] = []) => {
    if (s.row && verdict(s.row.show, `row:${s.index}`) === 'hide') return null
    const own = [...inherited, ...(ownBySection[s.index] ?? [])]
    const { values, more } = sectionRepeats(s.row, valuesOf)
    return values.map((value) => {
      const over = value !== undefined && s.row?.repeat ? { variable: s.row.repeat, value } : undefined
      const key = `${s.index}${value === undefined ? '' : `#${value}`}`
      const head = s.row ? (write(s.row.title ?? '') || t('dashboards.view.row')) : ''
      const title = over ? interpolate(s.row?.title ?? '', withValue(titleScope, [over]), true).text || head : head
      return (
        <section key={key} id={s.row && !s.row.tab && value === values[0] ? `dash-row-${s.index}` : undefined} aria-label={s.row ? title : undefined} className="flex flex-col gap-2" data-testid="dashboard-section">
          {s.row && !s.row.tab && (
            <h2 className="text-subsection-title text-fg-neutral">
              <ActionButton
                variant="ghost"
                size="small"
                aria-expanded={!folded[s.index]}
                onClick={() => setFolded((f) => ({ ...f, [s.index]: !f[s.index] }))}
                className="-ml-2"
                data-testid="dashboard-row-toggle"
              >
                {folded[s.index] ? <ChevronRight aria-hidden className="h-4 w-4" /> : <ChevronDown aria-hidden className="h-4 w-4" />}
                {title}
                {folded[s.index] && <span className="text-xs text-fg-neutral-muted">({t('dashboards.view.rowPanels', { count: s.items.length })})</span>}
              </ActionButton>
            </h2>
          )}
          {!(s.row && !s.row.tab && folded[s.index]) && (ownBySection[s.index]?.length ?? 0) > 0 && !s.row?.tab && <VariablesBar variables={ownBySection[s.index]} onChange={chooseVariable} suggest={suggest} />}
          {s.row && !s.row.tab && !folded[s.index] && chips(s.row.questions, [s], title, over)}
          {!(s.row && !s.row.tab && folded[s.index]) && section(s, over, own)}
          {more > 0 && value === values[values.length - 1] && <p className="text-xs text-fg-warning-contrast" data-testid="dashboard-repeat-more">{t('dashboards.view.repeatMore', { title: title, count: more })}</p>}
        </section>
      )
    })
  }

  // tabs: the bar and only the chosen tab's sections; the other tabs mount nothing and read nothing
  const blocks = useMemo(() => blocksOf(sections), [sections])
  // the outline: the rows and tabs of the document (the ones a show rule hides left out); a choice opens a folded row or
  // turns to the tab, and scrolls to it once it is drawn
  const outline = useMemo(() => sections.flatMap((s) => (s.row && verdict(s.row.show, `row:${s.index}`) !== 'hide'
    ? [{ index: s.index, tab: !!s.row.tab, title: write(s.row.title ?? '') || (s.row.tab ? t('dashboards.view.tab') : t('dashboards.view.row')) }]
    : [])), [sections, verdict, write, t])
  const goTo = (o: { index: number; tab: boolean }) => {
    if (o.tab) {
      for (const b of blocks) {
        if (b.kind !== 'tabs') continue
        const at = b.tabs.filter((x) => verdict(x.row.show, `row:${x.index}`) !== 'hide').findIndex((x) => x.index === o.index)
        if (at >= 0) setTabAt((cur) => ({ ...cur, [b.key]: at }))
      }
    } else setFolded((f) => ({ ...f, [o.index]: false }))
    window.setTimeout(() => document.getElementById(o.tab ? `dash-tab-${o.index}` : `dash-row-${o.index}`)?.scrollIntoView({ block: 'start' }), 0)
  }
  const blockView = (b: ReturnType<typeof blocksOf>[number]) => {
    if (b.kind === 'section') return sectionBlock(b.section)
    const { shown, tab } = chosenTab(b, tabVerdict, tabAt[b.key])
    if (!tab) return null
    return (
      <div key={b.key} className="flex flex-col gap-2" data-testid="dashboard-tabs">
        <Tabs
          activation="manual"
          aria-label={t('dashboards.view.tabs')}
          className="flex-wrap"
          value={String(tab.index)}
          onValueChange={(v) => setTabAt((cur) => ({ ...cur, [b.key]: shown.findIndex((x) => String(x.index) === v) }))}
          tabs={shown.map((x) => ({ value: String(x.index), label: write(x.row.title ?? '') || t('dashboards.view.tab'), id: `dash-tab-${x.index}`, controls: `dash-tabpanel-${x.index}`, testId: 'dashboard-tab' }))}
        />
        <div role="tabpanel" id={`dash-tabpanel-${tab.index}`} aria-labelledby={`dash-tab-${tab.index}`} className="flex flex-col gap-2">
          {(ownBySection[tab.index]?.length ?? 0) > 0 && <VariablesBar variables={ownBySection[tab.index]} onChange={chooseVariable} suggest={suggest} />}
          {chips(tab.row.questions, tab.sections, write(tab.row.title ?? '') || t('dashboards.view.tab'))}
          {tab.sections.map((s) => sectionBlock(s, s.index === tab.index ? [] : ownBySection[tab.index]))}
        </div>
      </div>
    )
  }

  // the edit mode's boxes hold these elements, made with the view's render: a box that is held or dragged draws again
  // without its panel doing, so no panel reads while a layout is being changed
  const liveBodies = useMemo(() => {
    if (!editing || !ready) return {}
    // only the panels of the chosen tabs and not hidden by a rule are read; the others are boxes that say why
    const drawn = readPanels(blocksOf(sections), tabAt, rowVerdict, (k) => verdict(spec.panels[k]?.show, `panel:${k}`))
    return Object.fromEntries(Object.entries(spec.panels ?? {}).map(([k, p]) => [k, drawn.has(k)
      ? frame(k, p)
      : <p key={k} className="p-2 text-xs text-fg-neutral-muted" data-testid="dashboard-edit-unread">{t('dashboards.view.editNotRead')}</p>]))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the elements are those of this render's inputs
  }, [editing, ready, sections, tabAt, rowVerdict, verdict, spec.panels, cluster, rangeKey, resolved?.fromMs, resolved?.toMs, queryScope, offset, timezone, syncKey, write, writeText, sameCluster, openTrace, scopeNamespaces, exploreBlocked, mayWrite, aiOn, viewAi])
  const panelSummaries = useMemo(() => Object.fromEntries(Object.entries(spec.panels ?? {}).map(([k, p]) => [k, { title: p.title ?? '', kind: p.kind }])), [spec.panels])
  const [helpOpen, setHelpOpen] = useState(false)
  const [serviceOpen, setServiceOpen] = useState(false)
  // the panel the pointer is over (its box's name), for the "p" keys; a repeated copy's box is `name#value`
  const overPanel = useRef<string | null>(null)
  // the box under the pointer, else the one holding the keyboard focus (a person who does not use a pointer)
  const boxUnder = (): string | null => overPanel.current ?? document.activeElement?.closest?.('[data-panel]')?.getAttribute('data-panel') ?? null
  const hoveredPanel = (): string | null => {
    const n = boxUnder()
    if (!n) return null
    return spec.panels[n] ? n : spec.panels[n.split('#')[0]] ? n.split('#')[0] : null
  }
  useShortcuts('view', {
    refresh: refreshNow,
    alarms: toggleAlarms,
    help: () => setHelpOpen(true),
    // leaving a draft in place would lose it without asking, so the go keys are for the view only
    ...(editing ? {} : {
      goDashboards: () => navigate('/dashboards'),
      goExplore: () => navigate('/explore'),
      ...(alertsOn ? { goAlerts: () => navigate('/alerts') } : {}),
      jump: () => navigate('/dashboards'),
      legends: () => setQuick((q) => legendsTo(spec.panels ?? {}, q)),
      viewPanel: () => { const n = hoveredPanel(); if (n) setEnlarged(n) },
      inspect: () => { const box = boxUnder(); if (box && hoveredPanel()) inspectPanel(document, box) },
      explorePanel: () => { const box = boxUnder(); if (box && hoveredPanel()) sendExplore(document, box) },
      sharePanel: () => { const n = hoveredPanel(); if (n) copyLink(n) },
      copyPanel: () => { const n = hoveredPanel(); if (n) actionsFor(n, false).copyPanel?.() },
      legendPanel: () => { const n = hoveredPanel(); if (n) setQuick((q) => legendOfPanelTo(spec.panels ?? {}, q, n) ?? q) },
      kiosk: () => setParam((p) => { if (kioskHides(p.toString(), false)) p.delete(KIOSK_PARAM); else p.set(KIOSK_PARAM, '1') }),
    }),
    ...(spec.hideTimePicker ? {} : {
      shiftBack: () => moveRange((r) => shifted(r, -1)), shiftForward: () => moveRange((r) => shifted(r, 1)), zoomOut: () => moveRange(zoomedOut), zoomIn: () => moveRange(zoomedIn),
      copyTime: () => { if (resolved) void navigator.clipboard?.writeText(rangeClip(resolved)) },
      pasteTime: () => { void navigator.clipboard?.readText?.().then((text) => { const r = parseRangeClip(text); if (r) moveRange(() => r) }, () => undefined) },
    }),
    expandRows: () => setFolded((f) => Object.fromEntries(Object.keys(f).map((k) => [k, false]))),
    // the dashboard's settings are the full editor's; the view's go keys stay out of a draft in place
    ...(mayWrite && !editing ? { edit: startEdit, editPanel: () => { const n = hoveredPanel(); if (n) openPanelEditor(n) }, dashSettings: () => navigate(`/dashboards/${encodeURIComponent(d.metadata.id ?? '')}/edit`) } : {}),
    // in the edit mode the pointer's panel is duplicated or removed, and "p v" pastes the carried panel (as Grafana's panel keys: "v" opens the panel large, "p v" pastes)
    ...(editing ? {
      duplicatePanel: () => { const n = hoveredPanel(); if (n) setDraft((cur) => (cur ? duplicatePanelIn(cur, n, d) : cur)) },
      removePanel: () => { const n = hoveredPanel(); if (n) void deletePanel(n) },
      pastePanel: () => pastePanel(),
    } : {}),
  }, !embedded)
  const helpOff: Shortcut[] = [
    ...(editing ? (['goDashboards', 'goExplore', 'goAlerts', 'jump', 'legends', 'viewPanel', 'inspect', 'explorePanel', 'sharePanel', 'copyPanel', 'legendPanel', 'kiosk'] as Shortcut[]) : []),
    ...(!editing ? (['duplicatePanel', 'removePanel', 'pastePanel'] as Shortcut[]) : []),
    ...(!editing && !alertsOn ? (['goAlerts'] as Shortcut[]) : []),
    ...(!mayWrite || editing ? (['editPanel', 'dashSettings'] as Shortcut[]) : []),
    ...(spec.hideTimePicker ? (['shiftBack', 'shiftForward', 'zoomOut', 'zoomIn', 'copyTime', 'pasteTime'] as Shortcut[]) : []),
  ]

  // inside another screen: no head, buttons, notes, dialogs or floating-chat layer
  if (embedded) {
    return (
      <NoticeContext.Provider value={notices}>
        <div className="flex flex-col gap-3" data-testid="dashboard-embedded">
          <p className="text-xs text-fg-neutral-muted" data-testid="dashboard-embedded-range">
            {t('dashboards.ai.draft.range', { range: rangeLabel(range) })}{resolved && offset !== utcOffsetSec('browser', resolved.toMs) ? ` ${offsetText(offset)}` : ''}
            {hasSeries && sameCluster && annotationConfig ? ` · ${t('dashboards.ai.draft.marksLater')}` : ''}
          </p>
          {!resolved && <p className="text-sm text-fg-critical">{t('dashboards.view.rangeInvalid', { from: range.from, to: range.to })}</p>}
          <VariablesBar variables={resolvedVars} onChange={chooseVariable} suggest={suggest} searchOf={searchOf} labelsOf={labelsOf} maxClusters={maxClusters} />
          {resolved && (vars.isFetching || !vars.data) && <p className="text-xs text-fg-neutral-muted">{t('dashboards.variables.loading')}</p>}
          {ready && blocks.map((b) => blockView(b))}
        </div>
      </NoticeContext.Provider>
    )
  }

  return (
    <NoticeContext.Provider value={notices}>
    <AlarmOnlyContext.Provider value={alarmOnly}>
    <AskNoteScope cluster={cluster} dashboardId={d.metadata.id ?? ''}>
    <div
      className="mx-auto flex max-w-[1800px] flex-col gap-3"
      data-testid="dashboard-view"
      data-dashboard={d.metadata.id}
      data-focus-var={focusVar ?? undefined}
      onPointerOver={(e) => { overPanel.current = (e.target as Element).closest?.('[data-panel]')?.getAttribute('data-panel') ?? null }}
      onPointerLeave={() => { overPanel.current = null }}
    >
      {focusCss && <style>{focusCss}</style>}
      <DashboardChatLayer store={panelsShown} about={about} notices={notices} />
      {changedByOther && (
        <Callout tone="warning" role="status" className="items-center" data-testid="dashboard-changed-elsewhere" action={<LinkButton onClick={() => void reload()} data-testid="dashboard-changed-reload">{t('dashboards.view.changedReload')}</LinkButton>}>
          {t(editing ? 'dashboards.view.changedElsewhereEditing' : 'dashboards.view.changedElsewhere')}
        </Callout>
      )}
      {readFailed && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-fg-critical" data-testid="dashboard-read-failed">
          {t(gone ? 'dashboards.view.goneKept' : 'dashboards.view.readFailedKept', { reason: readFailed })}
          <LinkButton onClick={onRetry} data-testid="dashboard-read-retry">{t('dashboards.view.readRetry')}</LinkButton>
        </p>
      )}
      {preview
        ? <Callout tone="warning" role="status" data-testid="dashboard-preview-banner">{t('dashboards.temporary.previewBanner')}</Callout>
        : !kiosk && <BackLink onLeave={dirty ? () => void leaveTo('/dashboards') : undefined} />}
      {kept && dirty && <p role="status" className="text-xs text-fg-warning-contrast" data-testid="dashboard-draft-restored">{t('dashboards.view.draftRestored')}</p>}
      {sentBack && viewOnly && <p role="status" className="text-xs text-fg-warning-contrast" data-testid="dashboard-view-only-sent-back">{t('dashboards.viewOnly.ask')}</p>}
      {editorDraft && !kiosk && (
        <p role="status" className="flex flex-wrap items-center gap-2 text-xs text-fg-warning-contrast" data-testid="dashboard-editor-draft">
          <span>{t('dashboards.viewOnly.editorDraft', { button: t('dashboards.provisioning.saveAsCopy') })}</span>
          <LinkButton to={`/dashboards/${encodeURIComponent(d.metadata.id ?? '')}/edit`} size="xs" data-testid="dashboard-editor-draft-open">{t('dashboards.viewOnly.openChanges')}</LinkButton>
        </p>
      )}
      {heldBack && !editing && <p role="status" className="text-xs text-fg-warning-contrast" data-testid="dashboard-draft-held">{t(provisioned || (viewOnly && mayCopy) ? 'dashboards.provisioning.draftHeld' : 'dashboards.view.draftHeld')}</p>}
      {notKept && dirty && <p role="alert" className="text-xs text-fg-critical" data-testid="dashboard-draft-not-kept">{t('dashboards.view.draftNotKept')}</p>}
      {draft !== null && !keptMine && (draft.metadata.version ?? 0) < (d.metadata.version ?? 0) && <StaleDraftNotice where="view" draft={draft} saved={d} onKeep={() => setKeptMine(true)} onTake={() => void reload()} />}
      {!preview && !kiosk && <AccessNotices id={d.metadata.id!} until={envelope.admin_access_until} opened={envelope.admin_access} transferred={envelope.transferred_by} />}
      {hidden && !kiosk && (
        <p role="status" className="flex flex-wrap items-center gap-2 text-xs text-fg-warning-contrast" data-testid="dashboard-hidden">
          <span>{t('dashboards.folders.hidden')}</span>
          {sharesAgain && !editing && !dirty && <ActionButton size="small" loading={busy} disabled={busy} onClick={() => void shareAgain()} data-testid="dashboard-share-again">{t('dashboards.folders.shareAgain')}</ActionButton>}
        </p>
      )}
      <PageHead
        className="relative items-start"
        title={(
          <span className="flex items-center gap-3">
            <LayoutGrid aria-hidden className="h-7 w-7 shrink-0 text-fg-neutral-muted" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{d.metadata.title}</span>
          </span>
        )}
        badge={provisioned || locked || envelope.edit_access === 'owner' ? (
          <span className="flex shrink-0 flex-wrap gap-1.5">
            {provisioned ? (
              <>
                <Badge title={t('dashboards.provisioning.managedHint', { source: provisioned.source })} data-testid="dashboard-provisioned">{t('dashboards.provisioning.managedBy', { source: provisioned.source })}</Badge>
                {provisioned.missing && <Badge data-testid="dashboard-source-gone">{t('dashboards.provisioning.gone')}</Badge>}
              </>
            ) : locked && (
              <Badge icon={<Lock aria-hidden />} className="shrink-0" title={t('dashboards.view.lockedHint', 'This dashboard is locked against changes. Anyone who may edit it can unlock it.')} data-testid="dashboard-locked">
                {t('dashboards.view.locked', 'Locked')}
              </Badge>
            )}
            {envelope.edit_access === 'owner' && <Badge title={t('dashboards.viewOnly.hint')} data-testid="dashboard-view-only">{t('dashboards.viewOnly.mark')}</Badge>}
          </span>
        ) : undefined}
        description={(
          <>
            <span className="block text-xs">
              {[d.metadata.folder, ...(d.metadata.tags ?? [])].filter(Boolean).join(' · ') || ' '}
            {resolved && <>{d.metadata.folder || (d.metadata.tags ?? []).length > 0 ? ' · ' : ''}<span data-testid="dashboard-range">{t('dashboards.view.showing', { from: formatTime(resolved.fromMs), to: formatTime(resolved.toMs) })}{refreshSecs > 0 && paused ? ` · ${t('dashboards.view.paused')}` : ''}</span></>}
            </span>
          </>
        )}
        actions={!kiosk ? (
          <>
          {!editing && !!cluster && (d.metadata.tags ?? []).includes(SERVICE_TEMPLATE_TAG) && (
            <ActionButton size="small" className={headClass} disabled={!resolved} onClick={() => setServiceOpen(true)} data-testid="dashboard-service-detail">{t('dashboards.serviceDetail.open')}</ActionButton>
          )}
          {!spec.hideTimePicker && <TimeRangePicker
            range={range}
            timezone={timezone}
            ownTimezone={spec.timezone}
            myTimezone={myZone}
            nowMs={nowMs}
            timeOpts={timeOpts}
            onRange={(r) => setParam((p) => {
              p.set('from', r.from)
              p.set('to', r.to)
            })}
            onTimezone={(zone) => setParam((p) => p.set('tz', zone))}
          />}
          {!spec.hideTimePicker && <div role="group" aria-label={t('dashboards.view.timeRange')} className="flex items-center gap-1" data-testid="dashboard-time-nudge">
            <ActionButton size="small" className={nudgeClass} disabled={!resolved} onClick={() => moveRange((r) => shifted(r, -1))} aria-label={t('dashboards.view.shiftBack')} title={t('dashboards.view.shiftBack')} data-testid="dashboard-range-back">
              <ChevronLeft aria-hidden className="h-4 w-4" />
            </ActionButton>
            <ActionButton size="small" className={nudgeClass} disabled={!resolved} onClick={() => moveRange(zoomedOut)} aria-label={t('dashboards.view.zoomOut')} title={t('dashboards.view.zoomOut')} data-testid="dashboard-range-zoom-out">
              <ZoomOut aria-hidden className="h-4 w-4" />
            </ActionButton>
            <ActionButton size="small" className={nudgeClass} disabled={!resolved} onClick={() => moveRange((r) => shifted(r, 1))} aria-label={t('dashboards.view.shiftForward')} title={t('dashboards.view.shiftForward')} data-testid="dashboard-range-forward">
              <ChevronRight aria-hidden className="h-4 w-4" />
            </ActionButton>
          </div>}
          <RefreshControls
            refresh={refresh}
            spanMs={spanMs}
            paused={paused}
            onRefresh={(v) => setParam((p) => p.set('refresh', v))}
            onPause={setPaused}
            floorSecs={refreshSecs > askedRefreshSecs ? refreshSecs : 0}
            onNow={refreshNow}
            busy={readsOnTheirWay}
            onCancel={cancelReads}
            failures={readOutcome.failures}
            updatedAtMs={readOutcome.updatedAtMs}
          />
          <ActionButton
            size="small"
            className={nudgeClass}
            pressed={alarmOnly}
            aria-label={t('dashboards.view.alarmsOnly')}
            title={t('dashboards.view.alarmsOnlyHint')}
            onClick={toggleAlarms}
            data-testid="dashboard-alarms-only"
          >
            <BellRing aria-hidden className="h-4 w-4" />
          </ActionButton>
          {mayUnlock && !editing && <ActionButton size="small" className={headClass} loading={busy} disabled={busy} onClick={() => void unlock()} data-testid="dashboard-unlock">{t('dashboards.view.unlock', 'Unlock')}</ActionButton>}
          {mayCopy && <ActionButton variant="brandSolid" size="small" className={headClass} loading={busy} disabled={busy} onClick={() => void copy()} data-testid="dashboard-save-copy">{t('dashboards.provisioning.saveAsCopy')}</ActionButton>}
          {mayWrite && !editing && <ActionButton variant="brandSolid" size="small" className={`${headClass} max-[640px]:hidden`} onClick={startEdit} data-testid="dashboard-edit">{t('dashboards.view.startEdit')}</ActionButton>}
          <ViewMenu
            items={[
              // the settings of one whose file is gone hold its Delete
              ...((mayWrite || (mayCopy && provisioned?.missing)) && !editing ? [{ key: 'full', label: t('dashboards.edit.live.fullEditor'), to: `/dashboards/${encodeURIComponent(d.metadata.id ?? '')}/edit`, testId: 'dashboard-edit-full' }] : []),
              ...(!preview ? [{ key: 'history', label: t('dashboards.view.history'), ...(dirty ? { onSelect: () => void leaveTo(`/dashboards/${encodeURIComponent(d.metadata.id ?? '')}/history`) } : { to: `/dashboards/${encodeURIComponent(d.metadata.id ?? '')}/history` }), testId: 'dashboard-history-link' }] : []),
              ...(manages ? [{ key: 'permissions', label: t('dashboards.permissions.title'), onSelect: () => setPermissionsOpen(true), testId: 'dashboard-permissions-open' }] : []),
              ...(mayExport ? [{ key: 'export', label: t('dashboards.view.export'), onSelect: () => setExporting(true), testId: 'dashboard-export' }] : []),
              ...(!editing && !preview ? [{ key: 'link', label: t('dashboards.view.copyLink'), onSelect: () => copyLink(), testId: 'dashboard-copy-link' }] : []),
              ...(ready && !editing && blocks.length > 0 ? [
                { key: 'png', label: t('dashboards.view.picturePng'), onSelect: () => savePicture(blocksBox.current, 'png', d.metadata.title), testId: 'dashboard-picture-png' },
                { key: 'pdf', label: t('dashboards.view.picturePdf'), onSelect: () => savePicture(blocksBox.current, 'pdf', d.metadata.title), testId: 'dashboard-picture-pdf' },
              ] : []),
              { key: 'shortcuts', label: t('dashboards.view.shortcuts'), onSelect: () => setHelpOpen(true), testId: 'dashboard-shortcuts-open' },
            ]}
          />
          </>
        ) : undefined}
      />

      {permissionsOpen && !preview && <PermissionsDialog id={d.metadata.id!} title={d.metadata.title} cluster={d.metadata.scope.cluster || '*'} provisioned={!!envelope.provisioned} hidden={!!envelope.hidden_from_others} transferred={envelope.transferred_by} onClose={() => setPermissionsOpen(false)} />}

      {editing && (
        <nav aria-label={t('dashboards.view.actions')} className="flex flex-wrap items-center gap-2" data-testid="dashboard-actions">
          <ActionButton variant="brandSolid" size="small" className={headClass} onClick={() => { setOutcome(null); setSaving(true) }} disabled={!dirty} data-testid="dashboard-live-save">{t('dashboards.edit.live.save')}</ActionButton>
          <ActionButton size="small" className={headClass} onClick={() => void discard()} data-testid="dashboard-live-discard">{dirty ? t('dashboards.edit.live.discard') : t('dashboards.edit.live.done')}</ActionButton>
          <ActionButton size="small" className={headClass} onClick={addPanel} data-testid="dashboard-live-add">
            <Plus aria-hidden className="h-4 w-4" />
            {t('dashboards.edit.live.addPanel')}
          </ActionButton>
          <ActionButton size="small" className={headClass} onClick={pastePanel} data-testid="dashboard-live-paste-panel">{t('dashboards.edit.clip.pastePanel')}</ActionButton>
          <ActionButton size="small" className={headClass} onClick={() => setStructureOpen(true)} data-testid="dashboard-live-structure">{t('dashboards.edit.structure.open')}</ActionButton>
          {dirty && <span className="text-xs text-fg-warning-contrast" data-testid="dashboard-live-unsaved">{t('dashboards.edit.live.unsaved')}</span>}
        </nav>
      )}
      {lockNote && <p role="alert" className="text-xs text-fg-critical" data-testid="dashboard-lock-note">{lockNote}</p>}
      <p role="status" className="text-xs text-fg-neutral-muted empty:sr-only" data-testid="dashboard-clip-note">{clipNote}</p>
      {told && <SnackbarNotice message={told.message} tone="positive" testId={told.testId} onShown={() => tell(null)} />}
      {exporting && <ExportDialog id={d.metadata.id ?? ''} name={d.metadata.name} onClose={() => setExporting(false)} />}
      {editing && <p className="text-xs text-fg-neutral-muted" data-testid="dashboard-live-hint">{t('dashboards.edit.live.editing')}</p>}
      {refusedViewOnly && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-xs" data-testid="dashboard-view-only-refused">
          <p className="text-fg-critical">{t('dashboards.viewOnly.refused')}</p>
          {makesOn(me.data, d.metadata.scope.cluster) && <ActionButton size="small" loading={busy} disabled={busy} onClick={() => void copy()} data-testid="dashboard-view-only-copy">{t('dashboards.provisioning.saveAsCopy')}</ActionButton>}
        </div>
      )}
      {outcome?.kind === 'invalid' && <ServiceProblems problems={outcome.problems} title={t('dashboards.edit.invalid')} testId="dashboard-live-problems" />}
      {outcome?.kind === 'conflict' && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-xs" data-testid="dashboard-live-conflict">
          <p className="text-fg-critical">{t('dashboards.edit.conflict', { reason: outcome.reason })}</p>
          <ActionButton onClick={readAgain}>{t('dashboards.edit.readAgain')}</ActionButton>
        </div>
      )}

      {!resolved && <p className="text-sm text-fg-critical" data-testid="dashboard-range-invalid">{t('dashboards.view.rangeInvalid', { from: range.from, to: range.to })}</p>}

      {!zoneKnown && <p className="text-xs text-fg-warning-contrast" data-testid="dashboard-zone-invalid">{t('dashboards.view.zoneInvalid', { zone: askedZone })}</p>}

      <div className={`hidden flex-wrap items-center ${editing ? 'gap-x-2' : 'gap-x-4'} gap-y-2 has-[>:not([aria-hidden=true])]:flex`} data-testid="dashboard-controls">
        <VariablesBar variables={resolvedVars} onChange={chooseVariable} viewerFilters={viewerFilters} viewerOver={viewerOver} onViewerFilters={writeViewerFilters} usage={variableScope} onFocusVariable={setFocusVar} chained={chained} foldUnused={!editing} className="min-w-0 shrink" suggest={suggest} searchOf={searchOf} labelsOf={labelsOf} onReset={picked ? resetPicked : undefined} maxClusters={maxClusters} />
        {!editing && <span aria-hidden className="min-w-0 flex-1" />}
        {viewAi.explain && resolved && !editing && !preview && d.metadata.id && (
          <Suspense fallback={null}>
            <ViewActionsBar input={{
              cluster, dashboardId: d.metadata.id, time: range, apply: applyView,
              timeZone: timezone, clusters: clusterRows.map((c) => ({ id: c.id, display_name: c.name })),
              moves: movesOf, loading: !vars.data || vars.isPlaceholderData,
              search: (name, word) => {
                const found = resolvedVars.find((v) => v.name === name)
                return found && searchOf(found)?.run(word, new AbortController().signal).then((read) => ({ names: read.values, truncated: read.truncated }))
              },
              screen: { filters: adhocVariable ? givenOf(adhocVariable) : viewerFilters, base: menuBase, targets: viewTargets },
            }} />
          </Suspense>
        )}
        {/* the editor's "Change with the AI", for a dashboard that has panels; unsaved changes of the view go along */}
        {mayWrite && !kiosk && !editing && !preview && !lockedOf(envelope.dashboard) && d.metadata.id && fixOffered({ dashboard: envelope, ai: aiState, modulesOn: modulesOn.names, matrix: parsePermissions(me.data?.permissions_matrix), me: me.data, cluster: currentCluster, panels: panelCount, dashboardCluster: d.metadata.scope.cluster || '*' }) && (
          <LinkActionButton size="small" className="max-[640px]:hidden" to={`/dashboards/${encodeURIComponent(d.metadata.id)}/edit`} state={{ ai: true }} onClick={() => { if (handOverLiveDraft(sessionStore(), d.metadata.id, d.metadata.version ?? 0, d, draft, envelope.visibility, envelope.teams, me.data?.id)) dropDraft() }} data-testid="view-ai-fix-link">{t('dashboards.ai.draft.viewFixLink')}</LinkActionButton>
        )}
        {resolved && !editing && <AnnotationLayerToggle marks={annotationMarks} unread={marksUnread} cut={marksCut} hide={annotationStart.hide} off={annotationLayers.off} toggle={annotationLayers.toggle} />}
        {resolved && drawsGrafana({ ready: true, editing, embedded }) && <GrafanaAnnotationSwitches state={grafana} linesLeftOut={panelLeftLinesOut(drawnMarks, spec.panels, panelMarks)} />}
        {resolved && !editing && d.metadata.id && <NotesBar dashboardId={d.metadata.id} fromMs={resolved.fromMs} toMs={resolved.toMs} mayWrite={mayNote} mayEdit={mayNote && envelope.can_edit === true} marks={drawnMarks} live={liveMarks} onTyping={setNoteTyped} timezone={timezone} />}
        {resolved && !editing && !preview && <AlertLaneStrip on={alertLaneOn(spec)} cluster={cluster} fromMs={resolved.fromMs} toMs={resolved.toMs} live={liveMarks} endedAt={endedAt} />}
        <DashboardLinks className={editing ? 'ml-auto' : ''} links={(spec.links ?? []).map((l) => ({ ...l, url: writeAddress(l.url ?? ''), title: write(l.title || l.url || '') }))} looks={linkLooksOf(spec.ext, spec.links?.length ?? 0)} view={{ range, params }} cluster={cluster} selfId={d.metadata.id ?? ''} />
      </div>

      {chips(spec.questions, sections.filter((s) => !s.row || verdict(s.row.show, `row:${s.index}`) !== 'hide'), d.metadata.title)}
      {panelCount > MANY_PANELS && <p className="text-xs text-fg-warning-contrast" data-testid="dashboard-many-panels">{t('dashboards.view.manyPanels', { count: panelCount, max: MANY_PANELS })}</p>}
      {panelCount === 0 && <ResultSection title={t('dashboards.view.noPanels')} />}
      {mayWrite && draftOffered({ ai: aiState, modulesOn: modulesOn.names, matrix: parsePermissions(me.data?.permissions_matrix), me: me.data, cluster: currentCluster, panels: panelCount }) && (
        <div className="flex justify-center"><LinkActionButton size="small" to={`/dashboards/${encodeURIComponent(d.metadata.id ?? '')}/edit`} state={{ ai: true }} onClick={() => { if (handOverLiveDraft(sessionStore(), d.metadata.id, d.metadata.version ?? 0, d, draft, envelope.visibility, envelope.teams, me.data?.id)) dropDraft() }} data-testid="view-ai-draft-link">{t('dashboards.ai.draft.viewLink')}</LinkActionButton></div>
      )}

      {/* a new choice keeps the values before it on screen until the variables after it are read again */}
      {resolved && (vars.isFetching || !vars.data) && <p className="text-xs text-fg-neutral-muted" data-testid="dashboard-variables-loading">{t('dashboards.variables.loading')}</p>}

      <ReadIssuesBar store={panelsShown} cluster={cluster} />

      <CommonReasonProvider store={panelsShown}>
      {ready && editing && (
        <Suspense fallback={<LoadingSection size={24} label={t('dashboards.view.loading')} />}>
          <LayoutEditor
            layout={spec.layout}
            panels={panelSummaries}
            onLayout={(layout) => setDraft((cur) => (cur ? { ...cur, spec: { ...cur.spec, layout } } : cur))}
            onEdit={openPanelEditor}
            onDuplicate={(k) => setDraft((cur) => (cur ? duplicatePanelIn(cur, k, d) : cur))}
            onDelete={(k) => void deletePanel(k)}
            renderBody={(k) => liveBodies[k] ?? null}
          />
        </Suspense>
      )}

      {ready && !editing && outline.length > 1 && (
        <nav aria-label={t('dashboards.view.outline')} className="flex flex-wrap items-center gap-2 text-xs" data-testid="dashboard-outline">
          <span className="font-medium text-fg-neutral-muted">{t('dashboards.view.outline')}</span>
          {outline.map((o) => (
            <LinkButton key={o.index} className="min-h-[24px]" aria-label={t('dashboards.view.outlineGo', { title: o.title })} onClick={() => goTo(o)}>{o.title}</LinkButton>
          ))}
        </nav>
      )}
      {severalClusters && !editing && (
        <div className="flex flex-col gap-1 text-xs text-fg-neutral-muted" data-testid="dashboard-several-clusters">
          {asked.chosen > asked.ids.length && <p className="text-fg-warning-contrast">{t('dashboards.view.clustersCut', { read: asked.ids.length, chosen: asked.chosen })}</p>}
          <p>{t('dashboards.view.firstClusterOnly', { cluster: severalClusters[0].name })}</p>
          {refreshSecs > askedRefreshSecs && <p>{t('dashboards.view.clusterRefreshFloor', { seconds: refreshSecs })}</p>}
        </div>
      )}
      {kioskSays.line && <p className="text-xs text-fg-neutral-muted" data-testid="kiosk-refresh-floor">{t('dashboards.view.kioskRefreshFloor', { seconds: KIOSK_MIN_REFRESH_SECONDS })}</p>}
      {ready && !editing && blocks.length > 0 && <div ref={blocksBox} className="flex flex-col gap-3" data-testid="dashboard-blocks">{blocks.map((b) => blockView(b))}</div>}

      {/* the panel opened large: the same panel at a larger size, read once more only when its width changes the step */}
      {ready && enlargedName && enlargedPanel && (
        <Dialog
          size="full"
          title={t('dashboards.panel.enlargedTitle', { title: write(enlargedPanel.title ?? '') || enlargedName })}
          onClose={() => setEnlarged(null)}
          testId="dashboard-panel-large"
          footer={<ActionButton size="small" className="hit-area-40" onClick={() => setEnlarged(null)}>{t('common.close', { defaultValue: 'Close' })}</ActionButton>}
        >
          <div className="flex h-[calc(100vh-12rem)] min-h-64 flex-col gap-2">
            {enlargedPanel.kind === 'timeseries' && (
              <label className="flex shrink-0 items-center gap-2 text-xs text-fg-neutral-muted">
                {t('dashboards.fanout.label')}
                <FieldSelect size="xsmall"
                  value={fanParam(fan) ?? ''}
                  onChange={(v) => setParam((p) => { if (v) p.set('fanout', v); else p.delete('fanout') })}
                  ariaLabel={t('dashboards.fanout.label')}
                  testId="fanout-select"
                  options={[
                    { value: '', label: t('dashboards.fanout.off') },
                    { value: 'series', label: t('dashboards.fanout.series') },
                    ...fanLabels(fanSource?.frames ?? []).map((l) => ({ value: `label:${l}`, label: t('dashboards.fanout.byLabel', { label: l }) })),
                  ]}
                />
                {fan && fanSource && fanLabels(fanSource.frames).length === 0 && fan.by === 'label' && <span>{t('dashboards.fanout.noLabels')}</span>}
              </label>
            )}
            {fan && fanSource && enlargedPanel.kind === 'timeseries' ? (
              <div className="grid min-h-0 flex-1 grid-cols-[repeat(auto-fill,minmax(20rem,1fr))] gap-2 overflow-auto" data-testid="fanout-grid">
                {fanCells(fanSource.frames, fan).cells.map((c, ci) => (
                  <div key={c.key} className="h-64 min-w-0" data-testid="fanout-cell">{frame(enlargedName, { ...enlargedPanel, title: `${enlargedPanel.title ?? ''} · ${c.title}` }, true, [], enlargedOwn, { narrow: (r) => narrowTo(r, fan, c.key), ...(ci === 0 ? { onResult: setFanSource } : {}) })}</div>
                ))}
                {fanCells(fanSource.frames, fan).more > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="fanout-more">{t('dashboards.fanout.more', { count: fanCells(fanSource.frames, fan).more })}</p>}
              </div>
            ) : (
              <div className="min-h-0 flex-1">{frame(enlargedName, enlargedPanel, true, [], enlargedOwn, enlargedPanel.kind === 'timeseries' ? { onResult: setFanSource } : undefined)}</div>
            )}
          </div>
        </Dialog>
      )}
      </CommonReasonProvider>

      {panelEdit && (
        <Suspense fallback={null}>
          <PanelEditor
            panelKey={panelEdit.key}
            panel={panelEdit.panel}
            place={panelEdit.place}
            sections={sectionNames}
            usedUnits={unitsUsed(spec.panels)}
            context={{ variables, time: range, timezone, timeSpec: { ...timeOpts, nowDelay: spec.nowDelay }, selections, scopeCluster: d.metadata.scope.cluster, dashboardId: d.metadata.id, savedDashboard: envelope, title: d.metadata.title }}
            onApply={applyPanel}
            onClose={() => setPanelEdit(null)}
            autoFix={panelEdit.fix}
            openSuggest={panelEdit.suggest}
          />
        </Suspense>
      )}

      {explainOf && spec.panels[explainOf] && (
        <Suspense fallback={null}>
          <ViewExplain
            input={{
              cluster,
              dashboardId: d.metadata.id ?? '',
              panel: withoutSources(withSharedQueries(withPanelTime(spec.panels[explainOf], timeOver[explainOf]), spec.panels), new Set(explainFromDefault.current)),
              title: write(spec.panels[explainOf].title ?? '') || explainOf,
              timeZone: timezone,
              // only where the panel drew something: one that was not read yet tells no count
              ...((['series', 'log_lines', 'traces', 'spans'] as const).some((k) => !!panelsShown.snapshot()[explainOf]?.[k]) ? { shown: panelsShown.snapshot()[explainOf] } : {}),
              // a panel with a time of its own is explained over that time, the one its header says
              ...ownExplainTime(withPanelTime(spec.panels[explainOf], timeOver[explainOf]), { cluster, range: rangeKey, fromMs: resolved?.fromMs ?? 0, toMs: resolved?.toMs ?? 0, scope: queryScope, adhoc: adhocFor(spec.panels[explainOf], adhoc, !!adhocOff[explainOf]), logNames, scrapeIntervals, ...explainRead.current, utcOffsetSec: offset, dashboard: d.metadata.id }, range, timezone),
            }}
            onClose={() => setExplainOf(null)}
          />
        </Suspense>
      )}

      {ruleDraft && !editing && (
        <Suspense fallback={null}>
          {/* alerting.mode c: the engine's rule window in place of the PrometheusRule draft */}
          {clusterFeatures?.alerting?.mode === 'c'
            ? <EngineRuleDraft seed={ruleDraft.seed} cluster={ruleDraft.cluster} onClose={() => setRuleDraft(null)} />
            : <RuleDraftDialog seed={ruleDraft.seed} cluster={ruleDraft.cluster} onClose={() => setRuleDraft(null)} save={clusterFeatures?.alerting?.mode === 'b'} />}
        </Suspense>
      )}
      {copyTo && spec.panels[copyTo] && !editing && (
        <Suspense fallback={null}>
          <CopyToDashboardDialog panel={spec.panels[copyTo]} fromId={d.metadata.id ?? ''} fromTitle={d.metadata.title} onClose={() => setCopyTo(null)} />
        </Suspense>
      )}

      {structureOpen && draft && (
        <Suspense fallback={null}>
          <StructureEditor
            spec={draft.spec}
            cluster={d.metadata.scope.cluster}
            onApply={(next) => {
              setDraft((cur) => (cur ? { ...cur, spec: next } : cur))
              setStructureOpen(false)
            }}
            onClose={() => setStructureOpen(false)}
          />
        </Suspense>
      )}
      {styleDialog && draft?.spec.panels[styleDialog] && (
        <Suspense fallback={null}>
          <StylePresets
            panelTitle={write(draft.spec.panels[styleDialog].title ?? '') || styleDialog}
            style={styleOf(draft.spec.panels[styleDialog])}
            onApply={(style) => {
              const key = styleDialog
              setDraft((cur) => (cur?.spec.panels[key] ? { ...cur, spec: { ...cur.spec, panels: { ...cur.spec.panels, [key]: withStyle(cur.spec.panels[key], style) } } } : cur))
            }}
            onClose={() => setStyleDialog(null)}
          />
        </Suspense>
      )}

      {saving && (
        <Dialog
          size="sm"
          title={t('dashboards.edit.saveTitle')}
          onClose={() => setSaving(false)}
          busy={busy}
          testId="dashboard-live-save-dialog"
          footerStart={outcome && outcome.kind !== 'invalid' && outcome.kind !== 'conflict' && outcome.kind !== 'saved'
            ? <span role="alert" className="text-fg-critical">{t('dashboards.edit.saveFailed', { reason: outcome.reason })}</span>
            : undefined}
          footer={(
            <>
              <ActionButton size="small" className="hit-area-40" onClick={() => setSaving(false)} disabled={busy}>{t('common.cancel', { defaultValue: 'Cancel' })}</ActionButton>
              <ActionButton variant="brandSolid" size="small" onClick={() => void save()} disabled={busy} loading={busy} data-testid="dashboard-live-save-confirm">{t('dashboards.edit.save')}</ActionButton>
            </>
          )}
        >
          <Field label={t('dashboards.edit.message')}>
            {(ids) => <TextField {...ids} value={message} maxLength={MAX_MESSAGE} onChange={(e) => setMessage(e.target.value)} className="w-full min-w-0" placeholder={t('dashboards.edit.messageHint')} />}
          </Field>
        </Dialog>
      )}
      {timeOf && !editing && spec.panels[timeOf] && (
        <PanelTimeDialog
          title={write(spec.panels[timeOf].title ?? '') || timeOf}
          value={timeOver[timeOf] ?? { timeFrom: String(spec.panels[timeOf].ext?.timeFrom ?? ''), timeShift: String(spec.panels[timeOf].ext?.timeShift ?? '') }}
          onApply={(over) => { setTimeOver((o) => { const rest = { ...o }; delete rest[timeOf]; return over ? { ...rest, [timeOf]: over } : rest }); setTimeOf(null) }}
          onClose={() => setTimeOf(null)}
        />
      )}
      {quickEditOf && !editing && spec.panels[quickEditOf] && (
        <Suspense fallback={null}>
          <QuickEditDialog
            panel={spec.panels[quickEditOf]}
            title={write(spec.panels[quickEditOf].title ?? '') || quickEditOf}
            onPreview={previewQuickEdit}
            initial={carriedEdit?.name === quickEditOf ? carriedEdit.patch : undefined}
            clashed={carriedEdit?.name === quickEditOf ? carriedEdit.clashed : undefined}
            onSave={(panel) => saveQuickEditOf(quickEditOf, panel)}
            onReadAgain={(patch) => readQuickEditAgain(quickEditOf, patch)}
            onClose={() => setQuickEditOf(null)}
          />
        </Suspense>
      )}
      {serviceOpen && resolved && !!cluster && (
        <Suspense fallback={null}>
          <ServiceDetailPanel cluster={cluster} fromMs={resolved.fromMs} toMs={resolved.toMs} rangeNow={() => resolveSpecRange(range, Date.now(), timezone, { ...timeOpts, nowDelay: spec.nowDelay })} onClose={() => setServiceOpen(false)} />
        </Suspense>
      )}
      {helpOpen && <ShortcutHelp scopes={['view', 'global']} off={helpOff} onClose={() => setHelpOpen(false)} />}
    </div>
    </AskNoteScope>
    </AlarmOnlyContext.Provider>
    </NoticeContext.Provider>
  )
}
