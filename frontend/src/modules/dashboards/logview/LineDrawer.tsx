import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { BarChart3, Copy, Filter, FilterX, X } from '@/components/ui/icons'

import { Badge } from '@/components/ui/Badge'
import { IconButton } from '@/components/ui/IconButton'
import { LinkButton } from '@/components/ui/LinkButton'
import { ListItem } from '@/components/ui/ListItem'
import { Tabs } from '@/components/ui/Tabs'
import type { LogSearchLine } from '@/services/api/types'
import { formatTime } from '../zoneTime'
import AskNote from '../ai/AskNote'
import { screenLineNote } from '../ai/notes'
import type { LineLevel } from './levels'
import { canContext, contextApi, contextParams, contextRows, type ContextRows } from './context'
import { jsonFields, jsonText, labelFields, labelGroups, lineAsText, markSources, sourcesOf, stepDrawer, type LineField } from './drawer'
import type { Pick } from './facets'
import { canTail } from './tail'
import { valueStats } from './lineView'
import { Divider } from '@/components/ui/Divider'

type Tab = 'overview' | 'fields' | 'json'

interface Props {
  line: LogSearchLine
  level: LineLevel
  cluster?: string
  at: number
  count: number
  onMove: (to: number) => void
  onClose: () => void
  // none where the panel has its controls hidden: there is nowhere to take a filter off again
  onPick?: (p: Pick) => void
  onFollow: (l: LogSearchLine) => void
  // the lines the panel shows and their levels (the counts of a field's values are over these)
  lines?: LogSearchLine[]
  levels?: LineLevel[]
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
  const groups = useMemo(() => labelGroups(line, sourcesOf(line)), [line])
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
    <aside ref={host} tabIndex={-1} className={`${inline ? 'max-h-64' : 'max-h-[55%]'} min-h-0 shrink-0 scroll-pt-8 overflow-auto border-t border-stroke-neutral-muted pt-1 text-xs`} data-testid="logs-drawer" data-inline={inline ? 'true' : undefined} aria-label={t('dashboards.logView.drawer')} onKeyDown={onKey}>
      <div className="sticky top-0 z-10 mb-1 flex items-center gap-2 bg-bg-layer-default">
        <Tabs className="[&>button]:h-7" aria-label={t('dashboards.logView.drawer')} value={tab} onValueChange={setTab}
          tabs={tabs.map((k) => ({ value: k, label: t(`dashboards.logView.tab.${k}`), testId: `logs-drawer-tab-${k}` }))} />
        <span className="text-fg-neutral-muted">{t('dashboards.logView.position', { at: at + 1, count })}</span>
        <IconButton size="tiny" className="ml-auto" aria-label={t('dashboards.logView.closeDrawer')} data-testid="logs-drawer-close" onClick={onClose} icon={<X aria-hidden className="h-3 w-3" />} />
      </div>
      {tab === 'overview' && (
        <div data-testid="logs-drawer-overview">
          <dl className="grid grid-cols-[max-content_1fr] gap-x-2">
            <dt className="text-fg-neutral-muted">{t('dashboards.logView.time')}</dt>
            <dd><time dateTime={line.ts}>{formatTime(line.ts)}</time></dd>
            {level !== 'other' && <Fragment><dt className="text-fg-neutral-muted">{t('dashboards.logView.field.level')}</dt><dd>{t(`dashboards.panel.logLevel.${level}`)}</dd></Fragment>}
            {labelFields(line, 'other').map((f) => <Fragment key={f.name}><dt className="text-fg-neutral-muted">{f.name}</dt><dd>{f.value}</dd></Fragment>)}
          </dl>
          <p className="mt-1 whitespace-pre-wrap font-mono [overflow-wrap:anywhere]">{line.line}</p>
          <div className="mt-1 flex gap-3">
            <LinkButton className="min-h-6" data-testid="logs-drawer-copy" onClick={() => copy(lineAsText(line))}><Copy aria-hidden className="mr-1.5 inline h-3 w-3" />{t('dashboards.logView.copyLine')}</LinkButton>
            {canContext(line) && <LinkButton className="min-h-6" pressed={context} data-testid="logs-drawer-context" onClick={() => setContextFor(context ? null : key)}>{t('dashboards.logView.context')}</LinkButton>}
            {canTail(line) && <LinkButton className="min-h-6" data-testid="logs-drawer-follow" onClick={() => onFollow(line)}>{t('dashboards.logView.follow')}</LinkButton>}
          </div>
          {context && <ContextSection key={key} line={line} cluster={cluster} />}
          <div className="mt-1" key={`ai-${key}`}>
            <AskNote request={() => ({ task: 'explain_log_line', note: screenLineNote(line, level) })} label={t('dashboards.ai.cells.explainLine')} testId="logs-drawer-ai" />
          </div>
        </div>
      )}
      {tab === 'fields' && (
        <>
          <ul data-testid="logs-drawer-fields">
            {fields.length === 0 && <li className="text-fg-neutral-muted">{t('dashboards.logView.noFields')}</li>}
            {fields.map((f) => <FieldRow key={`${f.source ?? ""}:${f.name}`} f={f} onPick={onPick} stats={lines && levels ? { lines, levels } : undefined} />)}
          </ul>
          {groups.map((g) => (
            <section key={g.name} className="mt-2" data-testid={`logs-drawer-${g.name}`}>
              <h5 className="font-semibold text-fg-neutral-muted">{t(`dashboards.logView.labelGroup.${g.name}`)}</h5>
              <ul>
                {g.rows.map((r) => (
                  <li key={r.name} className="flex flex-wrap items-start gap-1 border-t border-stroke-neutral-muted py-0.5 first:border-t-0">
                    <span className="w-28 shrink-0 truncate text-fg-neutral-muted" title={r.name}>{r.name}</span>
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{r.value}</span>
                    {!r.cut && <IconButton size="tiny" aria-label={t('dashboards.logView.copyValue', { name: r.name })} onClick={() => copy(r.value)} icon={<Copy aria-hidden className="h-3 w-3" />} />}
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {line.labelsCut && <p className="mt-1 text-fg-neutral-muted" data-testid="logs-drawer-labels-cut">{t('dashboards.logView.labelsCut')}</p>}
        </>
      )}
      {tab === 'json' && json && (
        <div>
          <pre className="whitespace-pre-wrap font-mono [overflow-wrap:anywhere]" data-testid="logs-drawer-json">{json}</pre>
          <LinkButton className="min-h-6" onClick={() => copy(json)}><Copy aria-hidden className="mr-1.5 inline h-3 w-3" />{t('dashboards.logView.copyJson')}</LinkButton>
        </div>
      )}
    </aside>
  )
}

function FieldRow({ f, onPick, stats }: { f: LineField; onPick?: (p: Pick) => void; stats?: { lines: LogSearchLine[]; levels: LineLevel[] } }) {
  const { t } = useTranslation()
  const [showStats, setShowStats] = useState(false)
  const counted = useMemo(() => (showStats && stats && f.field ? valueStats(stats.lines, stats.levels, f.field) : null), [showStats, stats, f.field])
  return (
    <li className="flex flex-wrap items-start gap-1 border-t border-stroke-neutral-muted py-0.5 first:border-t-0" data-testid="logs-drawer-field">
      <span className="w-28 shrink-0 truncate text-fg-neutral-muted" title={f.name}>{f.name}</span>
      {f.source && <Badge className="shrink-0 px-1 py-0 text-t1" data-testid="logs-field-source" data-source={f.source}>{t(`dashboards.logView.source.${f.source}`)}</Badge>}
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{f.value}</span>
      {f.field && onPick && (
        <>
          <IconButton size="tiny" aria-label={t('dashboards.logView.keepValue', { name: f.name })} data-testid="logs-field-keep" onClick={() => onPick({ field: f.field!, value: f.value, mode: 'include' })} icon={<Filter aria-hidden className="h-3 w-3" />} />
          <IconButton size="tiny" aria-label={t('dashboards.logView.dropField', { name: f.name })} data-testid="logs-field-drop" onClick={() => onPick({ field: f.field!, value: f.value, mode: 'exclude' })} icon={<FilterX aria-hidden className="h-3 w-3" />} />
        </>
      )}
      {stats && f.field && (
        <IconButton size="tiny" aria-label={t('dashboards.logView.fieldStats', { name: f.name })} pressed={showStats} data-testid="logs-field-stats" onClick={() => setShowStats((v) => !v)} icon={<BarChart3 aria-hidden className="h-3 w-3" />} />
      )}
      <IconButton size="tiny" aria-label={t('dashboards.logView.copyValue', { name: f.name })} data-testid="logs-field-copy" onClick={() => copy(f.value)} icon={<Copy aria-hidden className="h-3 w-3" />} />
      {counted && (
        <ul className="basis-full pl-28 text-fg-neutral" data-testid="logs-field-stats-list">
          {counted.values.map((v) => <li key={v.value} className="flex gap-2"><span className="w-10 shrink-0 text-right">{v.count}</span><span className="min-w-0 [overflow-wrap:anywhere]">{v.value}</span></li>)}
          <li className="text-fg-neutral-muted">{t('dashboards.logView.fieldStatsOf', { count: counted.of, total: stats?.lines.length ?? 0 })}{counted.more > 0 ? ` ${t('dashboards.logView.fieldStatsMore', { count: counted.more })}` : ''}</li>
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
  if (read.status === 'loading') return <p className="mt-1 text-fg-neutral-muted">{t('dashboards.logView.loading')}</p>
  if (read.status === 'failed') return <p className="mt-1 text-fg-neutral-muted" role="status" data-testid="logs-context-failed">{t('dashboards.logView.contextFailed')}</p>
  const { before, after, line: anchor, cut } = read.rows
  const row = (l: LogSearchLine, key: string, here = false) => (
    <li key={key}>
      <ListItem className="px-1 py-0.5 font-mono text-xs [overflow-wrap:anywhere]" selected={here} data-testid="logs-context-line" data-anchor={here}>
        <time dateTime={l.ts} className="mr-1 text-fg-neutral-muted">{formatTime(l.ts)}</time>{l.line}
      </ListItem>
    </li>
  )
  return (
    <ol className="mt-1 space-y-0.5" data-testid="logs-context">
      <Divider className="mb-1" />
      {before.map((l, i) => row(l, `b${i}`))}
      {row(anchor, 'a', true)}
      {after.map((l, i) => row(l, `n${i}`))}
      {cut && <li className="text-fg-neutral-muted">{t('dashboards.logView.contextCut')}</li>}
    </ol>
  )
}
