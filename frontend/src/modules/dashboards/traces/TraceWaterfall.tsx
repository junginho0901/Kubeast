import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot, ChevronRight } from '@/components/ui/icons'
import { ActionButton } from '@/components/ui/ActionButton'
import { Box } from '@/components/ui/Box'
import { Chip } from '@/components/ui/Chip'
import { LinkButton } from '@/components/ui/LinkButton'
import { ListItem } from '@/components/ui/ListItem'
import { SearchInput } from '@/components/ui/SearchInput'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { Table, TableBody, TableHead, Td, Th } from '@/components/ui/Table'

import { formatTime } from '../zoneTime'
import { formattedText, SERIES_TOKENS, tokenColor } from '../format'
import { formatValue } from '@/utils/valueFormat'
import { traceApi } from '../api'
import { dashboardQueries } from '../queries'
import { errorText } from '../variableState'
import { canCompare, mayRead, rankAfter, rankFor, type StoreRank, type StoreRankState, type StoreRead } from './storeRank'
import { repeatedIds, type TraceAnswer, type TraceSpan } from './traceModel'
import {
  COLOR_BASES, WATERFALL_MAX_SPANS, ancestorsOf, attributeFilter, barToken, basisValues, descendantCounts, durationPercentile, expandOneLevel, legend, neighbour,
  spanMatches, stepMatch, storeCompareQuery, storeCompareRange, storePlace, timeTicks, visibleRows, waterfallOf, type ColorBasis, type WaterfallRow,
} from './waterfall'
import { criticalStretches, pathState, type PathState } from './criticalPath'
import { statsOf, type StatBy } from './stats'
import { genAIOf, hasGenAI } from './genai'
import { jaegerJson, otlpJson } from './traceExport'
import TraceFlame from './TraceFlame'
import { focusSpanButton } from './spanFocus'
import { DEFAULT_VIEWPORT, TABLE_ROWS_MAX, maxScrollTop, moveOf, posOf, scrollTopFor, virtualRows, windowOf } from './waterfallWindow'
import { Toggle } from '../edit/controls'

export interface TraceWaterfallProps {
  // one trace as it was read (queryApi.trace)
  trace: TraceAnswer
  // the cluster the trace was read on
  cluster: string
  // drawn in the pane of the span a person opened, after its attributes (the signal links' place)
  renderSpanActions?: (span: TraceSpan) => ReactNode
  // the most rows drawn; the rest are counted ("n more")
  maxSpans?: number
  // the span whose pane is open when the waterfall is first drawn
  openSpanId?: string
  // how the trace was read, which "Compare with the store" repeats: the named store, the namespace route or the dashboard;
  // unset is the cluster's default store, null a read whose path is not known here (no comparison offered)
  store?: StoreRead | null
  // where the waterfall starts: a search, only the matching rows, the critical path marked (a traces panel's saved span filters)
  start?: WaterfallStart
  // told what the critical path is (off, worked out, not worked out) and null when the waterfall goes: the trace drawer passes it to the floating chat
  onPath?: (state: PathState | null) => void
}

export interface WaterfallStart {
  query?: string
  matchesOnly?: boolean
  criticalPath?: boolean
  // saved conditions the search box cannot hold, as they were saved
  notApplied?: string[]
}

const duration = (ms: number) => formattedText(formatValue(ms, 'ms'))

// The series colours a value is told apart by: without series-5, the red a failed span takes.
const VALUE_TOKENS = SERIES_TOKENS.filter((t) => t !== 'series-5')

