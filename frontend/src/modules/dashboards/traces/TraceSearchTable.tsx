import { useMemo, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp } from 'lucide-react'

import { formatTime } from '../zoneTime'
import { traceApi, type FoundTrace, type TraceSearchRead } from '../api'
import { dashboardQueries, TRACE_SEARCH_LIMIT, TRACE_SEARCH_MAX } from '../queries'
import { errorText } from '../variableState'
import { formattedText, formatValue } from '../format'
import { TRACE_COLUMNS, searchKey, shownColumn, sortShown, sortTraceRows, toggleColumn, tracesShown, traceRows, type TraceColumn, type TraceSort } from './traceSearch'
import { withTrace } from './traceParam'
import TraceScatter from './scatter/TraceScatter'
import { togglePick } from './scatter/scatterModel'
import { withCompare } from './diff/compareParam'
import { withFiles } from './upload/filesParam'
import { Toggle } from '../edit/controls'

// A TraceQL search drawn in a table panel: a row a trace (traceSearch.ts), its trace ID a link that opens the trace
// drawer on this screen (?trace=, traceParam.ts). The table holds the rows the search read and reads nothing per row.
// "Load more" asks the same search once more with the limit raised by a step (one read a press, the store's own limits
// and the per-person trace read minute still apply) and shows what that read gave; a new answer of the panel replaces it.
export default function TraceSearchTable({ traces: given, title, tookMs, search, readKey }: { traces: FoundTrace[]; title: string; tookMs?: number; search?: TraceSearchRead; readKey?: string }) {
  const { t } = useTranslation()
  const location = useLocation()
  const [chosenSort, setSort] = useState<TraceSort>(null)
  // the two traces picked to compare, by the points or the checkboxes; they are read only when the comparison opens
  const [picks, setPicks] = useState<string[]>([])
  const [more, setMore] = useState<{ key: string; traces: FoundTrace[]; limit: number; ms: number } | null>(null)
  const [hidden, setHidden] = useState<ReadonlySet<TraceColumn>>(() => new Set())
  const [picking, setPicking] = useState(false)
  const [reading, setReading] = useState(false)
  const [failure, setFailure] = useState('')
  // the panel hands over a new array at each draw, so what the extra read belongs to is the panel's read, by its key
  const key = searchKey(search, readKey)
  const extended = more && more.key === key ? more : null
  const traces = tracesShown(more, key, given)
  const limit = extended?.limit ?? search?.limit ?? 0
  const ms = extended?.ms ?? tookMs
  // a search that came back full may hold more; one that came back short has given all it has
  const canMore = !!search && traces.length >= limit && limit < TRACE_SEARCH_MAX
  const loadMore = async () => {
    if (!search || reading) return
    const next = Math.min(TRACE_SEARCH_MAX, limit + TRACE_SEARCH_LIMIT)
    setReading(true)
    setFailure('')
    try {
      const { value, ms: took } = await dashboardQueries.runMeasured(() => traceApi.search(search.cluster, search.expr, { start: search.start, end: search.end, limit: next, spss: search.spss }, undefined, search.dashboard, search.namespace, search.origin, search.source))
      setMore({ key, traces: value.traces ?? [], limit: next, ms: took })
    } catch (e) {
      setFailure(errorText(e))
    } finally {
      setReading(false)
    }
  }
  const base = useMemo(() => traceRows(traces), [traces])
  const sort = sortShown(chosenSort, hidden)
  const rows = sortTraceRows(base, sort)
  const allColumns: { key: 'pick' | 'traceId' | 'start' | 'service' | 'name' | 'duration' | 'matched' | 'errors'; label: string; sortable: boolean; numeric?: boolean }[] = [
    { key: 'pick', label: t('dashboards.traces.compare.pickHead'), sortable: false },
    { key: 'traceId', label: t('dashboards.traces.traceId'), sortable: false },
    { key: 'start', label: t('dashboards.traces.start'), sortable: true },
    { key: 'service', label: t('dashboards.traces.service'), sortable: true },
    { key: 'name', label: t('dashboards.traces.name'), sortable: true },
    { key: 'duration', label: t('dashboards.traces.duration'), sortable: true, numeric: true },
    { key: 'matched', label: t('dashboards.traces.matched'), sortable: true, numeric: true },
    { key: 'errors', label: t('dashboards.traces.errorSpans'), sortable: true, numeric: true },
  ]
  const columns = allColumns.filter((c) => shownColumn(hidden, c.key))
  const show = (k: string) => shownColumn(hidden, k)
  return (
    <div className="h-full overflow-auto" data-list-bounded data-testid="trace-search-table">
      <TraceScatter rows={base} picks={picks} onPick={(id) => setPicks((p) => togglePick(p, id))} />
      <div className="flex flex-wrap items-center gap-3 px-1 py-1 text-xs">
        <span className="text-slate-300" data-testid="trace-search-summary">
          {ms === undefined ? t('dashboards.traces.found', { count: rows.length }) : t('dashboards.traces.foundIn', { count: rows.length, ms: Math.round(ms) })}
        </span>
        {canMore && (reading
          ? <span className="text-slate-400" data-testid="trace-more-reading">{t('dashboards.traces.readingMore')}</span>
          : <button type="button" className="h-8 rounded-md border border-hairline px-2 text-primary-400 hover:underline focus-visible:outline-2 focus-visible:outline-primary-400" onClick={() => void loadMore()} data-testid="trace-more">{t('dashboards.traces.loadMore', { count: Math.min(TRACE_SEARCH_MAX, limit + TRACE_SEARCH_LIMIT) })}</button>)}
        {failure && <span className="text-notice-text-failed" role="alert" data-testid="trace-more-failed">{t('dashboards.traces.moreFailed', { reason: failure })}</span>}
        {picks.length === 2 ? (
          <Link to={{ pathname: location.pathname, search: withCompare(location.search, picks[0], picks[1]) }} className="rounded-sm text-primary-400 hover:underline focus-visible:outline-2 focus-visible:outline-primary-400" data-testid="trace-compare-link">
            {t('dashboards.traces.compare.open')}
          </Link>
        ) : <span className="text-slate-400" data-testid="trace-compare-hint">{t('dashboards.traces.compare.pickTwoPaths', { count: picks.length })}</span>}
        <button type="button" className="h-8 rounded-md border border-hairline px-2 text-slate-300 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-primary-400" aria-expanded={picking} onClick={() => setPicking((p) => !p)} data-testid="trace-columns">{t('dashboards.traces.columns')}</button>
        {picking && (
          <fieldset className="flex flex-wrap items-center gap-3 text-slate-300" data-testid="trace-columns-list">
            <legend className="sr-only">{t('dashboards.traces.columns')}</legend>
            {TRACE_COLUMNS.map((c) => (
              <Toggle key={c} on={!hidden.has(c)} onChange={() => setHidden((h) => toggleColumn(h, c))} testId={`trace-column-${c}`}>
                {allColumns.find((a) => a.key === c)?.label}
              </Toggle>
            ))}
          </fieldset>
        )}
        <Link to={{ pathname: location.pathname, search: withFiles(location.search) }} className="rounded-sm text-primary-400 hover:underline focus-visible:outline-2 focus-visible:outline-primary-400" data-testid="trace-files-link">
          {t('dashboards.traces.files.link')}
        </Link>
      </div>
      <table className="w-full text-left text-xs">
        <caption className="sr-only">{t('dashboards.traces.searchCaption', { title, count: rows.length })}</caption>
        <thead className="sticky top-0 bg-slate-800 text-slate-400">
          <tr>
            {columns.map((c) => {
              const active = sort?.key === c.key
              return (
                <th key={c.key} scope="col" className={`px-1 py-0.5 font-medium ${c.numeric ? 'text-right' : ''}`} aria-sort={active ? (sort?.desc ? 'descending' : 'ascending') : 'none'}>
                  {c.sortable ? (
                    <button
                      type="button"
                      className="inline-flex min-h-6 items-center gap-1 rounded-sm px-1 hover:text-ink focus-visible:outline-2 focus-visible:outline-primary-400"
                      onClick={() => setSort(active ? { key: c.key as NonNullable<TraceSort>['key'], desc: !sort?.desc } : { key: c.key as NonNullable<TraceSort>['key'], desc: c.key === 'duration' || c.key === 'start' || c.key === 'matched' || c.key === 'errors' })}
                    >
                      {c.label}
                      {active && (sort?.desc ? <ArrowDown aria-hidden className="h-3 w-3" /> : <ArrowUp aria-hidden className="h-3 w-3" />)}
                    </button>
                  ) : <span className="inline-flex min-h-6 items-center px-1">{c.label}</span>}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody className="text-slate-100">
          {rows.map((r) => (
            <tr key={r.traceId} className="border-t border-hairline" data-testid="trace-search-row">
              <td className="px-2 py-1">
                <Toggle on={picks.includes(r.traceId)} onChange={() => setPicks((p) => togglePick(p, r.traceId))} testId="trace-search-pick"><span className="sr-only">{t('dashboards.traces.compare.pick', { id: r.traceId.slice(0, 16) })}</span></Toggle>
              </td>
              <td className="px-2 py-1 font-mono">
                <Link
                  to={{ pathname: location.pathname, search: withTrace(location.search, r.traceId) }}
                  className="rounded-sm text-primary-400 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400"
                  aria-label={t('dashboards.traces.open', { id: r.traceId })}
                  data-testid="trace-search-link"
                >
                  {r.traceId.slice(0, 16)}
                </Link>
              </td>
              {show('start') && <td className="px-2 py-1 whitespace-nowrap">{Number.isNaN(r.startMs) ? '-' : formatTime(r.startMs)}</td>}
              {show('service') && <td className="px-2 py-1">{r.service || '-'}</td>}
              {show('name') && <td className="px-2 py-1">{r.name || '-'}</td>}
              {show('duration') && <td className="px-2 py-1 text-right font-mono">{formattedText(formatValue(r.durationMs, 'ms'))}</td>}
              {show('matched') && <td className="px-2 py-1 text-right font-mono">{r.matched}</td>}
              {show('errors') && <td className="px-2 py-1 text-right font-mono">{r.errors > 0 ? r.errors : '-'}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
