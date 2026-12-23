import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { BarChart3, Copy, Filter, FilterX, X } from 'lucide-react'

import type { LogSearchLine } from '@/services/api/types'
import { formatTime } from '../zoneTime'
import AskNote from '../ai/AskNote'
import { logLineNote } from '../ai/notes'
import type { LogLevel } from '../panels/logLines'
import { canContext, contextApi, contextParams, contextRows, type ContextRows } from './context'
import { jsonFields, jsonText, labelFields, lineAsText, markSources, sourcesOf, stepDrawer, type LineField } from './drawer'
import type { Pick } from './facets'
import { canTail } from './tail'
import { valueStats } from './lineView'

type Tab = 'overview' | 'fields' | 'json'

interface Props {
  line: LogSearchLine
  level: LogLevel
  cluster?: string
  at: number
  count: number
  onMove: (to: number) => void
  onClose: () => void
  onPick: (p: Pick) => void
  onFollow: (l: LogSearchLine) => void
  // the lines the panel shows and their levels (the counts of a field's values are over these)
  lines?: LogSearchLine[]
  levels?: LogLevel[]
  // drawn inside the list under its row (the details mode "inline") rather than below the list
  inline?: boolean
}

const copy = (text: string) => void navigator.clipboard?.writeText(text)

// The drawer of one line: overview, fields (each to keep, drop or copy), JSON. Opening it reads nothing; "context" reads
// the line's neighbours once per press. Esc closes it, Up and Down move to the line before and after.
export default function LineDrawer({ line, level, cluster, at, count, onMove, onClose, onPick, onFollow, lines, levels, inline }: Props) {
  const { t } = useTranslation()
  const [tab, setTab] = useState<Tab>('overview')
  // the line the context button was pressed on: another line starts without it, so moving through lines reads nothing
  const [contextFor, setContextFor] = useState<string | null>(null)
  const key = `${line.ts}|${line.pod}|${line.container}|${line.line}`
  const context = contextFor === key
  const json = useMemo(() => jsonText(line.line), [line])
  const fields = useMemo(() => markSources([...labelFields(line, level), ...jsonFields(line.line)], sourcesOf(line)), [line, level])
  const host = useRef<HTMLElement>(null)
  // the drawer takes the focus when it opens, so Esc and the arrow keys reach it
  useEffect(() => host.current?.focus?.(), [])
  useEffect(() => {
    setTab((cur) => (cur === 'json' && !json ? 'overview' : cur))
  }, [line, json])
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      onMove(stepDrawer(at, e.key, count))
    }
  }
  const tabs: Tab[] = json ? ['overview', 'fields', 'json'] : ['overview', 'fields']
  return (
    <aside ref={host} tabIndex={-1} className={`${inline ? 'max-h-64' : 'max-h-[55%]'} min-h-0 shrink-0 overflow-auto border-t border-hairline pt-1 text-xs`} data-testid="logs-drawer" data-inline={inline ? 'true' : undefined} aria-label={t('dashboards.logView.drawer')} onKeyDown={onKey}>
      <div className="mb-1 flex items-center gap-2">
        <div role="tablist" className="flex gap-1">
          {tabs.map((k) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={`rounded-sm px-1.5 py-0.5${tab === k ? ' bg-slate-700' : ''}`} data-testid={`logs-drawer-tab-${k}`} onClick={() => setTab(k)}>
              {t(`dashboards.logView.tab.${k}`)}
            </button>
          ))}
        </div>
        <span className="text-slate-400">{t('dashboards.logView.position', { at: at + 1, count })}</span>
        <button type="button" className="ml-auto text-slate-300 hover:text-slate-100" aria-label={t('dashboards.logView.closeDrawer')} data-testid="logs-drawer-close" onClick={onClose}><X aria-hidden className="h-3 w-3" /></button>
      </div>
      {tab === 'overview' && (
        <div data-testid="logs-drawer-overview">
          <dl className="grid grid-cols-[max-content_1fr] gap-x-2">
            <dt className="text-slate-400">{t('dashboards.logView.time')}</dt>
            <dd><time dateTime={line.ts}>{formatTime(line.ts)}</time></dd>
            {level !== 'other' && <Fragment><dt className="text-slate-400">{t('dashboards.logView.field.level')}</dt><dd>{t(`dashboards.panel.logLevel.${level}`)}</dd></Fragment>}
            {labelFields(line, 'other').map((f) => <Fragment key={f.name}><dt className="text-slate-400">{f.name}</dt><dd>{f.value}</dd></Fragment>)}
          </dl>
          <p className="mt-1 whitespace-pre-wrap font-mono [overflow-wrap:anywhere]">{line.line}</p>
          <div className="mt-1 flex gap-3">
            <button type="button" className="text-primary-400 hover:underline" data-testid="logs-drawer-copy" onClick={() => copy(lineAsText(line))}><Copy aria-hidden className="mr-0.5 inline h-3 w-3" />{t('dashboards.logView.copyLine')}</button>
            {canContext(line) && <button type="button" className="text-primary-400 hover:underline" aria-pressed={context} data-testid="logs-drawer-context" onClick={() => setContextFor(context ? null : key)}>{t('dashboards.logView.context')}</button>}
            {canTail(line) && <button type="button" className="text-primary-400 hover:underline" data-testid="logs-drawer-follow" onClick={() => onFollow(line)}>{t('dashboards.logView.follow')}</button>}
          </div>
          {context && <ContextSection key={key} line={line} cluster={cluster} />}
          <div className="mt-1" key={`ai-${key}`}>
            <AskNote request={() => ({ task: 'explain_log_line', note: logLineNote(line, level, fields) })} label={t('dashboards.ai.cells.explainLine')} testId="logs-drawer-ai" />
          </div>
        </div>
      )}
      {tab === 'fields' && (
        <ul data-testid="logs-drawer-fields">
          {fields.length === 0 && <li className="text-slate-400">{t('dashboards.logView.noFields')}</li>}
          {fields.map((f) => <FieldRow key={`${f.source ?? ""}:${f.name}`} f={f} onPick={onPick} stats={lines && levels ? { lines, levels } : undefined} />)}
        </ul>
      )}
      {tab === 'json' && json && (
        <div>
          <pre className="whitespace-pre-wrap font-mono [overflow-wrap:anywhere]" data-testid="logs-drawer-json">{json}</pre>
          <button type="button" className="text-primary-400 hover:underline" onClick={() => copy(json)}><Copy aria-hidden className="mr-0.5 inline h-3 w-3" />{t('dashboards.logView.copyJson')}</button>
        </div>
      )}
    </aside>
  )
}

