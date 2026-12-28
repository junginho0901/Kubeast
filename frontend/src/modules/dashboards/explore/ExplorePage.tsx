import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { queryExample } from './queryExample'
import { drawnRun, emptyRun } from './resultEmpty'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, ChevronRight, Columns2, LayoutGrid, Play, X, ZoomOut } from '@/components/ui/icons'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Box } from '@/components/ui/Box'
import { Card } from '@/components/ui/Card'
import { IconButton } from '@/components/ui/IconButton'
import { PageHead } from '@/components/ui/PageHead'
import { ResultSection } from '@/components/ui/ResultSection'

import { useCluster } from '@/contexts/ClusterContext'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import { usePermission } from '@/hooks/usePermission'
import { useObsSources } from '@/hooks/useObsSources'
import { useAIContext } from '@/hooks/useAIContext'
import { formatTime, useShownZone } from '../zoneTime'
import '../strings'
import { resolveRange, validZone } from '../timeRange'
import { shifted, zoomedOut } from '../zoom'
import TimeRangePicker from '../TimeRangePicker'
import { isTraceQLMetrics, panelRequests, requestKey } from '../queries'
import { usePanelResult } from '../usePanelResult'
import { useAfter, usePageVisible, useWidth } from '../screenHooks'
import { utcOffsetSec } from '../layout'
import ChoicePicker from '../ChoicePicker'
import PanelFrame from '../PanelFrame'
import { Segmented } from '../edit/controls'
import QueryEditor from './QueryEditor'
import ExploreAssist, { ExploreQuestions, type ExploreAssistHandle } from './ExploreAssist'
import QueryTools, { type Preset } from './builders/QueryTools'
import { examplesFor } from '../edit/builder/patterns'
import { EXPLORE_ICON, SIGNAL_ICONS } from '../signals/signalIcons'
import { traceTabHref, type TraceTab } from '../signals/traceTabs'
import { builderFor } from './builders/builderFor'
import LogBuilderPanel from './builders/LogBuilderPanel'
import TempoBuilderPanel from './builders/TempoBuilderPanel'
import { HELP, QUERY_GRID } from './controls'
import { readReason } from './exploreAi'
import { useAnswerRun } from './useAnswerRun'
import { statusOf } from '../panelState'
import { readUnit } from '../ai/answer/unitOf'
import AddToDashboardDialog from './AddToDashboardDialog'
import { useCompletionSource } from './useCompletionSource'
import { pressRun } from './history'
import { useLogStore } from '../useLogStore'
import { useTraceStore } from '../useTraceStore'
import { KINDS, kindFor, kindForQuery, kindsFor, panelOf, storeStanding, storesOffered, viewOf } from './explorePanel'
import { sourceChoicesFor, sourceLabel, sourceShown, sourceStanding, sourceToSave } from '../edit/panel/sourceChoices'
import { exploreLayer } from './exploreLayer'
import { exploreSizeOf } from './exploreSize'
import { costText } from '../edit/panel/queryCost'
import SplitPane from './split/SplitPane'
import CorrelateBar from './split/CorrelateBar'
import SyntaxOfEmpty from './SyntaxOfEmpty'
import UsedIn from './split/UsedIn'
import UsedInAlerts from './split/UsedInAlerts'
import { readSplit, writeSplit, type SplitState } from './split/splitAddress'
import type { Correlation } from './correlate'
import { addressNamespace, metricsAddressNamespace, namespaceStarterQuery, useAddressRun } from './exploreAddress'

// The signal screens (/metrics, /logs, /traces) are this page held to one signal's store: no store choice, their own title.
export type Signal = 'metrics' | 'logs' | 'traces'
import type { QueryStore } from './completion'
import ShortcutHelp from '../ShortcutHelp'
import { useShortcuts } from '../useShortcuts'
import { headClass, nudgeClass } from '../toolbarSizes'

const DEFAULT_RANGE = { from: 'now-1h', to: 'now' }
const WRITE = 'resource.dashboard.write'

interface Ran {
  store: QueryStore
  // the registered name of the store read ('' = the cluster's default store)
  source: string
  expr: string
  kind: string
  from: string
  to: string
  fromMs: number
  toMs: number
  cluster: string
  // the one namespace a log or trace read is made for ('' = none)
  namespace: string
  // the points a range asks for: the result's width when it ran
  maxDataPoints: number
}

// the kinds whose result takes what the screen leaves under the query card (at least 300 px); the others are 240 px
const tallResult = (kind: string) => kind === 'logs' || kind === 'timeseries' || kind === 'table' || kind === 'traces'

const storeOf = (v: string | null): QueryStore => (v === 'loki' || v === 'victorialogs' || v === 'tempo' ? v : 'prometheus')

