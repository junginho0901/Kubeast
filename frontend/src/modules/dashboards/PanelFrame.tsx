import { exploreKeyTarget, listenExplore, listenInspect } from './viewWiring'
import { ActionButton } from '@/components/ui/ActionButton'
import { IconButton } from '@/components/ui/IconButton'
import { Accordion } from '@/components/ui/Accordion'
import { Fragment, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { placesVersion, subscribePlaces } from './transforms/places'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { CircleAlert, Funnel, Info, Library, Timer, TriangleAlert, X } from '@/components/ui/icons'
import { ProgressCircle } from '@/components/ui/ProgressCircle'

import { isDrawn, type Panel } from './model'
import { variablesKey } from './bigPicture'
import { olderReader } from './logview/older'
import { panelRequests, panelView, requestKey, storeWaits, type PanelContext, type PanelRequest } from './queries'
import type { HeldText } from './variables'
import { useAfter, useNearScreen, usePageVisible, useWidth } from './screenHooks'
import { usePanelResult, type PanelRead } from './usePanelResult'
import type { ClusterNote } from './clusterMerge'
import type { Frame } from './queries'
import { optionsOf } from './panels/common'
import { isLeBuckets, leDiffers } from './panels/distribution'
import { useSettled } from './useSettled'
import { staggerDelay, useOnScreen, useStaggered } from './refreshStagger'
import { useFarScreen } from './farScreen'
import { sharedWidthKey, usePublishWidth, useSharedWidth } from './sharedWidth'
import { sharedWidthSource } from './sharedQuery'
import { exemplarRequests, useExemplars, type PanelExemplars } from './exemplars'
import { documentQueriesShown, drawsSomething, outOfScopeBeside, panelShown, panelState, retryAfterSeconds, staleDrawing, statusOf, type PanelShown, type PanelViewer } from './panelState'
import PanelMenu, { type PanelActions } from './PanelMenu'
import { exploreTarget } from './exploreTarget'
import { csvName, csvOf } from './panels/csv'
import { errorText } from './variableState'
import { isTraceNotFound } from './traces/traceReadView'
import { useCommonReason, useCountdown } from './readIssuesState'
import { formatTime, humanDuration } from '@/utils/time'
import { formatTime as dataTime, usePublishedZone } from './zoneTime'
import { calcOf, subtitleOn, type PanelResult } from './panels/common'
import { footerSpecOf, tableOptionsOf } from './panels/table'
import { legendOf } from './panels/timeseries'
import { worksOut } from './format'
import { PANEL_BODIES as KINDS } from './panels/bodies'
import PanelBoundary from './panels/PanelBoundary'
import FanReport from './FanReport'
import FramesTable from './panels/FramesTable'
import { framesTableOf, hasTableView } from './panels/frameTables'
import QueryInspector from './QueryInspector'
import { inMetricNames, type AdhocFilter, type FilterLabels } from './adhoc'
import WhyEmpty, { type WhyProps } from './WhyEmpty'
import { whySince } from './whyFilters'
import { pinnedRequests, pinsOf } from './pins'
import { askedRequests, assembleRead, readTitle } from './panelRead'
import { compareSpan, earlierRequests, ownContext, ownTimeWritten, unreadFrom, unreadShift } from './timeCompare'
import { inspectOf, panelJsonOf } from './inspect'
import { topSeriesOf } from './drilldown/model'
import { resultToDraw, runsTransform, transformResult, type TransformRun } from './transforms'
import { ROW_LIMIT } from './transforms/types'
import { endedSeries } from './panels/ended'
import { allValuesEmpty, noNumericField, sentCount, sentQueriesOf, storeEmptyOf, timelessQueries, type StoreEmpty } from './panels/emptyReason'
import { useLogStore } from './useLogStore'
import type { LogNames } from '@/utils/logNames'
import { useFilterLabels } from './useFilterLabels'
import { useTraceStore } from './useTraceStore'
import { useObsSources } from '@/hooks/useObsSources'
import { missingSourcesOf, missingStoreOf, storesAbsent, storesThere, withoutSources } from './panelSources'
import { isExpression } from './expressions'
import { heavyOf, queryCostText, secondsText } from './readCost'
import AskNote from './ai/AskNote'
import { costNote } from './ai/notes'
import { isSelfRead, type SelfShown } from './panels/listKinds'
import { alarmOf } from './alarm'
import { AlarmOnlyContext } from './alarmContext'
import { NO_BANDS } from './ai/analysis/bands'
import { analysable, bandsOf, limitOf, seriesOfFrames, trendsOf, useBaseline } from './ai/analysis/useAnalysis'
import { CompareCard, TrendCard, VersusCard } from './ai/analysis/CompareCard'
import { drawnSeries, readWriting } from './ai/analysis/units'
import { HealthStrip } from './ai/analysis/AnalysisLayer'
import { healthBands, healthOffered, healthSegments } from './ai/analysis/health'
import { customOf, thresholdsShownOf } from './panels/timeseries'
import HelpBubble from '@/components/ui/HelpBubble'
import { storeWarningText } from '@/utils/storeWarningText'

// The kinds a drawing stands for, whose values the panel menu can show as a table instead (the drawing's text).
const DRAWINGS = new Set(['timeseries'])

export interface PanelFrameProps {
  name: string
  panel: Panel
  // the panel's title and description with the variables written in
  title: string
  description?: string
  ctx: Omit<PanelContext, 'widthPx'>
  timezone?: string
  syncKey?: string
  // the dashboard's variables written into a text panel, each value held apart (interpolateText); none in Explore
  writeText?: (text: string) => HeldText
  // the dashboard view's: what the panel shows, for its floating chat layer (none from Explore, which has its own)
  tell?: (name: string, shown: PanelShown | null) => void
  // the dashboard view's: opens an exemplar's trace in the trace view
  openTrace?: (traceId: string) => void
  // the dashboard view's: why the menu's Explore opens nothing (Explore reads the cluster chosen in the console, the panel another)
  exploreBlocked?: string
  // the dashboard view's: the variables this panel is built on whose All stands for a cut list (`cutAllNamesFor`)
  cutAll?: string[]
  // what the panel's menu and its graph's time axis do on the view (enlarge, edit, copy the link, ask the chat, zoom)
  actions?: PanelActions
  // the panel editor's preview: told the answer each time one is read (and not on a redraw)
  onRead?: (result: PanelResult | null) => void
  // the panel editor's preview: told the requests the panel sends, whenever they change (the query cards read their state by them)
  onRequests?: (requests: PanelRequest[]) => void
  // the enlarged window's fan-out: told the answer as drawn (after transformations and the top-series cut) when its series or labels change, and the drawing's frames cut to its cell
  onResult?: (result: PanelResult) => void
  // where a query is being written (Explore, the editor's preview): the store's infos are a mark on the header; elsewhere they are read under "Show the queries"
  marksInfos?: boolean
  narrow?: (result: PanelResult) => PanelResult
}

/** The log query the patterns screen reads by: the panel's first log read, for the cluster's default log store (Loki or VictoriaLogs). */
function logExprOf(requests: PanelRequest[]): string | undefined {
  const r = requests.find((q) => q.kind === 'logs')
  return r && r.kind === 'logs' && !r.source ? r.expr : undefined
}

// One panel of the view: its header (title, a sign while a read is on its way, the menu), its body by kind, and what
// it could not draw said in words. It reads only once it is near the screen, while the tab is shown and once its
// width is known.
export default function PanelFrame({ name, panel, title, description, ctx: liveCtx, timezone, syncKey, writeText, tell, openTrace, exploreBlocked, cutAll, actions, onRead, onRequests, onResult, marksInfos, narrow }: PanelFrameProps) {
  const { t } = useTranslation()
  const [nearRef, near] = useNearScreen<HTMLElement>()
  // more than two screens away its drawing is let go (the answer and the size are kept) and drawn again on coming back
  const far = useFarScreen(nearRef)
  // an automatic refresh reaches the panels on the screen one after another, not all at one moment (refreshStagger.ts)
  useOnScreen(liveCtx.dashboard, name, near)
  // (a press of Refresh or another variable value is a person's change, which the panel takes at once)
  const dashCtx = useStaggered(liveCtx, staggerDelay(liveCtx.dashboard, name, liveCtx.refreshMs), `${liveCtx.press ?? 0}|${variablesKey(liveCtx.scope?.variables)}|${JSON.stringify(liveCtx.adhoc ?? [])}`)
  // the panel's own range (relative time, time shift): the dashboard's when it names none
  // a panel given no zone of its own draws in the page's, so its axis and the texts beside it agree
  const published = usePublishedZone()
  const zone = timezone ?? (published || undefined)
  const ctx = ownContext(panel, dashCtx, zone)
  // said in the header: without it a number of yesterday reads as the dashboard's time
  const ownTime = ownTimeWritten(panel, dashCtx.fromMs, dashCtx.toMs, zone)
  const ownTimeText = ownTime ? [
    ownTime.from && t(ownTime.from.startsWith('now') ? 'dashboards.panel.timeSince' : 'dashboards.panel.timeLast', { span: ownTime.from }),
    ownTime.shift && t('dashboards.panel.timeShifted', { span: ownTime.shift }),
  ].filter(Boolean).join(', ') : ''
  // a shift that cannot be read moves nothing: said, so the number is not read as the earlier one
  const shiftUnread = unreadShift(panel)
  const fromUnread = unreadFrom(panel, dashCtx.toMs, zone)
  const compare = compareSpan(panel, ctx.fromMs, ctx.toMs)
  // a panel that has been near keeps its last drawing while it is away; only reads (below) follow `near` as it is now
  const seenRef = useRef(false)
  if (near) seenRef.current = true
  const [bodyRef, width] = useWidth<HTMLDivElement>()
  // the reads take the width once it has held still, or the width of the panel a shared query comes from (the same
  // width gives the same request); the drawing keeps measuring itself
  const settledWidth = useSettled(width)
  // a stat reads one instant value and shares nothing, so the panels that share its query read with their own width
  usePublishWidth(panel.kind === 'stat' ? undefined : sharedWidthKey(dashCtx.dashboard, name), settledWidth)
  const sourceWidth = useSharedWidth(sharedWidthKey(dashCtx.dashboard, sharedWidthSource(panel)))
  const readWidth = sourceWidth ?? settledWidth
  const shown = usePageVisible()
  // the log store of the cluster this dashboard draws (ctx.cluster), not of the one selected or of any cached answer
  const logStore = useLogStore(ctx.cluster)
  const [tableView, setTableView] = useState(false)
  const [showQueries, setShowQueries] = useState(false)
  const titleId = useId()
  const drawn = isDrawn(panel.kind)
  // a text panel and the self-reading kinds (listKinds.ts) send no query of the panel's; the latter read their console route themselves and tell the frame how it went
  const selfRead = isSelfRead(panel.kind)
  const noRead = panel.kind === 'text' || selfRead
  const [self, setSelf] = useState<SelfShown | null>(null)
  // the series of a time series legend the viewer left shown, told to the floating chat as counts
  const [visible, setVisible] = useState<{ shown: number; of: number } | undefined>(undefined)
  // what the viewer changed in the drawing (a pinned tooltip, a sorted legend), told to the floating chat as state
  const [viewer, setViewer] = useState<PanelViewer | undefined>(undefined)
  // a table panel's way to write the table as shown (search, sort) as CSV
  const csvRef = useRef<(() => string | null) | null>(null)
  // the body holds a choice of the viewer's own (a sort, a filter): such a panel is not let go when far away (it would forget it)
  const [dirty, setDirty] = useState(false)
  // a panel with a log query waits for its cluster's store kind: nothing is sent to a store of an unknown kind
  // the same for a TraceQL query (a search or a metrics query), which the cluster's trace store may not read
  const traceStore = useTraceStore(ctx.cluster)
  // the cluster has no store for what every query of this panel reads: its 404 is that, said quietly
  const sources = useObsSources(ctx.cluster, { metrics: false })
  // asked of several clusters (a `*` dashboard's cluster variable): one cluster's sources say nothing of the others'
  const several = (ctx.clusters?.length ?? 0) > 1
  const storeAbsent = !several && storesAbsent(panel, sources)
  // a read held to the person's namespaces: a metric of no namespace label draws nothing, which the empty panel says in general words
  const namespaceLimited = sources.metrics.namespaceLimited
  const waits = storeWaits(panel, logStore, traceStore)
  const { logStoreWaited } = waits
  // a traces panel too waits for the cluster's answer (its features) before it asks, so a cluster with no trace store is never asked
  const traceStoreWaited = waits.traceStoreWaited || (panel.kind === 'traces' && traceStore === null && sources.traces.state === 'unknown')
  // the screen is named for every read of the panel: the comparison's and the pinned values' say it as the panel's own do
  // a query that names a store the cluster does not list is not sent; "Read from the default store" reads it from the default one, on this screen only (nothing is saved)
  // the consent is for the cluster and the names it was given for: another cluster, or other missing names, ask again
  const [defaultReadOn, setDefaultReadOn] = useState<string | null>(null)
  const missingNames: ReadonlyMap<string, string> = several ? new Map<string, string>() : missingSourcesOf(panel, sources)
  const missingKey = `${ctx.cluster}|${[...missingNames.values()].sort().join(',')}`
  const defaultRead = missingNames.size > 0 && defaultReadOn === missingKey
  // the stores the cluster does list for those queries, for the line that says which are there (a cluster that lists none says only what was not sent)
  const storesListed = storesThere(panel, sources, missingNames.keys()).join(', ')
  const readPanel = defaultRead ? withoutSources(panel, new Set(missingNames.keys())) : panel
  // what the stores say of the filters' names: asked only for a panel (or a value's link) with a filter in effect
  const nav = actions?.rowEnv?.nav
  const filterNames = useFilterLabels({
    panel: readPanel, clusters: several ? (ctx.clusters ?? []).map((c) => c.id) : [ctx.cluster], filters: ctx.adhoc, logNames: sources.logs.names,
    loki: !several && logStore === 'loki' && sources.logs.state !== 'off', links: nav?.filters?.length ? nav.offered : undefined,
    notSent: defaultRead ? undefined : missingNames, fromMs: ctx.fromMs, toMs: ctx.toMs, enabled: drawn && !noRead && !storeAbsent && seenRef.current,
  })
  const filterLabels = filterNames.labels
  const readCtx = { ...ctx, ...(filterLabels ? { filterLabels } : {}), logNames: sources.logs.names, screen: ctx.screen ?? (onRead ? 'editor' : 'dashboard'), ...(!defaultRead && missingNames.size > 0 ? { missingSources: missingNames } : {}), storesOff: several ? {} : { logs: sources.logs.state === 'off', traces: sources.traces.state === 'off' }, scrapeIntervals: sources.scrapeIntervals, ...(!several && sources.traces.unread ? { traceListUnread: true } : {}) } as typeof ctx
  // a cluster that answered it has no store for any query of the panel is asked nothing: the panel says so (panelState)
  const requests: PanelRequest[] = drawn && !noRead && !storeAbsent && width > 0 && !logStoreWaited && !traceStoreWaited && !filterNames.waiting && !(several && ONE_CLUSTER_KINDS.includes(panel.kind))
    ? panelRequests(readPanel, { ...readCtx, widthPx: readWidth, logStore: logStore ?? undefined, traceStore: traceStore ?? undefined }) : []
  // a refresh keeps the drawing before while it reads; another variable value, cluster or range keeps nothing of it
  // an opted-in comparison reads the same range one span earlier: the panel's own requests again, only the range-queries
  // of Prometheus, once more for the panel and no more (a panel not on the screen reads none of either)
  const earlier = earlierRequests(readPanel, readCtx, compare, readWidth, { logStore: logStore ?? undefined, traceStore: traceStore ?? undefined }, requests)
  // pinned values (at most six) read the panel's queries once each with that variable value: the same pool and limits
  const pins = pinsOf(panel)
  const pinned = pinnedRequests(readPanel, { ...readCtx, widthPx: readWidth, logStore: logStore ?? undefined, traceStore: traceStore ?? undefined }, requests)
  const view = panelView(panel, { ...ctx, logNames: sources.logs.names, filterLabels })
  const raw = usePanelResult(askedRequests(requests, earlier, pinned), near && shown && width > 0, `${view}|${compare}|${pinned.length}|${defaultRead ? 'default' : ''}`)
  const read = assembleRead(raw, compare, compare > 0 ? t('dashboards.panel.compareLabel', { span: humanDuration(compare / 1000) }) : '', pins, pinned.length)
  // series came back and every value of them is empty (null): the chart would be blank, so the middle says that, as it says an answer of no series
  const allNull = !tableView && DRAWINGS.has(panel.kind) && panelState(read, storeAbsent) === 'shown' && allValuesEmpty(read.result)
  // near the screen, or away with the answer it drew while it was near: that drawing stays, and nothing is read for it
  const drawable = near || (seenRef.current && read.result !== null)
  // a read that takes more than a second can be cancelled from the header; a quick one never shows the button
  const slowRead = useAfter(read.loading || read.refreshing, 1000)
  // the exemplars of its range queries whose toggle is on, under the same gate, with their range and step
  const exemplars = useExemplars(exemplarRequests(panel.kind, several ? [] : requests), near && shown && width > 0)
  const Body = KINDS[panel.kind]
  // the panel editor's preview hands its answer up (to suggest a chart kind and show the automatic range), once per read
  const readAt = read.readAt
  useEffect(() => {
    if (onRead && readAt !== undefined) onRead(read.result)
    // one call per read: the answer's object is new on each render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onRead, readAt])
  // the "p i" key of the view: the query inspector of the panel under the pointer opens or closes
  useEffect(() => listenInspect(document, name, () => setShowQueries((v) => !v)), [name])
  // the "p x" key: the menu's Explore item, run from the key (the address and the way to go there are read when the key comes)
  const exploreKey = useRef<() => void>(() => undefined)
  exploreKey.current = () => {
    const to = exploreKeyTarget(drawn && !noRead ? exploreTarget(requests, logStore === 'victorialogs' ? 'victorialogs' : 'loki', { fromMs: ctx.fromMs, toMs: ctx.toMs }) : null, exploreBlocked)
    if (to) actions?.openExplore?.(to)
  }
  useEffect(() => listenExplore(document, name, () => exploreKey.current()), [name])
  const requestsKey = onRequests ? JSON.stringify(requests.map(requestKey)) : ''
  useEffect(() => {
    if (onRequests) onRequests(requests)
    // one call per change of what is sent: the array is new on each render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onRequests, requestsKey])
  // a read that was slow or big says so on the panel header (readCost.ts); the queries list says each read's cost
  const heavy = drawn && panel.kind !== 'text' ? heavyOf(read.result?.costs) : []
  const costOf = (refId: string, cluster?: string) => read.result?.costs?.find((c) => c.refId === refId && (c.cluster === undefined || c.cluster === cluster))
  // a row of another cluster than the panel's opens nothing in the console, and its cluster is no filter
  const listedEnv = nav && filterLabels ? { ...actions?.rowEnv, nav: { ...nav, filterLabels } } as NonNullable<typeof actions>['rowEnv'] : actions?.rowEnv
  const rowEnv = several && listedEnv ? { ...listedEnv, severalClusters: true as const } : listedEnv
  // its transformations run on the answer read, in the browser: no read of theirs, once per read
  // (and once more when a place table they waited for has arrived)
  const places = useSyncExternalStore(subscribePlaces, placesVersion, placesVersion)
  const transformed = useMemo(
    () => (read.result ? transformResult(read.result, panel.transforms, panel.kind, panel.queries) : null),
    // the answer's object is new on each render: one run per read, and per read of any one of its requests (readKey),
    // not of the oldest alone, since a variable that changes one query reads that one again
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [readAt, read.readKey, compare, pinned.length, panel.transforms, panel.kind, panel.queries, places],
  )
  // the analyses of the panel menu (the view gives them when it may: AI on, the grants held, not the edit mode or the large copy):
  // they work on the series this panel holds; only the range comparison (a press) and the bands (once, when turned on) read
  const [analysisCard, setAnalysisCard] = useState<'compare' | 'trend' | 'versus' | null>(null)
  const [bandsOn, setBandsOn] = useState(false)
  const analysisAsk = actions?.analysis?.ask
  const held = useMemo(
    () => (analysisAsk && panel.kind === 'timeseries' ? seriesOfFrames(read.result?.frames ?? []) : []),
    // the answer's object is new on each render: one run per read
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [analysisAsk, panel.kind, readAt, read.readKey],
  )
  // an analysis reads one cluster's series
  const canAnalyse = !several && !!analysisAsk && analysable(panel, requests, held)
  // one series against the rest compares the series drawn: the expressions' own, not the hidden queries they read
  const drawn4versus = useMemo(() => (analysisCard === 'versus' ? drawnSeries(panel, transformed?.result.frames ?? []) : []), [analysisCard, transformed, panel])
  // how the two other cards write the series read by the queries
  const writing = useMemo(() => (analysisCard === 'compare' || analysisCard === 'trend' ? readWriting(panel, read.result?.frames ?? []) : null), [analysisCard, read.result, panel])
  const baseline = useBaseline(canAnalyse && bandsOn, requests)
  // the health strip: the stretches of the range the panel's own threshold steps judge, from the series it holds (no read)
  const [healthOn, setHealthOn] = useState(false)
  const healthOffer = canAnalyse && healthOffered(panel.fieldDefaults?.thresholds, held, thresholdsShownOf(customOf(panel)) !== 'off')
  const healthSegs = useMemo(() => (healthOffer && healthOn ? healthSegments(held, panel.fieldDefaults?.thresholds) : []), [healthOffer, healthOn, held, panel.fieldDefaults?.thresholds])
  const bands = useMemo(() => (canAnalyse && (bandsOn || healthOn) ? [...(bandsOn ? bandsOf(held, baseline) : []), ...(healthOffer && healthOn ? healthBands(healthSegs) : [])] : NO_BANDS), [canAnalyse, bandsOn, healthOn, healthOffer, healthSegs, held, baseline])
  const menuActions: PanelActions = canAnalyse && analysisAsk
    ? { ...actions, analysis: { ask: analysisAsk, compare: () => setAnalysisCard('compare'), bands: { on: bandsOn, toggle: () => setBandsOn((v) => !v) }, trend: () => setAnalysisCard('trend'), versus: () => setAnalysisCard('versus'),...(healthOffer ? { health: { on: healthOn, toggle: () => setHealthOn((v) => !v) } } : {}) } }
    : { ...actions, analysis: undefined }
  // after "Read from the default store" the explanation reads what is drawn: those queries without the store's name
  const explain = actions?.explain
  // and it writes its queries as this panel does: the stores' kinds and the label names it was told
  if (explain) menuActions.explain = () => explain(defaultRead ? [...missingNames.keys()] : undefined, { ...(filterLabels ? { filterLabels } : {}), ...(logStore ? { logStore } : {}), ...(traceStore ? { traceStore } : {}) })
  const askAnalysis = analysisAsk ? () => analysisAsk(t('dashboards.analysis.askDraft', { title: title || name, interpolation: { escapeValue: false } })) : undefined
  // frames came back and none holds a number, for a kind that draws numbers: the table shows what it got, the editor suggests kinds
  const noNumbers = noNumericField(read.result, panel.kind)
  // a transformation left tables with no time field for a kind that draws over time: the drawing's x is row numbers
  const timeless = timelessQueries(transformed?.result, panel.kind, (panel.queries ?? []).map((q) => q.refId))
  const noTime = timeless.all
  // the clusters that gave nothing, said under what the others gave
  const clusterNotes = read.clusterNotes ?? []
  const clusterLine = (n: ClusterNote) => t(CLUSTER_NOTES[n.kind], { cluster: n.name, reason: n.text, count: n.seconds, context: n.seconds === undefined ? undefined : 'after' })
  const failedClusters = clusterNotes.map((n) => (n.oldSince === undefined ? clusterLine(n) : t('dashboards.panel.clusterOldTold', { note: clusterLine(n) })))
  // one number (or grid) of several clusters' series says so
  const addedUp = several && read.result ? clustersAdded(panel, read.result.frames) : 0
  const added = addedUp > 1 ? [t('dashboards.panel.clustersAdded', { count: addedUp })] : []
  // a heatmap whose clusters are not added up draws that sentence instead of cells: the AI is told it too
  const apart = several && panel.kind === 'heatmap' && read.result && isLeBuckets(panel, read.result.frames) && leDiffers(read.result.frames)
    ? [t(`dashboards.chart.heatNote.${read.result.moreSeries > 0 ? 'leCapped' : 'leDiffer'}`)]
    : []
  const notes = [...added, ...(filterNames.unread ? [t('dashboards.panel.filterNamesUnread')] : []), ...panelNotes(t, panel, requests, read.result, exemplars, showQueries, transformed?.run ?? null, transformed?.exprFailed ?? [], timeless)]
  // a later read failed and the answer before stays drawn: the panel says so, with why and how old it is
  const stale = drawn && !noRead && drawable && width > 0 ? staleDrawing(read) : null

  // the header's sign of a read that did not go through: failed or refused in red, a limit or a refresh that failed in yellow
  const state = panelState(read, storeAbsent)
  const reasonText = read.error ? errorText(read.error) : ''
  const statusIcon = drawn && !noRead && read.error && state !== 'no_store'
    ? { state, warn: state === 'limited' || state === 'too_heavy' || state === 'refresh_failed', text: state === 'refused' ? t('dashboards.panel.noPermission', { reason: reasonText }) : state === 'too_heavy' ? t('dashboards.panel.tooHeavy', { reason: reasonText }) : state === 'limited' ? t('dashboards.panel.limited', { reason: reasonText }) : t('dashboards.panel.failed', { reason: reasonText }) }
    : null
  // a panel with no title and no description draws no header line: its menu and marks show over its corner while the pointer or focus is on the panel (the editor's preview and a panel that failed keep the header)
  const headless = !title.trim() && !description && !statusIcon && !onRead
  // a grant limited to namespaces reads their series alone: a number drawn from them is not the cluster's
  // a grant held to namespaces narrows log and trace reads too, on a cluster with or without a metrics store
  const granted = namespaceLimited || !!sources.grantLimited
  const scoped = !several && requests.some((r) => (r.kind === 'prometheus' ? namespaceLimited : granted && (r.kind === 'logMetric' || r.kind === 'traceMetric'))) && (read.result?.frames.length ?? 0) > 0
  // the corner of a headless panel stays showing while it marks something of the drawing (a time of its own, a warning)
  const marked = scoped || !!ownTimeText || !!shiftUnread || !!fromUnread || (cutAll?.length ?? 0) > 0 || heavy.length > 0 || (read.result?.warnings?.length ?? 0) > 0 || (!!marksInfos && (read.result?.infos?.length ?? 0) > 0)
  // "Use description as subtitle": the description is written under the title, not behind an icon (the panel's ext.descriptionAsSubtitle)
  const subtitle = !!description && subtitleOn(panel)
  // what the metrics store said about the answer drawn (Prometheus' warnings): a yellow mark on the header, the texts on hover
  const storeWarnings = drawn && !noRead ? (read.result?.warnings ?? []).map((w) => storeWarningText(t, w)) : []
  // what it remarked about the query (its infos, which "may or may not be false positives" and come with every read of the query)
  const storeInfos = drawn && !noRead ? read.result?.infos ?? [] : []
  // the menu's CSV is written from the answer on the press, not made on each drawing
  const hasData = drawn && drawsSomething(read.result)

  const fixedCanvas = panel.kind === 'canvas' && !(panel.queries ?? []).some((q) => isExpression(q) || (!q.hide && q.expr?.trim()))
  // the answer of the cluster's features is not in: nothing is asked yet, which is no "No data"
  const waitingStores = logStoreWaited || traceStoreWaited || filterNames.waiting
  const ownTimeTold = { ...(shiftUnread ? { time_shift_not_applied: shiftUnread } : {}), ...(fromUnread ? { relative_time_not_applied: fromUnread } : {}), ...(ownTime ? { own_time: { ...(ownTime.from ? { relative: ownTime.from } : {}), ...(ownTime.shift ? { shift: ownTime.shift } : {}), from: new Date(ctx.fromMs).toISOString(), to: new Date(ctx.toMs).toISOString() } } : {}) }
  // what it tells, as JSON so that an equal state of a new render tells nothing again
  const told = !tell ? '' : JSON.stringify(
    !drawn ? { title, kind: panel.kind, state: 'not_drawn' }
      : panel.kind === 'text' || fixedCanvas ? { title, kind: panel.kind, state: 'text' }
        : several && ONE_CLUSTER_KINDS.includes(panel.kind) ? { title, kind: panel.kind, state: 'not_read' }
        : selfRead ? { title, kind: panel.kind, ...(near && shown && self ? self : { state: 'not_read' }) }
        // away from the screen with the range moved on (a read is due, none is made): what it drew is not the answer of now
        : !drawable || width === 0 || waitingStores || (!near && read.refreshing) ? { title, kind: panel.kind, state: 'not_read', ...ownTimeTold, ...documentQueriesShown(panel.queries) }
          : { ...ownTimeTold, ...panelShown(read, title, panel.kind, requests, panel, storeAbsent, { missing: [...missingNames.keys()], defaultRead }), ...(failedClusters.length + added.length + apart.length > 0 ? { cluster_notes: [...failedClusters, ...added, ...apart] } : {}), ...(visible && !read.staleClusters ? { visible_series: visible } : {}), ...(viewer && Object.keys(viewer).length > 0 ? { viewer } : {}) },
  )
  useEffect(() => {
    if (tell && told) tell(name, JSON.parse(told) as PanelShown)
  }, [tell, name, told])
  useEffect(() => () => tell?.(name, null), [tell, name])

  let body
  if (panel.libraryPanel?.missing || panel.libraryPanel?.tooLarge) {
    // the library panel's content was not given: the panel says why, not "No data", which would say a query ran
    body = <p className="text-xs text-fg-neutral-muted" data-testid="panel-library-unread">{panel.libraryPanel.tooLarge ? t('dashboards.library.panelTooLarge') : t('dashboards.library.panelMissing')}</p>
  } else if (!drawn) {
    const plugin = (panel.ext ?? {}).type
    body = <p className="text-xs text-fg-neutral-muted" data-testid="panel-not-drawn">{panel.kind === 'unsupported' ? t('dashboards.panel.plugin', { id: typeof plugin === 'string' ? plugin : '-' }) : t('dashboards.panel.notDrawn', { kind: panel.kind })}</p>
  } else if (panel.kind === 'text') {
    body = <Body panel={panel} title={title} result={EMPTY} fromMs={ctx.fromMs} toMs={ctx.toMs} writeText={writeText} />
  } else if (several && ONE_CLUSTER_KINDS.includes(panel.kind) && !fixedCanvas) {
    // none of the clusters is picked for the person
    body = <p className="text-xs text-fg-neutral-muted" data-testid="panel-one-cluster">{t('dashboards.panel.selectOneCluster')}</p>
  } else if (selfRead) {
    body = <Body panel={panel} title={title} result={EMPTY} fromMs={ctx.fromMs} toMs={ctx.toMs} writeText={writeText} cluster={ctx.cluster} active={near && shown} live={ctx.live} nowMs={ctx.nowMs} onSelf={setSelf} rowEnv={rowEnv} onZoom={actions?.zoom} />
  } else if (fixedCanvas) {
    // a canvas of fixed shapes and texts has no query to wait for (none, or only the empty one Grafana leaves): it draws its elements, not "No data"
    body = <Body panel={panel} title={title} result={EMPTY} fromMs={ctx.fromMs} toMs={ctx.toMs} cluster={ctx.cluster} rowEnv={rowEnv} />
  } else if (!drawable || width === 0 || waitingStores) {
    body = <p className="text-xs text-fg-neutral-muted" data-testid="panel-waiting">{filterNames.waiting ? t('dashboards.panel.loading') : ''}</p>
  } else if (far && !near && !dirty && visible === undefined) {
    // the chart's canvas is let go; the answer stays in the read's cache and the body below it keeps its size
    body = <div className="h-full" data-testid="panel-far" />
  } else if (transformed?.run?.waiting && !stale) {
    // the place table its transformations need is still on the way: no result half made is drawn
    body = <p className="text-xs text-fg-neutral-muted" data-testid="panel-waiting">{t('dashboards.panel.loading')}</p>
  } else if (stale || (read.result && panelState(read, storeAbsent) === 'shown' && !allNull)) {
    const kept = stale ? stale.result : read.result as PanelResult
    const drawnResult = topSeriesOf(resultToDraw(kept, read.result, transformed), Number((panel.ext ?? {}).topSeries) || 0)
    const result = narrow ? narrow(drawnResult) : drawnResult
    body = (
      <PanelBoundary resetKey={result}>
        {onResult && <FanReport result={drawnResult} onResult={onResult} />}
        {tableView && framesTableOf(panel.kind) ? <FramesTable panel={panel} title={title} result={result} /> : <Body panel={panel} title={title} result={result} key={zone ?? ''} fromMs={ctx.fromMs} toMs={ctx.toMs} timezone={zone} syncKey={syncKey} tableView={tableView} writeText={writeText} cluster={ctx.cluster} variablesKey={variablesKey(ctx.scope?.variables)} exemplars={exemplars} openTrace={openTrace} onZoom={actions?.zoom} lineLink={actions?.lineLink} focusLine={actions?.focusLine} logExpr={logExprOf(requests)} readOlder={olderReader(requests)} area={actions?.area} logStore={logStore === 'victorialogs' ? 'victorialogs' : undefined} rowEnv={rowEnv} annotations={actions?.annotations} analysisBands={bands} onVisible={setVisible} onDirty={setDirty} csvRef={csvRef} onViewer={setViewer} />}
      </PanelBoundary>
    )

  } else {
    // a trace ID the store does not hold: a 404, or an answer with no spans
    // (a cluster with no trace store holds no trace: that is said as the missing store, not as a missing trace)
    const traceMissing = panel.kind === 'traces' && requests.some((r) => r.kind === 'trace') && !storeAbsent
      && (isTraceNotFound(statusOf(read.error), errorText(read.error)) || (!read.error && !!read.result && (read.result.trace?.spans.length ?? 0) === 0))
    body = <ReadNote panel={panel} read={read} onQueries={showQueries ? undefined : () => setShowQueries(true)} skipped={allSkipped(requests) ? skippedNotes(t, requests) : []} sent={sentCount(requests)} why={requests.some((r) => r.kind !== 'skipped' && r.kind !== 'trace') ? { ...whyOf(readCtx, requests), limited: namespaceLimited, view: `${ctx.range ? view : `${view}|${ctx.fromMs}|${ctx.toMs}`}|${JSON.stringify(requests.map((r) => ['source' in r ? r.source : '', 'namespace' in r ? r.namespace : '', 'namespaces' in r ? r.namespaces : '']))}` } : undefined} traceStore={traceMissing ? (traceStore && traceStore !== 'unreadable' ? traceStore : 'trace store') : undefined} storeAbsent={storeAbsent} onFix={actions?.fix} range={{ fromMs: ctx.fromMs, toMs: ctx.toMs }} sentQueries={sentQueriesOf(requests)} storeEmpty={storeEmptyOf(requests)} limited={namespaceLimited && requests.some((r) => r.kind === 'prometheus')} scopedStore={granted} allNull={allNull} />
  }

  // the alarm-only view: a panel with a series past its first threshold step stays sharp, the others are dim until hovered
  const alarmOnly = useContext(AlarmOnlyContext)
  const alarm = drawn && !noRead && panel.kind !== 'text' ? alarmOf(panel, read.result) : 'unknown'
  const dim = alarmOnly && alarm === 'off'
  return (
    <section
      ref={nearRef}
      {...(headless ? { 'aria-label': name } : { 'aria-labelledby': titleId })}
      className={`group/panel relative flex h-full min-h-0 flex-col overflow-hidden rounded-xl border ${(panel.ext ?? {}).transparent === true ? 'border-transparent bg-transparent' : 'border-(--ui-card-border) bg-bg-layer-default'}${dim ? ' opacity-40 transition-opacity hover:opacity-100 focus-within:opacity-100 motion-reduce:transition-none' : ''}`}
      data-alarm={alarmOnly ? alarm : undefined}
      data-transparent={(panel.ext ?? {}).transparent === true ? 'true' : undefined}
      data-testid="dashboard-panel"
      data-panel={name}
      data-kind={panel.kind}
    >
      <header className={headless ? `absolute right-1 top-1 z-10 flex min-h-6 items-center gap-1.5 rounded-md bg-bg-layer-default/90 px-1${marked ? '' : ' opacity-0 transition-opacity hover:opacity-100 focus-within:opacity-100 group-hover/panel:opacity-100 motion-reduce:transition-none'} [@media(hover:none)]:opacity-100` : 'flex min-h-8 items-center gap-1.5 px-3 pt-1.5'} data-headless={headless ? 'true' : undefined}>
        <h2 id={titleId} className={headless ? 'sr-only' : 'min-w-0 truncate text-sm font-bold text-fg-neutral'} title={readTitle(description || title, readAt, t('dashboards.panel.readAt', { time: readAt ? formatTime(readAt) : '' }))}>{title || ' '}</h2>
        {description && !subtitle && <HelpBubble aria-label={description} title={title || name} description={description} trigger={<Info aria-hidden className="h-3.5 w-3.5" />} testId="panel-description-icon" />}
        <span className="flex-1" />
        {scoped && <span className="shrink-0 text-xs text-fg-neutral-muted" title={t('dashboards.panel.scopedHint')} data-testid="panel-scoped">{t('dashboards.panel.scoped')}</span>}
        {ownTimeText && <span className="min-w-0 max-w-[50%] truncate text-xs text-fg-neutral-muted" title={t('dashboards.panel.ownTime', { time: ownTimeText })} data-testid="panel-own-time">{ownTimeText}</span>}
        {fromUnread && <span className="min-w-0 max-w-[50%] truncate text-xs text-fg-warning" title={t('dashboards.panel.timeFromNotApplied', { span: fromUnread })} data-testid="panel-from-unread">{t('dashboards.panel.timeFromNotApplied', { span: fromUnread })}</span>}
        {shiftUnread && <span className="min-w-0 max-w-[50%] truncate text-xs text-fg-warning" title={t('dashboards.panel.timeShiftNotApplied', { span: shiftUnread })} data-testid="panel-shift-unread">{t('dashboards.panel.timeShiftNotApplied', { span: shiftUnread })}</span>}
        {panel.libraryPanel && (
          <span className="shrink-0 text-fg-neutral-muted" title={t('dashboards.library.badge', { name: panel.libraryPanel.name ?? '', count: panel.libraryPanel.uses ?? 0 })} data-testid="panel-library-icon"><Library aria-hidden className="h-3.5 w-3.5" /></span>
        )}
        {actions?.filterBadge && (
          <span className="flex shrink-0 items-center gap-0.5 text-xs text-fg-neutral-muted" title={actions.filterBadge.text} data-testid="panel-filter-badge" data-count={actions.filterBadge.count}>
            <Funnel aria-hidden className="h-3.5 w-3.5" />
            {actions.filterBadge.count}
            <span className="sr-only">{actions.filterBadge.text}</span>
          </span>
        )}
        {statusIcon && (
          <span className={`shrink-0 ${statusIcon.warn ? 'text-fg-warning-contrast' : 'text-fg-critical'}`} title={statusIcon.text} data-testid="panel-status-icon" data-state={statusIcon.state}>
            {statusIcon.warn ? <TriangleAlert aria-hidden className="h-3.5 w-3.5" /> : <CircleAlert aria-hidden className="h-3.5 w-3.5" />}
          </span>
        )}
        {storeWarnings.length > 0 && (
          <span className="shrink-0 text-fg-warning-contrast" title={t('dashboards.panel.storeWarnings', { warnings: storeWarnings.join('\n') })} data-testid="panel-warnings-icon" data-count={storeWarnings.length}>
            <TriangleAlert aria-hidden className="h-3.5 w-3.5" />
            <span className="sr-only">{t('dashboards.panel.storeWarnings', { warnings: storeWarnings.join('\n') })}</span>
          </span>
        )}
        {marksInfos && storeInfos.length > 0 && (
          <span className="shrink-0 text-fg-neutral-muted" title={t('dashboards.panel.storeInfos', { infos: storeInfos.join('\n') })} data-testid="panel-infos-icon" data-count={storeInfos.length}>
            <Info aria-hidden className="h-3.5 w-3.5" />
            <span className="sr-only">{t('dashboards.panel.storeInfos', { infos: storeInfos.join('\n') })}</span>
          </span>
        )}
        {cutAll !== undefined && cutAll.length > 0 && (
          <span className="shrink-0 text-fg-warning-contrast" title={t('dashboards.panel.valuesCut', { names: cutAll.join(', ') })} data-testid="panel-values-cut" data-names={cutAll.join(',')}>
            <TriangleAlert aria-hidden className="h-3.5 w-3.5" />
            <span className="sr-only">{t('dashboards.panel.valuesCut', { names: cutAll.join(', ') })}</span>
          </span>
        )}
        {heavy.length > 0 && (
          <span className="shrink-0 text-fg-warning-contrast" title={t('dashboards.panel.heavy', { seconds: secondsText(heavy[0].ms), points: heavy[0].points, series: heavy[0].series })} data-testid="panel-heavy" data-ms={heavy[0].ms} data-points={heavy[0].points}>
            <Timer aria-hidden className="h-3.5 w-3.5" />
            <span className="sr-only">{t('dashboards.panel.heavy', { seconds: secondsText(heavy[0].ms), points: heavy[0].points, series: heavy[0].series })}</span>
          </span>
        )}
        {read.refreshing && <ProgressCircle aria-hidden size={14} tone="neutral" data-testid="panel-refreshing" />}
        {slowRead && read.cancel && (
          <IconButton size="tiny" className="shrink-0" onClick={read.cancel} title={t('dashboards.panel.cancel')} aria-label={t('dashboards.panel.cancel')} data-testid="panel-cancel" icon={<X aria-hidden className="h-3.5 w-3.5" />} />
        )}
        <PanelMenu
          tableView={tableView}
          canTable={hasTableView(panel.kind)}
          showQueries={showQueries}
          onTable={() => setTableView((v) => !v)}
          onQueries={() => setShowQueries((v) => !v)}
          explore={drawn && !noRead ? exploreTarget(requests, logStore === 'victorialogs' ? 'victorialogs' : 'loki', { fromMs: ctx.fromMs, toMs: ctx.toMs }) : null}
          exploreBlocked={exploreBlocked}
          onCsv={hasData ? () => { const text = csvRef.current?.() ?? csvOf(read.result); if (text) saveCsv(text, csvName(title || name)) } : null}
          actions={menuActions}
          label={t('dashboards.panel.menu', { title: title || name })}
        />
      </header>
      {description && (subtitle
        ? <p className="truncate px-3 text-xs text-fg-neutral-muted" title={description} data-testid="panel-subtitle">{description}</p>
        : <p className="sr-only">{description}</p>)}
      {stale && <StaleNote read={read} readAt={stale.readAt} />}
      <div ref={bodyRef} className="min-h-0 flex-1 px-3 pb-2 pt-1" data-panel-body="">{body}</div>
      {missingNames.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 px-3 pb-2 text-xs text-fg-neutral-muted" data-testid="panel-source-missing" data-default-read={defaultRead ? 'true' : undefined}>
          <span>{t(defaultRead ? 'dashboards.panel.sourceDefaultRead' : storesListed === '' ? 'dashboards.panel.sourceMissingNoList' : 'dashboards.panel.sourceMissing', { sources: [...new Set(missingNames.values())].join(', '), there: storesListed })}</span>
          <ActionButton size="xsmall" onClick={() => setDefaultReadOn(defaultRead ? null : missingKey)} data-testid="panel-read-default-source">{t(defaultRead ? 'dashboards.panel.sourceUndoDefault' : 'dashboards.panel.readDefaultSource')}</ActionButton>
        </div>
      )}
      {healthOffer && healthOn && healthSegs.length > 0 && (
        <div className="px-3 pb-2">
          <HealthStrip segments={healthSegs} title={title || name} ask={analysisAsk} onPick={actions?.zoom ? (r) => actions.zoom?.(r.from * 1000, r.to * 1000) : undefined} />
        </div>
      )}
      {(clusterNotes.length > 0 || notes.length > 0 || showQueries) && (
        <div className="max-h-[40%] overflow-auto border-t border-stroke-neutral-muted px-3 py-1 text-xs text-fg-neutral-muted [[data-fit-height]_&]:max-h-48" data-testid="panel-notes">
          {clusterNotes.map((n) => <ClusterLine key={n.cluster} text={clusterLine(n)} since={n.oldSince} />)}
          {notes.map((n) => <p key={n}>{n}</p>)}
          {(allValuesEmpty(read.result) || noNumbers || noTime) && DRAWINGS.has(panel.kind) && !tableView && <ActionButton size="xsmall" onClick={() => setTableView(true)} data-testid="panel-empty-table">{t('dashboards.panel.showTable')}</ActionButton>}
          {noNumbers && actions?.suggest && <ActionButton size="xsmall" onClick={actions.suggest} data-testid="panel-empty-suggest">{t('dashboards.panel.openSuggestions')}</ActionButton>}
          {showQueries && requests.map((r) => {
            const of = r.kind === 'prometheus' && r.clusterName !== undefined ? { id: r.cluster, name: r.clusterName } : undefined
            const cost = costOf(r.refId, of?.id)
            return (
            <Fragment key={`${r.refId} ${of?.id ?? ''}`}>
              <p className="font-mono [overflow-wrap:anywhere]" data-testid="panel-query">
                {r.refId}{of ? ` · ${of.name}` : ''}: {'expr' in r ? r.expr : '-'}{r.kind === 'prometheus' || r.kind === 'traceMetric' || (r.kind === 'logMetric' && !r.instant) ? ` (step ${r.step}s)` : ''}
                {cost && <span className="block text-fg-neutral-muted" data-testid="panel-query-cost">{queryCostText(t, cost)}</span>}
              </p>
              {r.kind === 'prometheus' && heavy.some((c) => c.refId === r.refId && c.cluster === of?.id) && (
                <div className="mb-1">
                  <AskNote
                    request={() => ({ task: 'suggest_cost', note: costNote({ cost, expr: r.expr, stepSeconds: r.step, rangeSeconds: Math.round((ctx.toMs - ctx.fromMs) / 1000), minStep: panel.queries?.find((q) => q.refId === r.refId)?.minStep }) })}
                    label={t('dashboards.ai.cells.suggestCost')} testId={`panel-query-ai-${r.refId}`}
                  />
                </div>
              )}
            </Fragment>
            )
          })}
          {showQueries && storeInfos.length > 0 && <p className="whitespace-pre-line [overflow-wrap:anywhere]" data-testid="panel-infos">{t('dashboards.panel.storeInfos', { infos: storeInfos.join('\n') })}</p>}
          {showQueries && <QueryInspector inspect={inspectOf(askedRequests(requests, earlier, pinned), read.result, readAt, transformed?.run ?? null)} panelJson={panelJsonOf(panel)} cluster={ctx.cluster} />}
        </div>
      )}
      {analysisCard === 'compare' && <CompareCard input={{ cluster: ctx.cluster, dashboardId: ctx.dashboard ?? '', requests }} title={title || name} writing={writing?.ofQuery} onAsk={askAnalysis} onClose={() => setAnalysisCard(null)} />}
      {analysisCard === 'trend' && <TrendCard trends={trendsOf(held, limitOf(panel))} title={title || name} writing={writing?.ofSeries} onAsk={askAnalysis} onClose={() => setAnalysisCard(null)} />}
      {analysisCard === 'versus' && <VersusCard series={drawn4versus} title={title || name} moreSeries={read.result?.moreSeries} onAsk={analysisAsk} onClose={() => setAnalysisCard(null)} />}
    </section>
  )
}

const EMPTY = { frames: [], moreSeries: 0, logs: [], logsTruncated: false }

/** What the "why is it empty" button reads: the panel's queries as sent, and the filters in effect with the range and source its label reads follow. */
function whyOf(ctx: { cluster: string; fromMs: number; toMs: number; adhoc?: AdhocFilter[]; logNames?: LogNames; filterLabels?: FilterLabels }, requests: PanelRequest[]): WhyProps {
  const prom = requests.filter((r) => r.kind === 'prometheus')
  const source = prom[0] && 'source' in prom[0] ? prom[0].source : undefined
  return {
    cluster: ctx.cluster,
    exprs: prom.map((r) => ('expr' in r ? r.expr : '')),
    filters: ctx.logNames ? inMetricNames(ctx.adhoc ?? [], ctx.logNames, ctx.filterLabels?.metricsLack.get(source ?? '')) : ctx.adhoc ?? [],
    source,
    since: whySince(ctx.fromMs, ctx.toMs, Date.now()),
    span: Math.round((ctx.toMs - ctx.fromMs) / 1000),
    queries: requests,
  }
}

/** The line a panel shows in place of an answer it has not drawn: why, in the words of its state (panelState). */
// skipped: the reasons of requests that were not sent, said here when none was; traceStore: the trace store a trace
// ID was asked of when it holds no such trace. "No data" is for a read that came back with nothing.
// range: the span the read asked; sentQueries: what was sent (an error block lists it); storeEmpty: a log or trace search
// that found nothing
export function ReadNote({ panel, read, onQueries, skipped = [], sent = 0, traceStore, why, storeAbsent = false, onFix, range, sentQueries = [], storeEmpty, limited = false, scopedStore = false, allNull = false }: { allNull?: boolean; scopedStore?: boolean; panel: Panel; read: PanelRead; onQueries?: () => void; skipped?: string[]; sent?: number; traceStore?: string; why?: WhyProps; storeAbsent?: boolean; onFix?: () => void; range?: { fromMs: number; toMs: number }; sentQueries?: { refId: string; expr: string }[]; storeEmpty?: StoreEmpty | null; limited?: boolean }) {
  const { t } = useTranslation()
  const common = useCommonReason()
  const state = panelState(read, storeAbsent)
  const reason = read.error ? errorText(read.error) : ''
  const wait = state === 'limited' ? retryAfterSeconds(read.error) : null
  // a read limit's Retry-After counts from the answer: Try again waits it out
  const left = useCountdown(wait !== null && read.errorAt ? read.errorAt + wait * 1000 : null)
  // the reason the dashboard's head already says is not said again: the panel keeps its buttons
  const said = reason !== '' && reason === common
  const fix = onFix ? <ActionButton size="xsmall" onClick={onFix} data-testid="panel-fix-ai">{t('dashboards.ai.fix')}</ActionButton> : null
  const block = (tone: 'failed' | 'quiet', text: string, testId: string, extra: Record<string, string | number> = {}, retry = false, foot: ReactNode = null) => (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-2" data-testid="panel-notice">
      <p className={`flex items-start justify-center gap-1.5 text-center text-xs [overflow-wrap:anywhere] ${tone === 'failed' ? 'text-fg-critical' : 'text-fg-neutral-muted'}`} data-testid={testId} {...extra}>
        {tone === 'failed' && <CircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
        {text}
      </p>
      {(retry || onQueries || foot) && (
        <div className="flex flex-wrap items-start justify-center gap-2 [&>[data-testid=panel-empty-why]]:-order-1 [&>[data-testid=panel-empty-why]]:w-full [&>p]:w-full">
          {retry && read.retry && <ActionButton size="xsmall" disabled={left > 0} onClick={read.retry} data-testid="panel-retry">{left > 0 ? t('dashboards.issue.retryIn', { seconds: left }) : t('dashboards.issue.retry')}</ActionButton>}
          {onQueries && <ActionButton size="xsmall" onClick={onQueries} data-testid="panel-notice-queries">{t('dashboards.panel.showQueries')}</ActionButton>}
          {foot}
        </div>
      )}
    </div>
  )
  // the status the server answered with and the queries sent, folded under an error (nothing of the answer's body)
  const status = statusOf(read.error)
  const errorDetail = sentQueries.length > 0 || status !== undefined ? (
    <Accordion title={t('dashboards.panel.errorDetail')} className="w-full text-center text-xs text-fg-neutral-muted [&>summary]:min-h-8 [&>summary]:justify-center [&>summary]:py-1.5 [&>summary>span]:flex-none" data-testid="panel-error-detail">
      {status !== undefined && <p data-testid="panel-error-status">{t('dashboards.panel.errorStatus', { status })}</p>}
      {sentQueries.map((q) => <p key={q.refId} className="font-mono [overflow-wrap:anywhere]" data-testid="panel-error-query">{q.refId}: {q.expr}</p>)}
    </Accordion>
  ) : null
  // an empty log or trace search says what may be behind it and what to try; the span it searched comes with it
  const emptyWhy = storeEmpty ? (
    <div className="text-center text-xs text-fg-neutral-muted" data-testid="panel-empty-why" data-kind={storeEmpty}>
      <p>{t(`dashboards.panel.empty.${storeEmpty}`)}</p>
      {scopedStore && <p data-testid="panel-empty-limited">{t('dashboards.panel.empty.limited')}</p>}
      {range && <p data-testid="panel-empty-range">{t('dashboards.panel.empty.range', { from: dataTime(range.fromMs), to: dataTime(range.toMs) })}</p>}
    </div>
  ) : null
  // the reason a read was not made, or a trace is not there, is what the middle says; not "No data"
  if (traceStore && (state === 'failed' || state === 'no_data')) return block('quiet', t('dashboards.panel.traceNotFound', { store: traceStore }), 'panel-trace-not-found')
  if (skipped.length > 0 && state === 'no_data') return block('quiet', skipped.join(' '), 'panel-skipped')
  // a search that matched spans outside the person's scope did not find nothing
  if (read.result?.hiddenSpans && state === 'no_data') return block('quiet', t('dashboards.traces.hiddenSpans', { count: read.result.hiddenSpans }), 'panel-traces-hidden')
  switch (state) {
    case 'limited':
      // the server's words say the limit; Retry-After, when sent, says when the next read is taken
      return block('quiet', said ? t('dashboards.issue.same') : wait === null ? t('dashboards.panel.limited', { reason }) : t('dashboards.panel.limitedFor', { reason, seconds: wait }), 'panel-limited', { 'data-retry-after': wait ?? '' }, true)
    case 'too_heavy':
      // the metrics store stopped the query at its limit, or the pool refused an answer of more than 500,000 samples: the server's reason says which, and what to change is the range, step or selector, with the AI's fix beside it
      return block('quiet', said ? t('dashboards.issue.same') : t('dashboards.panel.tooHeavy', { reason }), 'panel-too-heavy', { 'data-status': status ?? '' }, true, <>{fix}{errorDetail}</>)
    case 'refused':
    case 'failed':
    case 'refresh_failed':
      return block('failed', said ? t('dashboards.issue.same') : state === 'refused' ? t('dashboards.panel.noPermission', { reason }) : t('dashboards.panel.failed', { reason }), 'panel-error', { 'data-status': status ?? '', 'data-state': state }, status !== 409, <>{state === 'failed' ? fix : null}{errorDetail}</>)
    case 'cancelled':
      return block('quiet', t('dashboards.panel.cancelled'), 'panel-cancelled', {}, true)
    case 'no_prometheus':
      return block('quiet', t('dashboards.panel.noPrometheus'), 'panel-no-prometheus')
    case 'no_store': {
      // the cluster has no such store: a quiet line, no red sign, nothing to try again
      const which = missingStoreOf(panel, read.error)
      return block('quiet', which === 'traces' ? t('dashboards.panel.noTraceStore') : t('dashboards.panel.noLogStore'), 'panel-no-store', { 'data-store': which })
    }
    case 'out_of_scope':
      // the metric names are the query pool's (outOfScope): none the server did not send
      return block('quiet', t('dashboards.panel.outOfScope', { metrics: (read.result?.outOfScope ?? []).join(', ') }), 'panel-out-of-scope')
    case 'loading':
      return <p className="text-xs text-fg-neutral-muted" data-testid="panel-waiting">{read.loading ? t('dashboards.panel.loading') : ''}</p>
    default:
      if (allNull) return block('quiet', panel.fieldDefaults?.noValue || t('dashboards.panel.allNullBody'), 'panel-all-null', {}, false, <>{emptyWhy}{fix}{why ? <WhyEmpty key={why.view} {...why} /> : null}</>)
      return block('quiet', panel.fieldDefaults?.noValue || (sent > 0 ? t('dashboards.panel.noDataSent', { count: sent }) : t('dashboards.panel.noData')), 'panel-no-data', {}, false, state === 'no_data' ? <>{limited && why ? <p className="text-center text-xs text-fg-neutral-muted" data-testid="panel-no-data-limited">{t('dashboards.panel.noDataLimited')}</p> : null}{emptyWhy}{fix}{why ? <WhyEmpty key={why.view} {...why} /> : null}</> : null)
  }
}

/**
 * The line over a drawing kept after a later read failed, as Monitoring's tabs say it of their rows: that the refresh
 * failed, or met the read limit with when the next read can go, why in the server's words, and how old the drawing is,
 * on a clock of its own so the age moves without drawing the panel again.
 */
export function StaleNote({ read, readAt }: { read: PanelRead; readAt: number }) {
  const { t } = useTranslation()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const age = humanDuration(Math.max(0, now - readAt) / 1000)
  const reason = read.error ? errorText(read.error) : ''
  const limited = statusOf(read.error) === 429
  const wait = limited ? retryAfterSeconds(read.error) : null
  return (
    <p
      className="px-3 text-xs text-fg-warning-contrast break-words"
      data-testid="panel-stale"
      data-state={limited ? 'limited' : 'refresh_failed'}
      data-read-at={new Date(readAt).toISOString()}
      data-retry-after={wait ?? ''}
    >
      {!limited ? t('dashboards.panel.staleFailed', { age, reason })
        : wait === null ? t('dashboards.panel.staleLimited', { age, reason })
          : t('dashboards.panel.staleLimitedFor', { age, reason, seconds: wait })}
    </p>
  )
}

// these draw one cluster: the three that read it themselves, and the two that pick a series by its name alone
const ONE_CLUSTER_KINDS: readonly string[] = ['alertlist', 'issues', 'nodeGraph', 'candlestick', 'canvas']

const CLUSTER_NOTES = {
  refused: 'dashboards.panel.clusterRefused',
  unreachable: 'dashboards.panel.clusterUnreachable',
  limited: 'dashboards.panel.clusterLimited',
  noStore: 'dashboards.panel.clusterNoStore',
  noPrometheus: 'dashboards.panel.clusterNoPrometheus',
  busy: 'dashboards.panel.clusterBusy',
  cancelled: 'dashboards.panel.clusterCancelled',
  failed: 'dashboards.panel.clusterFailed',
} as const

/** The clusters whose series a panel of this kind adds into one; 0 where each is drawn by itself. */
function clustersAdded(panel: Panel, frames: Frame[]): number {
  const adds = panel.kind === 'slo' || (panel.kind === 'histogram' && optionsOf(panel).combine === true) || (panel.kind === 'heatmap' && (optionsOf(panel).calculate === true || (isLeBuckets(panel, frames) && !leDiffers(frames))))
  return adds ? new Set(frames.flatMap((f) => (f.of ? [f.of.id] : []))).size : 0
}

/** A cluster that gave nothing; where its values from before stay drawn, their age, on a clock of its own. */
function ClusterLine({ text, since }: { text: string; since?: number }) {
  const { t } = useTranslation()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (since === undefined) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [since])
  return <p data-testid="panel-cluster-note">{since === undefined ? text : t('dashboards.panel.clusterOld', { note: text, age: humanDuration(Math.max(0, now - since) / 1000) })}</p>
}

/** The lines for the requests not sent: each reason, the store or the variable named where it says them. */
function skippedNotes(t: TFunction, requests: PanelRequest[]): string[] {
  const notes: string[] = []
  const SKIPPED: Record<string, string> = {
    store: 'dashboards.panel.skippedStore',
    logqlMetric: 'dashboards.panel.skippedLogqlMetric',
    logQuery: 'dashboards.panel.skippedLogQuery',
    logsqlStats: 'dashboards.panel.skippedLogsqlStats',
    logsqlLines: 'dashboards.panel.skippedLogsqlLines',
    logStore: 'dashboards.panel.skippedLogStore',
    storeUnreadable: 'dashboards.panel.skippedStoreUnreadable',
    storeOff: 'dashboards.panel.skippedStoreOff',
    traceStore: 'dashboards.panel.skippedTraceStore',
    traceSearch: 'dashboards.panel.skippedTraceSearch',
    traceMetric: 'dashboards.panel.skippedTraceMetric',
    traceId: 'dashboards.panel.skippedTraceId',
    textboxValue: 'dashboards.panel.skippedTextbox',
    variableUnread: 'dashboards.panel.skippedVariableUnread',
    variableUnchosen: 'dashboards.panel.skippedVariableUnchosen',
    variableNoOptions: 'dashboards.panel.skippedVariableNoOptions',
    empty: 'dashboards.panel.skippedEmpty',
    sourceMissing: 'dashboards.panel.skippedSourceMissing',
    multiCluster: 'dashboards.panel.skippedMultiCluster',
  }
  for (const r of requests) {
    if (r.kind !== 'skipped') continue
    notes.push(t(SKIPPED[r.reason] ?? SKIPPED.empty, { refId: r.refId, store: r.store, variable: r.variable, installed: r.installed }))
  }
  return notes
}

// a panel whose every query was not sent says why in its middle (ReadNote), not again under it
const allSkipped = (requests: PanelRequest[]): boolean => requests.length > 0 && requests.every((r) => r.kind === 'skipped')

// the calculations a panel asks for: those whose number it shows, and those an override only compares with
function askedCalcs(panel: Panel): { shown: string[]; compared: string[] } {
  const named = (list: unknown[]) => [...new Set(list.filter((c): c is string => typeof c === 'string' && c !== ''))]
  const byValue = (panel.overrides ?? []).flatMap((o) => (o.matcher.kind === 'byValue' ? [(o.matcher.value as { reducer?: unknown } | undefined)?.reducer] : []))
  return { shown: named([calcOf(panel), ...legendOf(panel).calcs, ...(tableOptionsOf(panel).footer.show ? footerSpecOf(panel).calcs : [])]), compared: named(byValue) }
}

const asksDelta = (panel: Panel): boolean => {
  const { shown, compared } = askedCalcs(panel)
  return [...shown, ...compared].includes('delta') || JSON.stringify(panel.transforms ?? []).includes('"delta"')
}

const LAST_VALUE_KINDS = ['stat', 'gauge', 'bargauge', 'table']

function panelNotes(t: TFunction, panel: Panel, requests: PanelRequest[], result: PanelResult | null, exemplars: PanelExemplars | null, showQueries: boolean, run: TransformRun | null, exprFailed: string[], timeless: { all: boolean; refIds: string[]; others?: boolean } = { all: false, refIds: [] }): string[] {
  const moreSeries = result?.moreSeries ?? 0
  const notes: string[] = allSkipped(requests) ? [] : skippedNotes(t, requests)
  // an id the console does not run, or every transformation of an answer too long to run them on
  const unrun = (panel.transforms ?? []).filter((x) => !x.disabled && !runsTransform(x.id)).length
  const tooLong = run !== null && run.ran.length === 0 && run.truncated
  // the run also leaves out a step whose options it cannot carry out (and every step of an answer too long)
  const notRun = run && !run.waiting ? run.notRun.length : unrun
  if (notRun > 0) notes.push(t('dashboards.panel.transformsNotRun', { count: notRun }))
  const calcs = askedCalcs(panel)
  const unworked = calcs.shown.filter((c) => !worksOut(c))
  if (unworked.length > 0) notes.push(t('dashboards.panel.calcsNotWorked', { calcs: unworked.join(', ') }))
  // a failed import() may stay failed in the browser until the page is read again
  if (run?.why?.some((w) => w.reason === 'tableFailed')) notes.push(t('dashboards.panel.tableFailed'))
  const unmatched = calcs.compared.filter((c) => !worksOut(c))
  if (unmatched.length > 0) notes.push(t('dashboards.panel.calcsNotMatched', { calcs: unmatched.join(', ') }))
  if (asksDelta(panel)) notes.push(t('dashboards.panel.deltaCounter'))
  if (exprFailed.length > 0) notes.push(t('dashboards.panel.expressionsNotRun', { count: exprFailed.length, ids: exprFailed.join(', ') }))
  if (run?.truncated && !tooLong) notes.push(t('dashboards.panel.transformsCut', { count: ROW_LIMIT }))
  const widened = run?.steps.find((s) => s.widened)?.widened
  if (widened) notes.push(t('dashboards.panel.bucketsWidened', { size: widened.size.toLocaleString(undefined, { maximumSignificantDigits: 6 }), asked: widened.asked.toLocaleString(undefined, { maximumSignificantDigits: 6 }) }))
  if (panel.repeat?.variable) notes.push(t('dashboards.panel.repeatNotRun', { variable: panel.repeat.variable }))
  // the kinds that write one number a series (its last one, unless the panel asks another calculation)
  // (not where transformations made other numbers of them, nor where every value is shown)
  if (LAST_VALUE_KINDS.includes(panel.kind) && !(run && run.ran.length > 0) && (optionsOf(panel).reduceOptions as { values?: unknown } | undefined)?.values !== true && (panel.kind === 'table' || ['last', 'lastNotNull'].includes(calcOf(panel)))) {
    const ended = endedSeries(requests, result)
    if (ended) notes.push(t('dashboards.panel.seriesEnded', { count: ended.count, time: dataTime(ended.oldest * 1000) }))
  }
  if (moreSeries > 0) notes.push(t('dashboards.panel.moreSeries', { count: moreSeries }))
  if (allValuesEmpty(result)) notes.push(t('dashboards.panel.allEmpty'))
  if (noNumericField(result, panel.kind)) notes.push(t('dashboards.panel.noNumbers'))
  // every query's tables, or only some, hold no time field (a table button is offered by the one kind that has one)
  if (timeless.all) notes.push(t(DRAWINGS.has(panel.kind) ? 'dashboards.panel.noTimeField' : 'dashboards.panel.noTimeFieldKeep'))
  else if (timeless.refIds.length > 0 && !timeless.others) notes.push(t('dashboards.panel.noTimeFieldSome', { queries: timeless.refIds.join(', ') }))
  else if (timeless.refIds.length > 0 || timeless.others) notes.push(t('dashboards.panel.noTimeFieldPart'))
  // a query of no series outside the person's namespaces beside others drawn (with none drawn, it is the body's line)
  const beside = outOfScopeBeside(result)
  if (beside.length > 0) notes.push(t('dashboards.panel.outOfScopeSome', { metrics: beside.join(', ') }))
  // the exemplars: a failed read and the points not drawn, and with the queries shown why none were read (the
  // cluster's signal links off, which an imported dashboard's toggles meet on every panel)
  if (exemplars?.failed) notes.push(t('dashboards.exemplars.failed', { reason: exemplars.failed }))
  if (exemplars && exemplars.more > 0) notes.push(t('dashboards.exemplars.more', { count: exemplars.more }))
  if (exemplars?.off && showQueries) notes.push(t('dashboards.exemplars.off', { reason: exemplars.off }))
  return notes
}

// The menu's CSV: the text as a file the browser saves, with a byte order mark so a spreadsheet reads it as UTF-8.
function saveCsv(text: string, file: string): void {
  const url = URL.createObjectURL(new Blob(['﻿', text], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = file
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}