function FieldRow({ f, onPick, stats }: { f: LineField; onPick: (p: Pick) => void; stats?: { lines: LogSearchLine[]; levels: LogLevel[] } }) {
  const { t } = useTranslation()
  const [showStats, setShowStats] = useState(false)
  const counted = useMemo(() => (showStats && stats && f.field ? valueStats(stats.lines, stats.levels, f.field) : null), [showStats, stats, f.field])
  return (
    <li className="flex flex-wrap items-start gap-1 border-t border-hairline py-0.5 first:border-t-0" data-testid="logs-drawer-field">
      <span className="w-28 shrink-0 truncate text-slate-400" title={f.name}>{f.name}</span>
      {f.source && <span className="shrink-0 rounded bg-slate-700 px-1 text-[10px] text-slate-300" data-testid="logs-field-source" data-source={f.source}>{t(`dashboards.logView.source.${f.source}`)}</span>}
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{f.value}</span>
      {f.field && (
        <>
          <button type="button" className="text-slate-300 hover:text-slate-100" aria-label={t('dashboards.logView.keepValue', { name: f.name })} data-testid="logs-field-keep" onClick={() => onPick({ field: f.field!, value: f.value, mode: 'include' })}><Filter aria-hidden className="h-3 w-3" /></button>
          <button type="button" className="text-slate-300 hover:text-slate-100" aria-label={t('dashboards.logView.dropField', { name: f.name })} data-testid="logs-field-drop" onClick={() => onPick({ field: f.field!, value: f.value, mode: 'exclude' })}><FilterX aria-hidden className="h-3 w-3" /></button>
        </>
      )}
      {stats && f.field && (
        <button type="button" className="text-slate-300 hover:text-slate-100" aria-label={t('dashboards.logView.fieldStats', { name: f.name })} aria-pressed={showStats} data-testid="logs-field-stats" onClick={() => setShowStats((v) => !v)}><BarChart3 aria-hidden className="h-3 w-3" /></button>
      )}
      <button type="button" className="text-slate-300 hover:text-slate-100" aria-label={t('dashboards.logView.copyValue', { name: f.name })} data-testid="logs-field-copy" onClick={() => copy(f.value)}><Copy aria-hidden className="h-3 w-3" /></button>
      {counted && (
        <ul className="basis-full pl-28 text-slate-300" data-testid="logs-field-stats-list">
          {counted.values.map((v) => <li key={v.value} className="flex gap-2"><span className="w-10 shrink-0 text-right">{v.count}</span><span className="min-w-0 [overflow-wrap:anywhere]">{v.value}</span></li>)}
          <li className="text-slate-400">{t('dashboards.logView.fieldStatsOf', { count: counted.of, total: stats?.lines.length ?? 0 })}{counted.more > 0 ? ` ${t('dashboards.logView.fieldStatsMore', { count: counted.more })}` : ''}</li>
        </ul>
      )}
    </li>
  )
}

type Read = { status: 'loading' } | { status: 'done'; rows: ContextRows } | { status: 'failed' }

// The line's neighbours: mounted by the press, it makes the one read and no other.
function ContextSection({ line, cluster }: { line: LogSearchLine; cluster?: string }) {
  const { t } = useTranslation()
  const [read, setRead] = useState<Read>({ status: 'loading' })
  useEffect(() => {
    const params = contextParams(line)
    if (!params) {
      setRead({ status: 'failed' })
      return
    }
    const ctl = new AbortController()
    contextApi.read(params, cluster, ctl.signal).then(
      (res) => setRead({ status: 'done', rows: contextRows(res.lines ?? [], line, !!res.truncated) }),
      () => { if (!ctl.signal.aborted) setRead({ status: 'failed' }) },
    )
    return () => ctl.abort()
    // one read per press: the line it was pressed on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  if (read.status === 'loading') return <p className="mt-1 text-slate-400">{t('dashboards.logView.loading')}</p>
  if (read.status === 'failed') return <p className="mt-1 text-slate-300" role="status" data-testid="logs-context-failed">{t('dashboards.logView.contextFailed')}</p>
  const { before, after, line: anchor, cut } = read.rows
  const row = (l: LogSearchLine, key: string, here = false) => (
    <li key={key} className={`font-mono [overflow-wrap:anywhere]${here ? ' bg-slate-700/60' : ''}`} data-testid="logs-context-line" data-anchor={here}>
      <time dateTime={l.ts} className="mr-1 text-slate-400">{formatTime(l.ts)}</time>{l.line}
    </li>
  )
  return (
    <ol className="mt-1 space-y-0.5 border-t border-hairline pt-1" data-testid="logs-context">
      {before.map((l, i) => row(l, `b${i}`))}
      {row(anchor, 'a', true)}
      {after.map((l, i) => row(l, `n${i}`))}
      {cut && <li className="text-slate-400">{t('dashboards.logView.contextCut')}</li>}
    </ol>
  )
}