const STORE_TEXT: Record<QueryStore, { name: string; placeholder: string; hint?: string }> = {
  prometheus: { name: 'dashboards.explore.storePrometheus', placeholder: 'dashboards.explore.placeholderPrometheus' },
  loki: { name: 'dashboards.explore.storeLoki', placeholder: 'dashboards.explore.placeholderLoki', hint: 'dashboards.explore.logsOnly' },
  victorialogs: { name: 'dashboards.explore.storeVictoriaLogs', placeholder: 'dashboards.explore.placeholderVictoriaLogs', hint: 'dashboards.explore.logsqlOnly' },
  tempo: { name: 'dashboards.explore.storeTempo', placeholder: 'dashboards.explore.placeholderTempo', hint: 'dashboards.explore.tempoKinds' },
}

// Explore: one PromQL or LogQL query run at once on the selected cluster and drawn as a panel of the view would draw it
// (PanelFrame, the same reads through the query routes, so a grant limited to namespaces reads what its panels read).
// The query, its store, kind and range are in the address (store, expr, kind, from, to), so a link runs it again; the
// result can go to a dashboard through the dashboards API.
export default function ExplorePage({ signal, drilldown, presets: presetTabs }: { signal?: Signal; drilldown?: ReactNode; presets?: readonly TraceTab[] } = {}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [params, setParams] = useSearchParams()
  const { currentCluster: cluster } = useCluster()
  const clusters = useClusterList()
  const { has, namespacesOn } = usePermission()
  const shown = usePageVisible()
  const [resultRef, resultWidth] = useWidth<HTMLDivElement>()

  const obs = useObsSources()
  const offered = storesOffered(obs)
  const clusterLogStore = useLogStore()
  const logStore = clusterLogStore === 'victorialogs' ? 'victorialogs' : 'loki'
  // a signal screen is held to its signal's store; an address without a store opens on the first store the cluster has when it has no Prometheus
  const addressStore: QueryStore = params.get('store') ? storeOf(params.get('store')) : storeStanding(obs, 'prometheus') === 'missing' && offered.length > 0 ? offered[0] : 'prometheus'
  const store: QueryStore = signal === 'metrics' ? 'prometheus' : signal === 'logs' ? logStore : signal === 'traces' ? 'tempo' : addressStore
  // a store the cluster lacks (or the person may not read) is not run: a quiet line and the stores there are
  const storeMissing = storeStanding(obs, store) === 'missing'
  // the store of its registered name an address asks for (?source=): one the cluster does not list is not run, its reason shows
  const storeSource = params.get('source')?.trim() ?? ''
  const sourceState = sourceStanding(obs, store, storeSource)
  const sourceMissing = sourceState === 'missing'
  const pickable = sourceChoicesFor(obs, store, storeSource)
  // every store is known to be missing: nothing to explore here
  const nothingHere = offered.length === 0 && (['prometheus', 'loki', 'tempo'] as const).every((s) => storeStanding(obs, s) === 'missing')
  const blocked = storeMissing || nothingHere
  // a log store that is not the selected cluster's (a link made on a cluster of the other kind): nothing is sent, the reason shows
  const otherLogStore = (clusterLogStore === 'loki' || clusterLogStore === 'victorialogs') && (store === 'loki' || store === 'victorialogs') && store !== clusterLogStore
  const kind = kindFor(store, params.get('kind'))
  // a link of one namespace (an AI answer's): a log or trace read goes through that namespace's route
  // Metrics takes the namespace of its address (a link from Monitoring) as a chip and a query to start from, with no namespace route
  const metricsNs = signal === 'metrics' ? metricsAddressNamespace(params) : null
  const { namespace, refused: namespaceRefused } = metricsNs ? { namespace: '', refused: metricsNs.refused } : addressNamespace(params, store)
  const clusterTraceStore = useTraceStore()
  // the cluster's features could not be read: the kind of its log or trace store is not known, nothing is sent, the reason shows
  // (a trace ID is read all the same, as a dashboard's traces panel sends it — but not when it is the list of trace stores
  // that was not read: the server would answer that there is no store)
  const storeUnreadableFor = (e: string) => ((store === 'loki' || store === 'victorialogs') && clusterLogStore === 'unreadable') || (store === 'tempo' && clusterTraceStore === 'unreadable' && (!!obs.traces.unread || kindForQuery(store, e, kind) !== 'traces'))
  // a run waits for the kind of the store the query is read from (a link opens before the cluster's features are in)
  const storeWaited = ((store === 'loki' || store === 'victorialogs') && clusterLogStore === null) || (store === 'tempo' && clusterTraceStore === null) || (sourceState === 'wait' && !(store === 'prometheus' ? false : store === 'tempo' ? obs.traces.unread : obs.logs.unread))
  // a TraceQL metrics query on a cluster whose trace store is Jaeger: nothing is sent, the reason shows (a search and a trace ID are read)
  const jaegerMetrics = (e: string) => clusterTraceStore === 'jaeger' && store === 'tempo' && isTraceQLMetrics(e)
  const range = { from: params.get('from') ?? DEFAULT_RANGE.from, to: params.get('to') ?? DEFAULT_RANGE.to }
  // the time zone the person chose in the time picker (?tz=), else the browser's
  const askedZone = params.get('tz') ?? ''
  const timezone = validZone(askedZone) ? askedZone : ''
  useShownZone(timezone)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [draft, setDraft] = useState(() => params.get('expr') ?? (metricsNs?.named ? namespaceStarterQuery(metricsNs.named) : ''))
  // Code writes the query by hand; Builder (the log stores and Tempo) makes it from fields. Whatever else writes the query puts Code back.
  const [mode, setMode] = useState<'code' | 'builder'>('code')
  const [attempted, setAttempted] = useState(0)
  const builder = builderFor(store)
  const shownMode = builder ? mode : 'code'
  const navigate = useNavigate()
  const [helpOpen, setHelpOpen] = useState(false)
  // "/" moves the focus into the query box from outside it (the box is Monaco, which takes its own keys once focused)
  useShortcuts('explore', {
    help: () => setHelpOpen(true),
    goDashboards: () => navigate('/dashboards'),
    ...(shownMode === 'code' ? { focusQuery: () => document.querySelector<HTMLElement>('[data-testid="explore-query"] textarea')?.focus() } : {}),
  })
  const assist = useRef<ExploreAssistHandle>(null)
  const putQuery = (q: string) => {
    setMode('code')
    setDraft(q)
  }
  useEffect(() => { setMode('code') }, [store])
  const jaegerTraceQL = jaegerMetrics(draft)
  const storeUnreadable = storeUnreadableFor(draft)
  const firstRan = (): Ran | null => {
    const expr = params.get('expr')?.trim()
    const r = expr && cluster && !storeMissing && !sourceMissing && !otherLogStore && !namespaceRefused && !storeUnreadableFor(expr) && !jaegerMetrics(expr) ? resolveRange(range, Date.now(), timezone) : null
    return expr && r ? { store, source: storeSource, expr, kind: kindForQuery(store, expr, kind), from: range.from, to: range.to, fromMs: r.fromMs, toMs: r.toMs, cluster, namespace, maxDataPoints: 1000 } : null
  }
  // a link whose store is not known yet (its list was not read) waits as one whose kind is not in does
  const linkExpr = params.get('expr')?.trim() ?? ''
  const linkWaited = storeWaited || (!!linkExpr && storeUnreadableFor(linkExpr))
  const started = useRef(!linkWaited)
  const [ran, setRan] = useState<Ran | null>(() => (linkWaited ? null : firstRan()))
  // the run of a link starts once the kind of its store is known, not before
  useEffect(() => {
    if (started.current || linkWaited) return
    started.current = true
    setRan((now) => now ?? firstRan())
    // firstRan reads what this render holds: the address, the cluster and the store kinds
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkWaited])
  // an address changed under the open page (a span's "Logs for this span") asks for its query: the box and the run
  // follow it, as they do when the page opens on it
  useAddressRun({
    params, defaults: DEFAULT_RANGE, storeOf, ready: !storeWaited && (started.current || linkWaited), cluster, ran,
    start: (asked) => {
      putQuery(asked.expr)
      setRan(firstRan())
    },
  })
  const [adding, setAdding] = useState(false)
  // the second pane of a split, held in the address (split_*): none until the person splits or picks a correlation
  const split = readSplit(params, range)
  const setSplit = (next: SplitState | null) => setParam((p) => writeSplit(p, next))
  const openSplit = () => setSplit({ store, expr: '', kind: KINDS[store][0], linked: true, from: range.from, to: range.to })
  const pickCorrelation = (c: Correlation) => setSplit({ store: c.store, expr: c.expr, kind: c.kind, linked: split?.linked ?? true, from: split?.from ?? range.from, to: split?.to ?? range.to })
  const [notice, setNotice] = useState('')

  const setParam = useCallback((change: (p: URLSearchParams) => void) => {
    setParams((before) => {
      const next = new URLSearchParams(before)
      change(next)
      return next
    }, { replace: true })
  }, [setParams])

  const run = (expr = draft, over: Partial<Pick<Ran, 'store' | 'source' | 'kind' | 'from' | 'to' | 'namespace'>> = {}) => {
    const q = expr.trim()
    if (!cluster) return setNotice(t('dashboards.explore.noCluster'))
    if (storeMissing) return
    if (sourceMissing && over.source === undefined) return setNotice(t('dashboards.explore.sourceMissing', { source: storeSource }))
    if (namespaceRefused) return setNotice(t('dashboards.explore.namespaceRefused'))
    if (otherLogStore) return setNotice(t('dashboards.explore.otherLogStore', { store: t(STORE_TEXT[store].name), installed: t(STORE_TEXT[logStore].name) }))
    if (storeWaited) return
    if (storeUnreadableFor(q)) return setNotice(t('dashboards.explore.storeUnreadable'))
    if (jaegerMetrics(q)) return setNotice(t('dashboards.explore.jaegerTraceQL'))
    if (!q) {
      setAttempted((n) => n + 1)
      return setNotice(t('dashboards.explore.emptyQuery'))
    }
    const asked = { store, source: storeSource, kind, from: range.from, to: range.to, namespace, ...over }
    // the kind that draws this query: a LogQL metric query in a panel of numbers, a TraceQL search in a table …
    const next = { ...asked, kind: kindForQuery(asked.store, q, asked.kind) }
    const r = resolveRange({ from: next.from, to: next.to }, Date.now(), timezone)
    setNowMs(Date.now())
    if (!r) return setNotice(t('dashboards.view.rangeInvalid', { from: next.from, to: next.to }))
    setNotice('')
    const points = resultWidth || 1000
    // the same request again (a range of fixed times) is read again, not taken from the cache
    if (ran && ran.expr === q && ran.store === next.store && ran.source === next.source && ran.namespace === next.namespace && ran.cluster === cluster && ran.fromMs === r.fromMs && ran.toMs === r.toMs && ran.maxDataPoints === points) {
      for (const req of requests) void queryClient.invalidateQueries({ queryKey: requestKey(req), exact: true })
    }
    setRan({ ...next, expr: q, fromMs: r.fromMs, toMs: r.toMs, cluster, maxDataPoints: points })
    setParam((p) => {
      p.set('store', next.store)
      if (next.source) p.set('source', next.source)
      else p.delete('source')
      p.set('expr', q)
      p.set('kind', next.kind)
      p.set('from', next.from)
      p.set('to', next.to)
      if (next.namespace) p.set('namespace', next.namespace)
      else if (!metricsNs) p.delete('namespace')
    })
  }

  const chooseStore = (v: string) => {
    const s = storeOf(v)
    if (s === store) return
    setRan(null)
    setParam((p) => {
      p.set('store', s)
      p.set('kind', KINDS[s][0])
      p.delete('source')
      p.delete('expr')
      // a metrics query takes no namespace
      if (s === 'prometheus') p.delete('namespace')
    })
  }
  // another store of the signal: the default one is the address without a source; a query on screen is read again from it
  const chooseSource = (v: string) => {
    const next = sourceToSave(pickable, v) ?? ''
    if (next === storeSource) return
    setParam((p) => {
      if (next) p.set('source', next)
      else p.delete('source')
    })
    if (ran) run(ran.expr, { source: next, store: ran.store, kind: ran.kind, from: ran.from, to: ran.to })
  }
  // the chip's remove: read the query again across the namespaces the person may read
  const clearNamespace = () => {
    setParam((p) => p.delete('namespace'))
    if (ran && !metricsNs) run(ran.expr, { namespace: '', store: ran.store, kind: ran.kind, from: ran.from, to: ran.to })
  }
  const chooseKind = (k: string) => {
    setParam((p) => p.set('kind', k))
    if (ran) setRan({ ...ran, kind: k })
  }
  const chooseRange = ({ from, to }: { from: string; to: string }) => {
    setParam((p) => {
      p.set('from', from)
      p.set('to', to)
    })
    if (ran) run(ran.expr, { from, to, store: ran.store, kind: ran.kind })
  }
  // back, forward and zoom out move the range on screen to absolute times, as the view's buttons do
  const resolvedRange = resolveRange(range, nowMs, timezone)
  const moveRange = (how: (r: { fromMs: number; toMs: number }) => { fromMs: number; toMs: number }) => {
    if (!resolvedRange) return
    const next = how({ fromMs: resolvedRange.fromMs, toMs: resolvedRange.toMs })
    chooseRange({ from: String(next.fromMs), to: String(next.toMs) })
  }

  // the names a suggestion offers are those of the range on screen
  const { from: rangeFrom, to: rangeTo } = range
  const source = useCompletionSource(store, cluster, { from: rangeFrom, to: rangeTo }, namespace || undefined, storeSource || undefined)

  // the unit of what the run's query gives, from the names it reads and what the store said of them (already read)
  const [unitRead, setUnitRead] = useState<{ of: string; unit: string } | null>(null)
  const unitKey = ran ? JSON.stringify([ran.store, ran.expr]) : ''
  const unit = unitRead?.of === unitKey ? unitRead.unit : ''
  // the panel the answer is drawn in, and the same requests read here for the floating chat (one read: the same key)
  const panel = useMemo(() => (ran ? panelOf({ store: ran.store, source: ran.source, expr: ran.expr, kind: ran.kind, unit }, t('dashboards.explore.resultTitle'), ran.maxDataPoints) : null), [ran, unit, t])
  // the store kinds of the cluster the run was made on, not of the one selected since
  const ranLogStore = useLogStore(ran?.cluster)
  const ranTraceStore = useTraceStore(ran?.cluster)
  const ranScrape = useObsSources(ran?.cluster, { metrics: false }).scrapeIntervals
  const ctx = useMemo(() => (ran ? {
    cluster: ran.cluster, fromMs: ran.fromMs, toMs: ran.toMs,
    scope: { variables: [], fromMs: ran.fromMs, toMs: ran.toMs }, utcOffsetSec: utcOffsetSec(timezone, ran.toMs),
    logStore: ranLogStore ?? undefined, traceStore: ranTraceStore ?? undefined, scrapeIntervals: ranScrape,
    ...(ran.namespace ? { namespace: ran.namespace } : {}),
  } : null), [ran, ranLogStore, ranTraceStore, ranScrape, timezone])
  const requests = useMemo(() => (panel && ctx ? panelRequests(panel, { ...ctx, screen: 'explore', widthPx: ran?.maxDataPoints ?? 1000 }) : []), [panel, ctx, ran?.maxDataPoints])
  // what a run reads apart from its time: a run again of the same keeps the answer before on screen while it reads
  // and, when it fails, says how old that answer is; another query or range keeps nothing of the one before
  const view = ran ? viewOf(ran) : ''
  const read = usePanelResult(requests, !!ran && shown, view)
  useEffect(() => {
    if (!ran) return
    let live = true
    const meta = Object.fromEntries((source.cachedMetrics?.()?.info ?? []).map((m) => [m.name, { type: m.type, unit: m.unit }]))
    void readUnit(ran.store, ran.expr, meta).then((u) => { if (live) setUnitRead({ of: unitKey, unit: u }) })
    return () => { live = false }
    // the names held are read as they are when the query runs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unitKey])
  // a run that takes more than a second can be cancelled; the answer before it stays drawn
  const slowRun = useAfter(read.loading || read.refreshing, 1000)
  // the size a metrics read is expected to have: from the run on screen (its step and series) or, before one, the points a run may ask
  const size = exploreSizeOf({ store, draft, nextRange: resolvedRange, resultWidth, ran, requests, result: read.result })

  const layer = useMemo(() => exploreLayer({
    store, cluster, written: draft,
    ran: ran ? { expr: ran.expr, kind: ran.kind, from: ran.from, to: ran.to, fromMs: ran.fromMs, toMs: ran.toMs } : null,
    read: ran ? read : null,
    blocked: nothingHere ? 'nothing_here' : storeMissing ? 'store_missing' : undefined,
  }), [store, cluster, draft, ran, read, nothingHere, storeMissing])
  useAIContext(layer, [layer])

  // the one run of a query the AI wrote, under the rules of a press of Run and the ones that keep it cheap (useAnswerRun.ts)
  const answerRun = useAnswerRun<Ran>({
    store, source: storeSource, cluster, namespace, range, zone: timezone, visible: shown,
    refuses: (q) => (!cluster || storeMissing || sourceMissing || namespaceRefused || otherLogStore || storeWaited || storeUnreadableFor(q) ? 'store' : jaegerMetrics(q) ? 'jaeger' : null),
    ran, read, requests, resultWidth,
    run: (q, over) => run(q, over),
    restore: (before, back, left) => {
      const to = range.from === left.from && range.to === left.to ? back : range
      // of a range the person has chosen since, the query of before is read on it, as their own change of range reads it
      if (before && (before.from !== to.from || before.to !== to.to)) {
        run(before.expr, { store: before.store, source: before.source, kind: before.kind, namespace: before.namespace, from: to.from, to: to.to })
        return
      }
      setRan(before)
      setParam((p) => {
        p.set('from', to.from)
        p.set('to', to.to)
        if (before) {
          p.set('expr', before.expr)
          p.set('kind', before.kind)
        } else p.delete('expr')
      })
    },
  })

  const mayWrite = useCallback((c: string) => has(WRITE, c) && !(namespacesOn(c)?.length), [has, namespacesOn])
  // a read of one namespace is not the panel a dashboard would hold (its reads name no namespace), so it is not added as it is
  const canAdd = !!ran && !ran.namespace && mayWrite(ran.cluster)
  const namespaceNamed = params.get('namespace')?.trim() ?? ''
  const PageIcon = signal ? SIGNAL_ICONS[signal] : EXPLORE_ICON
  // the Traces screen's premade queries: a pick is an address change, which the open page runs (Code mode, one read)
  // the other screens (and Traces without the metrics query) offer example queries, whose pick fills the box
  const presets: Preset[] | undefined = presetTabs
    ? presetTabs.map((tab) => ({ id: tab.id, label: t(tab.label), hint: t(`${tab.label}Hint`), href: traceTabHref(tab, params), expr: tab.expr }))
    : examplesFor(store, obs.logs.names).map((e) => ({ id: e.id, label: t(`dashboards.builder.pattern.${e.id}.name`), hint: t(`dashboards.builder.pattern.${e.id}.hint`), expr: e.expr }))

  // the kinds that draw the query run (or, before a run, the one in the box), and the one it is drawn in
  const kinds = kindsFor(store, ran?.expr ?? draft)
  const shownKind = kindForQuery(store, ran?.expr ?? draft, ran?.kind ?? kind)
  // the shape the result is drawn in: a choice only when the query has more than one, else nothing is drawn
  const kindPicker = kinds.length < 2 ? null : (
    <ChoicePicker
      label={t('dashboards.explore.panelKind')}
      options={kinds.map((k) => ({ value: k, text: k }))}
      value={[shownKind]}
      onChange={([v]) => chooseKind(v)}
      testId="explore-kind"
    />
  )

  return (
    <div className="page-fill mx-auto flex max-w-[1800px] flex-col gap-3" data-testid="explore-page">
      <PageHead
        className="items-start"
        title={(
          <>
            <PageIcon aria-hidden className="mr-3 inline h-7 w-7 align-middle text-fg-neutral-muted" />
            <span className="align-middle">{t(signal ? `dashboards.signal.${signal}Title` : 'dashboards.explore.title')}</span>
          </>
        )}
        description={(
          <>
            {t(signal ? `dashboards.signal.${signal}Subtitle` : 'dashboards.explore.subtitle')}
            {namespaceNamed && !blocked && (
              <span className="mt-2 block">
                <Badge className="gap-1 py-0 pr-0" data-testid="explore-namespace">
                  {t('dashboards.explore.namespaceChip', { namespace: namespaceNamed })}
                  <IconButton
                    size="tiny"
                    aria-label={t('dashboards.explore.namespaceChipClear')}
                    title={t('dashboards.explore.namespaceChipClear')}
                    onClick={clearNamespace}
                    data-testid="explore-namespace-clear"
                    icon={<X aria-hidden className="h-3 w-3" />}
                  />
                </Badge>
              </span>
            )}
          </>
        )}
        actions={!blocked && (
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2" data-testid="explore-toolbar">
            {!signal && offered.length > 1 && (
              <ChoicePicker
                label={t('dashboards.explore.store')}
                options={offered.map((s) => ({ value: s, text: t(STORE_TEXT[s].name) }))}
                value={[store]}
                onChange={([v]) => chooseStore(v)}
                testId="explore-store"
              />
            )}
            {pickable.length > 0 && (
              <ChoicePicker
                label={t('dashboards.explore.source')}
                options={pickable.map((c) => ({ value: c.name, text: sourceLabel(c) }))}
                value={[sourceShown(pickable, storeSource)]}
                onChange={([v]) => chooseSource(v)}
                testId="explore-source"
              />
            )}
            {!split && (
              <ActionButton size="small" className={headClass} prefixIcon={<Columns2 aria-hidden className="h-3.5 w-3.5" />} onClick={openSplit} data-testid="explore-split-open">
                {t('dashboards.explore.split.open')}
              </ActionButton>
            )}
            <TimeRangePicker
              range={range}
              timezone={timezone}
              nowMs={nowMs}
              onRange={chooseRange}
              onTimezone={(zone) => setParam((p) => p.set('tz', zone))}
            />
            <div role="group" aria-label={t('dashboards.view.timeRange')} className="flex items-center gap-1" data-testid="explore-time-nudge">
              <ActionButton size="small" className={nudgeClass} disabled={!resolvedRange} onClick={() => moveRange((r) => shifted(r, -1))} aria-label={t('dashboards.view.shiftBack')} title={t('dashboards.view.shiftBack')} data-testid="explore-range-back">
                <ChevronLeft aria-hidden className="h-4 w-4" />
              </ActionButton>
              <ActionButton size="small" className={nudgeClass} disabled={!resolvedRange} onClick={() => moveRange(zoomedOut)} aria-label={t('dashboards.view.zoomOut')} title={t('dashboards.view.zoomOut')} data-testid="explore-range-zoom-out">
                <ZoomOut aria-hidden className="h-4 w-4" />
              </ActionButton>
              <ActionButton size="small" className={nudgeClass} disabled={!resolvedRange} onClick={() => moveRange((r) => shifted(r, 1))} aria-label={t('dashboards.view.shiftForward')} title={t('dashboards.view.shiftForward')} data-testid="explore-range-forward">
                <ChevronRight aria-hidden className="h-4 w-4" />
              </ActionButton>
            </div>
          </div>
        )}
      />

      {blocked && (
        <ResultSection
          data-testid="explore-store-missing"
          title={<span data-testid="explore-store-missing-text">{nothingHere ? t('dashboards.explore.nothingHere') : t('dashboards.explore.storeMissing', { store: t(STORE_TEXT[store].name) })}</span>}
          action={!nothingHere && offered.length > 0 && (
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('dashboards.explore.store')}>
              {offered.map((s) => (
                <ActionButton key={s} size="xsmall" onClick={() => chooseStore(s)} data-testid={`explore-switch-${s}`}>{t(STORE_TEXT[s].name)}</ActionButton>
              ))}
            </div>
          )}
        />
      )}

      {blocked && drilldown}

      {!blocked && (<>
      <Card padding="sm" className={QUERY_GRID} data-testid="explore-query-card">
        <div className="col-span-2 flex items-center justify-between gap-2" data-testid="explore-query-head">
          <QueryTools store={store} source={source} value={draft} onChange={putQuery} keys={t('dashboards.explore.keys')} hint={STORE_TEXT[store].hint ? t(STORE_TEXT[store].hint as string) : undefined} presets={presets} />
          {builder && (
            <Segmented
              label={t('dashboards.explore.tools.editMode')}
              value={shownMode}
              onChange={(v) => setMode(v === 'builder' ? 'builder' : 'code')}
              options={[
                { value: 'code', label: t('dashboards.explore.tools.code'), testId: 'explore-mode-code' },
                { value: 'builder', label: t('dashboards.explore.tools.builder'), testId: 'explore-builder-toggle' },
              ]}
              testId="explore-mode"
            />
          )}
        </div>
        {shownMode === 'code' ? (
          <QueryEditor
            store={store}
            value={draft}
            onChange={setDraft}
            onRun={() => run()}
            source={source}
            label={t('dashboards.explore.query')}
            placeholderLead={t(`dashboards.explore.queryLead.${store}`)}
            placeholderExample={queryExample(t, store, obs.logs.names)}
            hint={t('dashboards.explore.keys')}
            minLines={1}
            testId="explore-query"
          />
        ) : (
          <Box padding="none" role="textbox" aria-readonly="true" aria-label={t('dashboards.explore.query')} className="flex h-8 min-w-0 items-center px-3 font-mono text-sm text-fg-neutral" data-testid="explore-builder-preview">
            <span className={`truncate ${draft ? '' : `font-sans ${HELP}`}`}>{draft || t('dashboards.explore.tools.builderHint')}</span>
          </Box>
        )}
        <ActionButton variant="brandSolid" size="small" className="w-full shrink-0" onClick={() => pressRun(source, store, draft, run)} data-testid="explore-run">
          <Play aria-hidden className="h-4 w-4" />
          {t('dashboards.explore.run')}
          <kbd aria-hidden className="rounded-sm border border-current px-1 font-mono font-normal leading-4">Enter</kbd>
        </ActionButton>
        {size && <p className="text-xs text-fg-neutral-muted" data-testid="explore-size" data-heavy={size.heavy ? 'true' : undefined}>{costText(t, size)}</p>}
        <ExploreAssist
          ref={assist}
          aiOn={obs.ai === 'on'}
          mayWrite={obs.write === 'on'}
          cluster={cluster}
          store={store}
          kind={shownKind}
          draft={draft}
          onDraft={putQuery}
          error={ran?.cluster === cluster && !read.loading && !read.refreshing && read.error ? readReason(read.error) : ''}
          empty={emptyRun(ran, read, draft, cluster)}
          onRange={(from, to = 'now') => chooseRange({ from, to })}
          timeZone={timezone}
          namespace={namespace}
          clusters={clusters.data}
          drawn={drawnRun(ran, read, draft, cluster)}
          range={range}
          source={source}
          obs={obs}
          onStore={signal ? undefined : chooseStore}
          hidden={shownMode === 'builder'}
          runAnswer={answerRun.run}
          holdScreen={answerRun.hold}
          judgeRange={answerRun.judge}
          shown={ran && requests.length > 0 ? {
            expr: ran.expr, store: ran.store, cluster: ran.cluster, namespace: ran.namespace, fromMs: ran.fromMs, toMs: ran.toMs,
            stepSeconds: requests.find((r) => r.kind === 'prometheus' || r.kind === 'logMetric' || r.kind === 'traceMetric')?.step,
            result: read.result, loading: read.loading || read.refreshing, error: read.error ? readReason(read.error) : undefined,
            refused: [403, 422, 429].includes(statusOf(read.error) ?? 0), unavailable: read.unavailable, cancelled: read.cancelled,
          } : null}
          onRun={(over) => pressRun(source, store, draft, () => run(draft, over))}
          onAdd={canAdd ? () => setAdding(true) : undefined}
        />
        {shownMode === 'builder' && builder === 'log' && (
          <LogBuilderPanel store={store as 'loki' | 'victorialogs'} source={source} value={draft} onChange={setDraft} onRun={() => run()} attempted={attempted} estimate={{ cluster, namespace, storeName: storeSource, range: () => resolveRange(range, Date.now(), timezone) }} />
        )}
        {shownMode === 'builder' && builder === 'tempo' && (
          <TempoBuilderPanel source={source} value={draft} onChange={setDraft} onRun={() => run()} attempted={attempted} />
        )}
      </Card>
      {(otherLogStore || namespaceRefused || sourceMissing || storeUnreadable || storeWaited || jaegerTraceQL || notice) && (
        <p className="text-sm text-fg-critical" role="alert" data-testid="explore-notice">
          {sourceMissing ? t('dashboards.explore.sourceMissing', { source: storeSource }) : namespaceRefused ? t('dashboards.explore.namespaceRefused') : otherLogStore ? t('dashboards.explore.otherLogStore', { store: t(STORE_TEXT[store].name), installed: t(STORE_TEXT[logStore].name) }) : storeWaited ? t('dashboards.explore.storeWaited') : storeUnreadable ? t('dashboards.explore.storeUnreadable') : jaegerTraceQL ?t('dashboards.explore.jaegerTraceQL') : notice}
        </p>
      )}
      {sourceMissing && (
        <div>
          <ActionButton size="xsmall" onClick={() => chooseSource('')} data-testid="explore-read-default-source">{t('dashboards.explore.readDefaultSource')}</ActionButton>
        </div>
      )}

      <div className={split ? 'grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2' : 'contents'}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <div ref={resultRef} className={`flex min-w-0 flex-col gap-2 ${tallResult(ran && panel && ctx ? ran.kind : shownKind) ? 'flex-1' : ''}`} data-testid="explore-result">
        {ran && panel && ctx ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2" data-testid="explore-result-head">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                {kindPicker}
                <p className="text-xs text-fg-neutral-muted" data-testid="explore-ran">
                  {t('dashboards.explore.ranOn', { cluster: clusters.data?.find((c) => c.id === ran.cluster)?.display_name || ran.cluster, from: formatTime(ran.fromMs), to: formatTime(ran.toMs) })}
                  {ran.source ? ` · ${t('dashboards.explore.ranSource', { source: sourceLabel(pickable.find((c) => c.name === ran.source) ?? { name: ran.source, kind: ran.store, default: false, shared: false, nodeGraph: false }) })}` : ''}
                </p>
              </div>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                {slowRun && read.cancel && <ActionButton size="xsmall" onClick={read.cancel} data-testid="explore-cancel">{t('dashboards.explore.cancel')}</ActionButton>}
                {canAdd && (
                  <ActionButton size="xsmall" prefixIcon={<LayoutGrid aria-hidden className="h-3.5 w-3.5" />} onClick={() => setAdding(true)} data-testid="explore-add">
                    {t('dashboards.explore.addToDashboard')}
                  </ActionButton>
                )}
              </div>
              {ran.namespace && mayWrite(ran.cluster) && (
                <p className="text-xs text-fg-neutral-muted" data-testid="explore-add-hidden">{t('dashboards.explore.namespaceNoDashboard', { namespace: ran.namespace })}</p>
              )}
            </div>
            <div className={tallResult(ran.kind) ? 'relative min-h-75 flex-1' : 'h-60'} data-testid="explore-result-box">
              <div className={tallResult(ran.kind) ? 'absolute inset-0' : 'h-full'}>
                <PanelFrame
                  key={view}
                  name="explore"
                  panel={panel}
                  title={panel.title ?? ''}
                  ctx={ctx}
                  marksInfos
                />
              </div>
            </div>
          </>
        ) : (
          <>
            {kindPicker && <div className="flex flex-wrap items-center gap-2" data-testid="explore-result-head">{kindPicker}</div>}
            <div className="flex flex-col items-start gap-2 py-4" data-testid="explore-empty">
              <p className="text-sm text-fg-neutral-muted" data-testid="explore-not-run">{t('dashboards.explore.notRun')}</p>
              {obs.ai === 'on' && obs.write === 'on' && <ExploreQuestions store={store} names={source.cachedMetrics?.() ?? null} onPick={(q) => { setMode('code'); assist.current?.write(q) }} />}
            </div>
          </>
        )}
      </div>
      {ran && read.result && !read.loading && <SyntaxOfEmpty store={ran.store} expr={ran.expr} result={read.result} />}
      {ran && read.result && !read.loading && (
        <CorrelateBar result={read.result} store={ran.store} offered={offered} names={obs.logs.names} onPick={pickCorrelation} />
      )}
      {ran && <UsedIn store={ran.store} expr={ran.expr} cluster={ran.cluster} mayRead={has('resource.dashboard.read', ran.cluster)} />}
      {ran && <UsedInAlerts store={ran.store} expr={ran.expr} cluster={ran.cluster} limited={!!namespacesOn(ran.cluster)?.length} />}
      {drilldown}
      </div>
      {split && (
        <SplitPane
          state={split}
          onChange={setSplit}
          onClose={() => setSplit(null)}
          pageRange={range}
          timezone={timezone}
          onTimezone={(zone) => setParam((p) => p.set('tz', zone))}
          cluster={cluster}
          offered={offered}
          namespace={namespace}
          shown={shown}
        />
      )}
      </div>

      </>)}

      {helpOpen && <ShortcutHelp scopes={['explore', 'global']} onClose={() => setHelpOpen(false)} />}
      {adding && ran && (
        <AddToDashboardDialog
          panel={panelOf({ store: ran.store, source: ran.source, expr: ran.expr, kind: ran.kind, unit }, '')}
          cluster={ran.cluster}
          range={{ from: ran.from, to: ran.to }}
          defaultTitle={ran.expr.length > 60 ? `${ran.expr.slice(0, 59)}…` : ran.expr}
          mayWrite={mayWrite}
          onClose={() => setAdding(false)}
        />
      )}
    </div>
  )
}