// One trace as a waterfall (waterfall.ts): a row a span, under its parent, with its service, name and duration and a
// bar on the trace's time; a row pressed opens the span's pane (its attributes and renderSpanActions). At most
// maxSpans rows, the rest counted. A row is drawn again only when it opens or closes, never on a pointer over it.
export function TraceWaterfall({ trace, cluster, renderSpanActions, maxSpans = WATERFALL_MAX_SPANS, openSpanId, store, start, onPath }: TraceWaterfallProps) {
  const { t } = useTranslation()
  const paneId = useId()
  const fall = useMemo(() => waterfallOf(trace, maxSpans), [trace, maxSpans])
  const [basis, setBasis] = useState<ColorBasis>('service')
  const tokens = useMemo(() => {
    const values = basis === 'status' ? [] : basisValues(trace.spans ?? [], basis)
    return new Map(values.map((s, i) => [s, VALUE_TOKENS[i % VALUE_TOKENS.length]]))
  }, [basis, trace.spans])
  const [open, setOpen] = useState<string | null>(openSpanId ?? null)
  const listRef = useRef<HTMLUListElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  // the pane leaves with its focus: the span's own button takes it back once the pane is gone
  const closePane = useCallback((id: string) => {
    setOpen(null)
    requestAnimationFrame(() => focusSpanButton(rootRef.current, id))
  }, [])
  const [reveal, setReveal] = useState<string | null>(null)
  // the list's scroll and height, which say what rows a long list draws (waterfallWindow.ts)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewport, setViewport] = useState(DEFAULT_VIEWPORT)
  const [query, setQuery] = useState(start?.query ?? '')
  const matched = useMemo(() => new Set(fall.rows.filter((r) => spanMatches(r.span, query)).map((r) => r.span.spanId)), [fall.rows, query])
  const searching = query.trim() !== ''
  // opening a pane takes height from the list: the row pressed is brought back into view
  const toggle = useCallback((id: string) => { setOpen((o) => (o === id ? null : id)); setReveal(id) }, [])
  const [view, setView] = useState<'waterfall' | 'table' | 'stats' | 'flame'>('waterfall')
  const [by, setBy] = useState<StatBy>('service')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [showPath, setShowPath] = useState(start?.criticalPath === true)
  const flip = useCallback((id: string, collapse: boolean) => setCollapsed((c) => {
    if (c.has(id) === collapse) return c
    const n = new Set(c)
    if (collapse) n.add(id)
    else n.delete(id)
    return n
  }), [])
  const below = useMemo(() => descendantCounts(fall.rows), [fall.rows])
  const [matchesOnly, setMatchesOnly] = useState(start?.matchesOnly === true)
  const shown = useMemo(() => {
    const rows = visibleRows(fall.rows, collapsed)
    return matchesOnly && searching ? rows.filter((r) => matched.has(r.span.spanId)) : rows
  }, [fall.rows, collapsed, matchesOnly, searching, matched])
  const virtual = virtualRows(shown.length)
  const rowWindow = useMemo(() => (virtual ? windowOf(shown.length, scrollTop, viewport) : null), [virtual, shown.length, scrollTop, viewport])
  // the list's own height, read again whenever it changes (the pane under it opens and closes, the window is resized)
  useEffect(() => {
    const el = listRef.current
    if (!el) return undefined
    const measure = () => { if (el.clientHeight) setViewport(el.clientHeight) }
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [view])
  // scrolls the list so that row `index` is drawn and in view; the rows not drawn have no button to scroll to
  const showRow = useCallback((index: number) => {
    const list = listRef.current
    if (!list || !virtual) return
    const at = scrollTopFor(index, list.scrollTop, list.clientHeight || viewport, shown.length)
    list.scrollTop = at
    setScrollTop(at)
  }, [virtual, viewport, shown.length])
  useEffect(() => {
    if (reveal === null) return
    // closing a pane leaves the list where it is
    if (reveal !== open) { setReveal(null); return }
    const index = shown.findIndex((r) => r.span.spanId === reveal)
    if (index >= 0) showRow(index)
    const el = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-span-id]') ?? []).find((x) => x.dataset.spanId === reveal)
    // a row not drawn yet (a long list scrolled to it just now) is found on the next draw, which the window changes
    if (el || index < 0) {
      el?.scrollIntoView?.({ block: 'nearest' })
      setReveal(null)
    }
  }, [reveal, open, shown, showRow, rowWindow])
  // opens a span's pane and brings its row into view, unfolding the rows above it that hide it
  const goTo = useCallback((id: string) => {
    const above = ancestorsOf(fall.rows, id)
    setCollapsed((c) => (above.some((a) => c.has(a)) ? new Set([...c].filter((x) => !above.includes(x))) : c))
    setOpen(id)
    setReveal(id)
  }, [fall.rows])
  const stepSearch = useCallback((step: -1 | 1) => {
    const hit = stepMatch(fall.rows, matched, open, step)
    if (hit) goTo(hit.row.span.spanId)
  }, [fall.rows, matched, open, goTo])
  const matchPlace = open !== null && matched.has(open) ? fall.rows.filter((r) => matched.has(r.span.spanId)).findIndex((r) => r.span.spanId === open) + 1 : 0
  const rowAbove = neighbour(shown, open, -1)
  const rowBelow = neighbour(shown, open, 1)
  const [copied, setCopied] = useState<string | null>(null)
  const copy = useCallback((text: string) => {
    if (!navigator.clipboard) return
    navigator.clipboard.writeText(text).then(() => setCopied(text), () => setCopied(null))
  }, [])
  const stretches = useMemo(() => {
    if (!showPath) return null
    try { return criticalStretches(trace.spans) } catch { return new Map<string, { from: number; to: number }[]>() }
  }, [showPath, trace.spans])
  const told = useMemo(() => pathState(trace.spans, stretches), [trace.spans, stretches])
  useEffect(() => { onPath?.(told) }, [onPath, told])
  useEffect(() => () => onPath?.(null), [onPath])
  const path = useMemo(() => (stretches ? new Set(stretches.keys()) : null), [stretches])
  const ticks = useMemo(() => timeTicks(fall.durationMs), [fall.durationMs])
  const genai = useMemo(() => hasGenAI(trace.spans), [trace.spans])
  const stats = useMemo(() => (view === 'stats' ? statsOf(trace.spans, by) : []), [view, by, trace.spans])
  const download = useCallback((kind: 'jaeger' | 'otlp') => {
    const text = kind === 'jaeger' ? jaegerJson(trace) : otlpJson(trace)
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `trace-${trace.traceId}-${kind}.json`
    a.click()
    URL.revokeObjectURL(url)
  }, [trace])
  const onKeys = useCallback((e: KeyboardEvent<HTMLUListElement>) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-row-button]')
    if (!btn) return
    const id = btn.dataset.spanId ?? ''
    const at = shown.findIndex((r) => r.span.spanId === id)
    if (at < 0) return
    const row = shown[at]
    if (e.key === 'ArrowLeft' && row.parent && !collapsed.has(id)) { flip(id, true); e.preventDefault(); return }
    if (e.key === 'ArrowRight' && row.parent && collapsed.has(id)) { flip(id, false); e.preventDefault(); return }
    // by the rows' numbers, so a row that is not drawn is moved to: the list scrolls to it, then its button is focused
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp'].includes(e.key)) return
    e.preventDefault()
    const list = e.currentTarget
    const to = moveOf(e.key, at, shown.length, list.scrollTop, list.clientHeight || viewport)
    if (!to) return
    const target = shown[to.index].span.spanId
    if (virtual) {
      list.scrollTop = to.scrollTop
      setScrollTop(to.scrollTop)
      // the row is drawn after this render
      requestAnimationFrame(() => focusSpanButton(rootRef.current, target))
    } else {
      focusSpanButton(rootRef.current, target)
    }
  }, [shown, collapsed, flip, virtual, viewport])
  const tableRows = useMemo(() => (view === 'table' ? fall.rows.filter((r) => spanMatches(r.span, query)) : []), [view, fall.rows, query])
  const opened = fall.rows.find((r) => r.span.spanId === open)?.span
  const longest = fall.rows.reduce<TraceSpan | null>((m, r) => (!m || r.span.durationMs > m.durationMs ? r.span : m), null)
  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col gap-1 overflow-y-auto text-xs" data-testid="trace-waterfall" data-trace={trace.traceId} data-cluster={cluster}>
      <p className="sr-only" data-testid="trace-summary">
        {t('dashboards.traces.summary', { id: trace.traceId, count: trace.spans.length, services: fall.services.length, duration: duration(fall.durationMs) })}
        {longest ? ` ${t('dashboards.traces.longest', { name: longest.name, service: longest.service || '-', duration: duration(longest.durationMs) })}` : ''}
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-fg-neutral-muted [@container(max-height:10rem)]:hidden" aria-hidden>
        <span className="font-mono text-fg-neutral-muted">{trace.traceId}</span>
        <span>{t('dashboards.traces.spans', { count: trace.spans.length })}</span>
        <span>{t('dashboards.traces.services', { count: fall.services.length })}</span>
        <span>{duration(fall.durationMs)}</span>
      </div>
      {trace.hidden > 0 && <p className="text-fg-neutral-muted" data-testid="trace-hidden">{t('dashboards.traces.hidden', { count: trace.hidden })}</p>}
      {trace.truncated && <p className="text-fg-neutral-muted" data-testid="trace-truncated">{t(trace.source === 'file' ? 'dashboards.traces.truncatedFile' : 'dashboards.traces.truncated', { count: trace.spans.length, total: trace.total - trace.hidden })}</p>}
      {trace.partial && <p className="text-fg-neutral-muted" data-testid="trace-partial">{t('dashboards.traces.partial')}</p>}
      {repeatedIds(trace) > 0 && <p className="text-fg-neutral-muted" data-testid="trace-duplicate-ids">{t('dashboards.traces.duplicateIds', { count: repeatedIds(trace) })}</p>}
      {(trace.attributesCut ?? 0) > 0 && <p className="text-fg-neutral-muted" data-testid="trace-attributes-cut">{t('dashboards.traces.attributesCut', { count: trace.attributesCut })}</p>}
      <div className="flex items-center gap-2 [@container(max-height:7.5rem)]:hidden">
        <SearchInput
          size="xsmall"
          value={query}
          onValueChange={setQuery}
          placeholder={t('dashboards.traces.searchSpans')}
          aria-label={t('dashboards.traces.searchSpans')}
          className="min-w-0 flex-1"
          data-testid="trace-span-search"
        />
        {searching && <span className="shrink-0 text-fg-neutral-muted" role="status" data-testid="trace-span-matches">{t('dashboards.traces.matches', { count: matched.size, total: fall.rows.length })}{matchPlace > 0 ? ` ·${t('dashboards.traces.matchAt', { place: matchPlace, count: matched.size })}` : ''}</span>}
        {searching && matched.size > 0 && view === 'waterfall' && (
          <>
            <ActionButton size="xsmall" className="shrink-0" data-testid="trace-match-prev" onClick={() => stepSearch(-1)}>{t('dashboards.traces.matchPrev')}</ActionButton>
            <ActionButton size="xsmall" className="shrink-0" data-testid="trace-match-next" onClick={() => stepSearch(1)}>{t('dashboards.traces.matchNext')}</ActionButton>
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 [@container(max-height:7.5rem)]:hidden [@container(max-height:10rem)]:flex-nowrap [@container(max-height:10rem)]:overflow-x-auto [@container(max-height:10rem)]:[&>*]:shrink-0 [@container(max-height:10rem)]:shrink-0" data-testid="trace-toolbar">
        <SegmentedControl aria-label={t('dashboards.traces.views')} className="[&>button]:min-h-6 [&>button]:px-3 [&>button]:text-xs" value={view} onValueChange={setView}
          options={(['waterfall', 'table', 'stats', 'flame'] as const).map((v) => ({ value: v, label: t(`dashboards.traces.view.${v}`), testId: `trace-view-${v}` }))} />
        {view === 'waterfall' && (
          <>
            <ActionButton size="xsmall" data-testid="trace-collapse-all"
              onClick={() => setCollapsed(new Set(fall.rows.filter((r) => r.parent).map((r) => r.span.spanId)))}>{t('dashboards.traces.collapseAll')}</ActionButton>
            <ActionButton size="xsmall" data-testid="trace-expand-all"
              onClick={() => setCollapsed(new Set())}>{t('dashboards.traces.expandAll')}</ActionButton>
            <ActionButton size="xsmall" data-testid="trace-expand-level"
              disabled={collapsed.size === 0} onClick={() => setCollapsed((c) => expandOneLevel(fall.rows, c))}>{t('dashboards.traces.expandLevel')}</ActionButton>
            <div role="group" aria-label={t('dashboards.traces.colorBy')} className="flex min-w-0 flex-wrap items-center gap-1 text-fg-neutral-muted [@container(max-height:10rem)]:flex-nowrap" data-testid="trace-color-basis">
              {t('dashboards.traces.colorBy')}
              {COLOR_BASES.map((b) => (
                <Chip key={b} size="tiny" selected={basis === b} onClick={() => setBasis(b)} data-testid={`trace-color-${b}`}>{t(`dashboards.traces.colorBasis.${b}`)}</Chip>
              ))}
            </div>
            <Toggle on={matchesOnly} onChange={setMatchesOnly} testId="trace-matches-only">{t('dashboards.traces.matchesOnly')}</Toggle>
            <Toggle on={showPath} onChange={setShowPath} testId="trace-critical-path">{t('dashboards.traces.criticalPath')}</Toggle>
          </>
        )}
        <ActionButton size="xsmall" className="ml-auto" data-testid="trace-download-jaeger" onClick={() => download('jaeger')}>{t('dashboards.traces.downloadJaeger')}</ActionButton>
        <ActionButton size="xsmall" data-testid="trace-download-otlp" onClick={() => download('otlp')}>{t('dashboards.traces.downloadOtlp')}</ActionButton>
      </div>
      {view === 'waterfall' && basis !== 'service' && (
        <ul className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-fg-neutral-muted" aria-label={t('dashboards.traces.legend')} data-testid="trace-color-legend">
          {legend(basis, tokens, trace.spans ?? [], t('dashboards.traces.legendUnset')).map((e) => (
            <li key={e.label} className="flex items-center gap-1" data-token={e.token}>
              <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-sm forced-color-adjust-none" style={{ background: tokenColor(e.token) }} />{e.label}
            </li>
          ))}
        </ul>
      )}
      {view === 'waterfall' && start?.notApplied && <p className="text-fg-neutral-muted [overflow-wrap:anywhere]" data-testid="trace-filters-not-applied">{t('dashboards.traces.filtersNotApplied', { list: start.notApplied.join(' · ') })}</p>}
      {view === 'waterfall' && path && <p className="text-fg-neutral-muted" data-testid="trace-critical-note">{t('dashboards.traces.criticalNote', { count: path.size })}</p>}
      {view === 'waterfall' && (
        <>
          <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_5rem] gap-2 px-1 text-fg-neutral-muted [@container(max-height:10rem)]:hidden" aria-hidden data-testid="trace-axis">
            <span />
            <span className="@container relative h-4">
              {ticks.map((k, i) => (
                <span key={i} className={`absolute top-0 whitespace-nowrap font-mono ${i % 2 ? '@max-[18rem]:hidden' : ''}`} style={{ left: `${k.left}%`, transform: i === 0 ? undefined : i === ticks.length - 1 ? 'translateX(-100%)' : 'translateX(-50%)' }}>{duration(k.ms)}</span>
              ))}
            </span>
            <span />
          </div>
          <ul ref={listRef} className={`${opened ? 'min-h-32 [@container(max-height:20rem)]:min-h-16' : 'min-h-16'} flex-1 overflow-auto [overflow-anchor:none]`} data-list-bounded data-testid="trace-spans" data-drawn={virtual ? 'window' : 'all'} onKeyDown={onKeys}
            onScroll={virtual ? (e) => { setScrollTop(Math.min(e.currentTarget.scrollTop, maxScrollTop(shown.length, e.currentTarget.clientHeight || viewport))); setViewport(e.currentTarget.clientHeight || viewport) } : undefined}>
            {rowWindow && rowWindow.before > 0 && <li aria-hidden style={{ height: rowWindow.before }} data-testid="trace-rows-before" />}
            {(rowWindow ? shown.slice(rowWindow.first, rowWindow.last) : shown).map((row, k) => (
              <SpanRow key={row.span.spanId} found={searching ? matched.has(row.span.spanId) : undefined} row={row} token={barToken(row.span, basis, tokens)} open={open === row.span.spanId} paneId={paneId} onToggle={toggle}
                hidden={collapsed.has(row.span.spanId) ? below.get(row.span.spanId) ?? 0 : undefined} onFold={flip} critical={path ? path.has(row.span.spanId) : undefined} stretches={stretches ? stretchBars(stretches.get(row.span.spanId), fall.startMs, fall.durationMs) : undefined} genai={genai}
                pos={posOf((rowWindow?.first ?? 0) + k, shown.length, virtual)} />
            ))}
            {rowWindow && rowWindow.after > 0 && <li aria-hidden style={{ height: rowWindow.after }} data-testid="trace-rows-after" />}
          </ul>
        </>
      )}
      {view === 'table' && (
        <div className="min-h-0 flex-1 overflow-auto" data-testid="trace-span-table-wrap">
          <Table size="compact" className="text-left" data-testid="trace-span-table">
            <caption className="sr-only">{t('dashboards.traces.tableCaption', { count: fall.rows.length })}</caption>
            <TableHead>
              <tr>
                <Th scope="col" className="font-normal">{t('dashboards.traces.service')}</Th>
                <Th scope="col" className="font-normal">{t('dashboards.traces.name')}</Th>
                <Th scope="col" className="font-normal">{t('dashboards.traces.start')}</Th>
                <Th scope="col" align="right" className="font-normal">{t('dashboards.traces.duration')}</Th>
                <Th scope="col" className="font-normal">{t('dashboards.traces.status')}</Th>
                {genai && <Th scope="col" align="right" className="font-normal">{t('dashboards.traces.tokens')}</Th>}
              </tr>
            </TableHead>
            <TableBody divided={false}>
              {tableRows.slice(0, TABLE_ROWS_MAX).map((r) => {
                const g = genAIOf(r.span)
                return (
                  <tr key={r.span.spanId} className={`border-t border-stroke-neutral-muted ${open === r.span.spanId ? 'bg-bg-neutral-weak' : ''}`} aria-current={open === r.span.spanId ? 'true' : undefined} data-testid="trace-table-row">
                    <Td className="text-fg-neutral-muted">{r.span.service || '-'}</Td>
                    <Td><LinkButton tone="neutral" className="text-fg-neutral text-left" data-span-id={r.span.spanId} aria-expanded={open === r.span.spanId} aria-controls={open === r.span.spanId ? paneId : undefined} onClick={() => toggle(r.span.spanId)}>{r.span.name}</LinkButton></Td>
                    <Td className="font-mono text-fg-neutral-muted">{formatTime(r.span.start)}</Td>
                    <Td align="right" className="font-mono text-fg-neutral-muted">{duration(r.span.durationMs)}</Td>
                    <Td className="text-fg-neutral-muted">{r.span.status || '-'}</Td>
                    {genai && <Td align="right" className="font-mono text-fg-neutral-muted">{g ? tokensText(g.inputTokens, g.outputTokens) : ''}</Td>}
                  </tr>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}
      {view === 'table' && tableRows.length > TABLE_ROWS_MAX && <p className="text-fg-neutral-muted" data-testid="trace-table-cut">{t('dashboards.traces.tableCut', { count: TABLE_ROWS_MAX })} · {t('dashboards.traces.more', { count: tableRows.length - TABLE_ROWS_MAX })}</p>}
      {view === 'flame' && <TraceFlame spans={trace.spans} />}
      {view === 'stats' && (
        <div className="min-h-0 flex-1 overflow-auto" data-testid="trace-stats-wrap">
          <div role="group" aria-label={t('dashboards.traces.statsBy')} className="mb-1 flex gap-1">
            {(['service', 'name'] as const).map((k) => (
              <Chip key={k} size="tiny" selected={by === k} onClick={() => setBy(k)} data-testid={`trace-stats-by-${k}`}>{t(`dashboards.traces.by.${k}`)}</Chip>
            ))}
          </div>
          <Table size="compact" className="text-left" data-testid="trace-stats">
            <caption className="sr-only">{t('dashboards.traces.statsCaption', { count: trace.spans.length })}</caption>
            <TableHead>
              <tr>
                <Th scope="col" className="font-normal">{t(`dashboards.traces.by.${by}`)}</Th>
                <Th scope="col" align="right" className="font-normal">{t('dashboards.traces.count')}</Th>
                <Th scope="col" align="right" className="font-normal">{t('dashboards.traces.total')}</Th>
                <Th scope="col" align="right" className="font-normal">{t('dashboards.traces.self')}</Th>
                <Th scope="col" align="right" className="font-normal">{t('dashboards.traces.max')}</Th>
                <Th scope="col" align="right" className="font-normal">{t('dashboards.traces.errors')}</Th>
              </tr>
            </TableHead>
            <TableBody divided={false}>
              {stats.map((r) => (
                <tr key={r.key} className="border-t border-stroke-neutral-muted" data-testid="trace-stats-row">
                  <Th scope="row" className="font-normal text-fg-neutral [overflow-wrap:anywhere]">{r.key}</Th>
                  <Td align="right" className="font-mono text-fg-neutral-muted">{r.count}</Td>
                  <Td align="right" className="font-mono text-fg-neutral-muted">{duration(r.totalMs)}</Td>
                  <Td align="right" className="font-mono text-fg-neutral-muted">{duration(r.selfMs)}</Td>
                  <Td align="right" className="font-mono text-fg-neutral-muted">{duration(r.maxMs)}</Td>
                  <Td align="right" className="font-mono text-fg-neutral-muted">{r.errors}</Td>
                </tr>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {fall.more > 0 && <p className="text-fg-neutral-muted" data-testid="trace-more">{t('dashboards.traces.more', { count: fall.more })}</p>}
      {opened && (
        <Box id={paneId} role="region" padding="sm" className="max-h-[45%] shrink-0 overflow-auto" data-testid="trace-span-pane" aria-label={t('dashboards.traces.pane', { name: opened.name })}>
          <div className="mb-1 flex gap-2" data-testid="trace-span-steps">
            {view === 'waterfall' && rowAbove && <ActionButton size="xsmall" data-testid="trace-span-above" onClick={() => goTo(rowAbove.span.spanId)}>{t('dashboards.traces.spanAbove')}</ActionButton>}
            {view === 'waterfall' && rowBelow && <ActionButton size="xsmall" data-testid="trace-span-below" onClick={() => goTo(rowBelow.span.spanId)}>{t('dashboards.traces.spanBelow')}</ActionButton>}
            <ActionButton size="xsmall" className="ml-auto" data-testid="trace-span-close" aria-label={t('dashboards.traces.paneCloseFor', { name: opened.name })} onClick={() => closePane(opened.spanId)}>{t('dashboards.traces.paneClose')}</ActionButton>
          </div>
          <SpanPane span={opened} spans={trace.spans} cluster={cluster} fromFile={trace.source === 'file'} store={store} onFilter={setQuery} onCopy={copy} copied={copied} />
          {renderSpanActions && <div className="mt-2 flex flex-wrap items-start gap-2" data-testid="trace-span-actions">{renderSpanActions(opened)}</div>}
        </Box>
      )}
    </div>
  )
}


const tokensText = (i?: number, o?: number) => (i === undefined && o === undefined ? '' : `${i ?? '-'} / ${o ?? '-'}`)

// the stretches of a span on the critical path as places on the trace's time axis, in percent
const stretchBars = (list: { from: number; to: number }[] | undefined, startMs: number, durationMs: number) => {
  const total = Math.max(durationMs, 1e-6)
  return (list ?? []).map((s) => ({ left: ((s.from - startMs) / total) * 100, width: Math.max(0.2, ((s.to - s.from) / total) * 100) }))
}

const SpanRow = memo(function SpanRow({ row, token, open, paneId, onToggle, found, hidden, onFold, critical, stretches, genai, pos }: {
  row: WaterfallRow; token: string; open: boolean; paneId: string; onToggle: (id: string) => void; found: boolean | undefined
  // the spans a collapsed row hides (undefined: the row is not collapsed)
  hidden: number | undefined; onFold: (id: string, collapse: boolean) => void
  // the span is on the approximate critical path (undefined: the path is not asked for)
  critical: boolean | undefined
  // the stretches of the span that the critical path runs through, on the trace's axis (undefined: the path is not asked for)
  stretches: { left: number; width: number }[] | undefined
  // some span of the trace is a GenAI span: the token column is drawn
  genai: boolean
  // the row's place among all the rows, set while the list draws only a window of them
  pos?: { at: number; of: number }
}) {
  const { t } = useTranslation()
  const { span, depth } = row
  const g = genai ? genAIOf(span) : null
  const collapsed = hidden !== undefined
  // A search marks the rows it found (a band and a bold name); no row is faded, so every row keeps its text contrast.
  return (
    <li className={`border-t border-l-2 border-stroke-neutral-muted first:border-t-0 ${found ? 'border-l-fg-brand' : 'border-l-transparent'}`} data-testid="trace-span-row" aria-posinset={pos?.at} aria-setsize={pos?.of} data-span={span.spanId} data-depth={depth} data-match={found === undefined ? undefined : String(found)} data-critical={critical === undefined ? undefined : String(critical)}>
      <button
        type="button"
        className={`list-row grid min-h-6 w-full ${genai ? 'grid-cols-[minmax(0,2fr)_minmax(0,3fr)_5rem_5rem]' : 'grid-cols-[minmax(0,2fr)_minmax(0,3fr)_5rem] [@container(max-width:16rem)]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]'} items-center gap-2 px-1 py-0 text-xs focus-visible:outline-2 focus-visible:outline-(--ui-focus) aria-expanded:bg-(--ui-weak)`}
        aria-expanded={open}
        aria-controls={open ? paneId : undefined}
        data-row-button
        data-span-id={span.spanId}
        onClick={() => onToggle(span.spanId)}
      >
        <span className="flex min-w-0 items-center gap-1" style={{ paddingLeft: `${Math.min(depth, 24) * 10}px` }}>
          <ChevronRight aria-hidden className={`h-3 w-3 shrink-0 text-fg-neutral-muted transition-transform ${collapsed ? '' : row.parent ? 'rotate-90' : 'invisible'}`} />
          {g && <Bot aria-hidden className="h-3 w-3 shrink-0 text-fg-neutral-muted" data-testid="trace-genai-icon" />}
          <span className="truncate text-fg-neutral-muted [@container(max-width:16rem)]:hidden">{span.service || '-'}</span>
          <span className={`truncate text-fg-neutral ${found ? 'font-semibold' : ''}`} title={span.name}>{span.name}</span>
          {collapsed && <span className="shrink-0 text-fg-neutral-muted" data-testid="trace-collapsed-count">{t('dashboards.traces.collapsedCount', { count: hidden })}</span>}
          {critical && <span className="sr-only">{t('dashboards.traces.onCriticalPath')}</span>}
        </span>
        <span aria-hidden className="relative h-2.5 rounded-full bg-bg-neutral-weak">
          <span className={`absolute inset-y-0 rounded-full forced-color-adjust-none ${critical ? 'ring-1 ring-fg-neutral' : ''}`} style={{ left: `${row.left}%`, width: `${Math.min(row.width, 100 - row.left)}%`, background: tokenColor(token) }} />
          {stretches?.map((s, k) => <span key={k} className="absolute inset-y-0 rounded-full bg-bg-neutral-inverted forced-color-adjust-none" style={{ left: `${s.left}%`, width: `${Math.min(s.width, 100 - s.left)}%`, height: '40%', top: '30%' }} data-testid="trace-critical-stretch" />)}
        </span>
        <span className="text-right font-mono text-fg-neutral-muted [@container(max-width:16rem)]:hidden">{duration(span.durationMs)}{span.status === 'ERROR' ? ' !' : ''}</span>
        {genai && <span className="text-right font-mono text-fg-neutral-muted" data-testid="trace-tokens">{g ? tokensText(g.inputTokens, g.outputTokens) : ''}</span>}
      </button>
      {row.parent && (
        <LinkButton className="sr-only focus-visible:not-sr-only" aria-expanded={!collapsed} data-testid="trace-fold" onClick={() => onFold(span.spanId, !collapsed)}>
          {t(collapsed ? 'dashboards.traces.expandChildren' : 'dashboards.traces.collapseChildren', { name: span.name })}
        </LinkButton>
      )}
    </li>
  )
})

// One part of the span's pane, as an accordion section: a button in a heading opens and closes it.
function Section({ id, title, open, onToggle, children, testId }: { id: string; title: string; open: boolean; onToggle: () => void; children: ReactNode; testId: string }) {
  return (
    <section className="border-t border-stroke-neutral-muted first:border-t-0" data-testid={testId}>
      <h3 className="m-0 text-xs font-normal">
        <ListItem className="gap-1 px-1 py-1 text-xs" aria-expanded={open} aria-controls={id} onPress={onToggle}
          prefix={<ChevronRight aria-hidden className={`h-3 w-3 shrink-0 text-fg-neutral-muted ${open ? 'rotate-90' : ''}`} />}>
          {title}
        </ListItem>
      </h3>
      <div id={id} hidden={!open}>{children}</div>
    </section>
  )
}

// A span's duration against the trace store's own: one TraceQL metrics read of the same service and name (quantiles over an
// hour either side), made when the button is pressed and never otherwise. A trace read from a file has no store to ask.
// The read goes the way the trace was read (`store`: its named store, namespace route or dashboard), so it compares with the same store.
function useStoreRank(span: TraceSpan, cluster: string, store: StoreRead | undefined): [StoreRankState, () => void] {
  const [held, setHeld] = useState<StoreRank | null>(null)
  const spanId = span.spanId
  const ctl = useRef<AbortController | null>(null)
  // a read still under way ends with the pane or when another span is opened
  useEffect(() => () => ctl.current?.abort(), [spanId])
  const read = useCallback(() => {
    if (!mayRead(held, spanId)) return
    ctl.current?.abort()
    const c = new AbortController()
    ctl.current = c
    setHeld({ state: 'reading', spanId })
    dashboardQueries.run(() => traceApi.metrics(cluster, storeCompareQuery(span), storeCompareRange(span), c.signal, store?.dashboard, store?.namespace, undefined, store?.source))
      .then((answer) => {
        const place = storePlace(span.durationMs, answer)
        setHeld((h) => rankAfter(h, spanId, place ? { state: 'done', ...place } : { state: 'none' }))
      })
      .catch((e: unknown) => { if (!c.signal.aborted) setHeld((h) => rankAfter(h, spanId, { state: 'failed', reason: errorText(e) })) })
  }, [cluster, span, spanId, store, held])
  return [rankFor(held, spanId), read]
}

function SpanPane({ span, spans, cluster, fromFile, store, onFilter, onCopy, copied }: {
  span: TraceSpan
  cluster: string
  fromFile: boolean
  store?: StoreRead | null
  // the spans read, for the duration's percentile among those of the same service and name
  spans: readonly TraceSpan[]
  // an attribute's Filter puts its key=value in the search box; Copy puts `key=value` on the clipboard
  onFilter: (query: string) => void
  onCopy: (text: string) => void
  copied: string | null
}) {
  const { t } = useTranslation()
  const rank = useMemo(() => durationPercentile(span, spans), [span, spans])
  const [storeRank, readStore] = useStoreRank(span, cluster, store ?? undefined)
  const storeText = storeRank.state === 'done'
    ? (storeRank.low === null ? t('dashboards.traces.storeBelow', { high: storeRank.high }) : storeRank.high === null ? t('dashboards.traces.storeAbove', { low: storeRank.low }) : t('dashboards.traces.storeBetween', { low: storeRank.low, high: storeRank.high }))
    : storeRank.state === 'none' ? t('dashboards.traces.storeNone') : storeRank.state === 'failed' ? t('dashboards.traces.storeFailed', { reason: storeRank.reason }) : storeRank.state === 'reading' ? t('dashboards.traces.storeReading') : ''
  const base = useId()
  const [sections, setSections] = useState({ span: true, attributes: true, input: true, output: true })
  const flip = (k: keyof typeof sections) => setSections((s) => ({ ...s, [k]: !s[k] }))
  const g = useMemo(() => genAIOf(span), [span])
  const facts: [string, string][] = [
    [t('dashboards.traces.service'), span.service || '-'],
    [t('dashboards.traces.namespace'), span.namespace || '-'],
    [t('dashboards.traces.name'), span.name],
    [t('dashboards.traces.kind'), span.kind || '-'],
    [t('dashboards.traces.status'), [span.status, span.statusMessage].filter(Boolean).join(': ') || '-'],
    [t('dashboards.traces.start'), formatTime(span.start)],
    [t('dashboards.traces.duration'), duration(span.durationMs)],
    ...(rank ? [[t('dashboards.traces.percentile'), t('dashboards.traces.percentileBadge', { percentile: rank.percentile, count: rank.of })] as [string, string]] : []),
    [t('dashboards.traces.spanId'), span.spanId],
    [t('dashboards.traces.parent'), span.parentSpanId || '-'],
  ]
  const attributes = Object.entries(span.attributes ?? {}).sort(([a], [b]) => a.localeCompare(b))
  const genFacts: [string, string][] = g ? ([
    [t('dashboards.traces.genaiSystem'), g.system], [t('dashboards.traces.genaiOperation'), g.operation], [t('dashboards.traces.genaiModel'), g.model],
    [t('dashboards.traces.genaiTokens'), tokensText(g.inputTokens, g.outputTokens)],
  ] as [string, string | undefined][]).filter((f): f is [string, string] => !!f[1]) : []
  return (
    <div>
      <p className="sr-only">{t('dashboards.traces.pane', { name: span.name })}</p>
      <Section id={`${base}-span`} testId="trace-section-span" title={t('dashboards.traces.sectionSpan')} open={sections.span} onToggle={() => flip('span')}>
        <Table size="compact" className="text-left">
          <caption className="sr-only">{t('dashboards.traces.pane', { name: span.name })}</caption>
          <TableBody divided={false}>
            {[...facts, ...genFacts].map(([k, v], i) => (
              <tr key={`${k}-${i}`}>
                <Th scope="row" className="w-1/3 align-top font-normal text-fg-neutral-muted [overflow-wrap:anywhere]">{k}</Th>
                <Td className="font-mono text-fg-neutral [overflow-wrap:anywhere]">{v}</Td>
              </tr>
            ))}
          </TableBody>
        </Table>
        {!fromFile && store === null && <p className="px-1 py-1 text-fg-neutral-muted" data-testid="trace-store-mixed">{t('dashboards.traces.storeMixed')}</p>}
        {canCompare(fromFile, store) && (
          <div className="flex flex-wrap items-center gap-2 px-1 py-1" data-testid="trace-store-rank">
            <ActionButton size="xsmall" onClick={readStore} data-testid="trace-store-compare">{t('dashboards.traces.storeCompare')}</ActionButton>
            {storeText && <span className={storeRank.state === 'failed' ? 'text-fg-critical' : 'text-fg-neutral-muted'} role={storeRank.state === 'failed' ? 'alert' : 'status'} data-testid="trace-store-result">{storeText}</span>}
          </div>
        )}
      </Section>
      {g && g.input !== '' && (
        <Section id={`${base}-in`} testId="trace-section-input" title={t('dashboards.traces.genaiInput')} open={sections.input} onToggle={() => flip('input')}>
          <pre className="m-0 whitespace-pre-wrap px-1 py-0.5 font-mono text-fg-neutral [overflow-wrap:anywhere]" data-testid="trace-genai-input">{g.input}</pre>
        </Section>
      )}
      {g && g.output !== '' && (
        <Section id={`${base}-out`} testId="trace-section-output" title={t('dashboards.traces.genaiOutput')} open={sections.output} onToggle={() => flip('output')}>
          <pre className="m-0 whitespace-pre-wrap px-1 py-0.5 font-mono text-fg-neutral [overflow-wrap:anywhere]" data-testid="trace-genai-output">{g.output}</pre>
        </Section>
      )}
      {attributes.length > 0 && (
        <Section id={`${base}-attrs`} testId="trace-section-attributes" title={t('dashboards.traces.sectionAttributes', { count: attributes.length })} open={sections.attributes} onToggle={() => flip('attributes')}>
          <Table size="compact" className="text-left">
            <caption className="sr-only">{t('dashboards.traces.sectionAttributes', { count: attributes.length })}</caption>
            <TableBody divided={false}>
              {attributes.map(([k, v]) => (
                <tr key={k} data-testid="trace-span-attribute">
                  <Th scope="row" className="w-1/3 align-top font-normal text-fg-neutral-muted [overflow-wrap:anywhere]">{k}</Th>
                  <Td className="font-mono text-fg-neutral [overflow-wrap:anywhere]">{v}</Td>
                  <Td align="right" className="whitespace-nowrap">
                    <ActionButton size="xsmall" data-testid="trace-attribute-filter" aria-label={t('dashboards.traces.attributeFilterFor', { key: k })} onClick={() => onFilter(attributeFilter(k, v))}>{t('dashboards.traces.attributeFilter')}</ActionButton>
                    {' '}
                    <ActionButton size="xsmall" data-testid="trace-attribute-copy" aria-label={t('dashboards.traces.attributeCopyFor', { key: k })} onClick={() => onCopy(`${k}=${v}`)}>{copied === `${k}=${v}` ? t('dashboards.traces.copied') : t('dashboards.traces.attributeCopy')}</ActionButton>
                  </Td>
                </tr>
              ))}
            </TableBody>
          </Table>
        </Section>
      )}
    </div>
  )
}

export default TraceWaterfall
