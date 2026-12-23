import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { formatAge } from '@/utils/time'
import { annoRows, type AnnoRow } from './annoList'
import { annoWindow } from './annoWindow'
import type { PanelProps } from './common'
import { readTimeline } from './consoleReads'
import { ANNO_LIST_EVERY_MS, annoCut, annoHours, annoListOptions, annoReadLimit, type SelfShown } from './listKinds'
import { SelfNote } from './selfRead'
import { listEvery, readState, useTell } from './selfState'

// An annotations list panel: what happened in the panel's cluster, from the console's timeline (its events and, with
// showRollouts, the rollouts), newest first, at most `limit`. One read of the timeline route, as the signed-in person,
// for the last day or the dashboard's range (never past the server's 90 days); asked while the panel is near the screen
// and the tab shown, every ANNO_LIST_EVERY_MS, and panels with the same options share it.
export default function AnnoListPanel({ panel, cluster, fromMs, toMs, active = false, live, nowMs: resolvedNowMs, onSelf, onZoom }: PanelProps) {
  const { t } = useTranslation()
  const opts = annoListOptions(panel)
  // the route counts back from now, so a range in the past is read from its start up to now and cut to the range here
  const nowMs = Date.now()
  const hours = annoHours(opts, fromMs, nowMs)
  // a range that ends where the dashboard resolved now is never past: the limit does not flip between ticks
  const limit = annoReadLimit(opts, toMs, resolvedNowMs ?? nowMs)
  // events past the limit are still read: the timeline cuts the newest of the type asked, and rollouts are merged after
  const read = useQuery({
    queryKey: ['dashboards', 'annolist', cluster ?? '', hours, opts.type, limit],
    queryFn: ({ signal }) => readTimeline(cluster ?? '', hours, limit, opts.type, signal),
    enabled: active && !!cluster,
    refetchInterval: listEvery(ANNO_LIST_EVERY_MS, live),
    retry: false,
    staleTime: ANNO_LIST_EVERY_MS / 2,
  })
  const rows = read.data ? annoRows(read.data, opts, fromMs, toMs) : undefined
  const shown: SelfShown = readState({ active, loading: read.isLoading, error: read.error, items: rows?.length })
  useTell(onSelf, shown)

  if (read.error) {
    const refused = shown.state === 'refused'
    return (
      <SelfNote tone={shown.state === 'limited' ? 'quiet' : 'failed'} text={refused ? t('dashboards.lists.refused', { reason: shown.reason }) : t('dashboards.lists.failed', { reason: shown.reason })} testId="annolist-error">
        {!refused && <button type="button" className="btn-row" onClick={() => void read.refetch()} data-testid="annolist-retry">{t('dashboards.issue.retry')}</button>}
      </SelfNote>
    )
  }
  if (!rows) return <p className="text-xs text-slate-400" data-testid="panel-waiting">{active ? t('dashboards.panel.loading') : ''}</p>
  const cut = annoCut(opts, limit, rows.length, read.data?.summary)
  if (rows.length === 0) {
    if (cut) return <SelfNote tone="quiet" text={t('dashboards.lists.annotations.cut', cut)} testId="annolist-cut" />
    return <SelfNote tone="quiet" text={panel.fieldDefaults?.noValue || t('dashboards.lists.annotations.none')} testId="annolist-none" />
  }
  return <AnnoRows rows={rows} cut={cut} {...(onZoom ? { onPick: (r: AnnoRow) => { const w = annoWindow(r.atMs, panel.options, resolvedNowMs ?? Date.now()); onZoom(w.fromMs, w.toMs) } } : {})} />
}

/** The rows of an annotations list: when, what (the word first, colour second) and about which object. With `onPick` a click (or Enter) on a row picks it: the dashboard moves to the span around its time. */
export function AnnoRows({ rows, cut, onPick }: { rows: AnnoRow[]; cut?: { shown: number; total: number }; onPick?: (row: AnnoRow) => void }) {
  const { t } = useTranslation()
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="annolist-panel">
    <ul className="min-h-0 flex-1 divide-y divide-hairline overflow-auto text-xs">
      {rows.map((r) => {
        const cells = (
          <>
            <span className={`font-medium ${r.tone === 'warning' ? 'text-notice-text-warning' : 'text-slate-400'}`}>{r.kind === 'rollout' ? t('dashboards.lists.annotations.rollout') : r.tone === 'warning' ? t('dashboards.lists.annotations.warning') : t('dashboards.lists.annotations.normal')}</span>
            <span className="min-w-0 truncate text-ink" title={r.message}>{r.title}<span className="text-slate-400"> · {r.about}</span></span>
            <span className="text-slate-400">{formatAge(r.atMs)}</span>
          </>
        )
        const grid = 'grid min-h-8 w-full grid-cols-[5rem_minmax(0,1fr)_auto] items-center gap-2 px-1 py-1 text-left'
        return (
          <li key={r.key} data-testid="annolist-row" data-kind={r.kind} data-tone={r.tone}>
            {onPick
              ? <button type="button" className={`${grid} hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-primary-400`} onClick={() => onPick(r)} data-testid="annolist-pick">{cells}</button>
              : <div className={grid}>{cells}</div>}
          </li>
        )
      })}
    </ul>
    <p className="shrink-0 pt-1 text-[11px] text-slate-400" data-testid="annolist-source">
      {t('dashboards.lists.annotations.source')}
      {cut && <span data-testid="annolist-cut"> {t('dashboards.lists.annotations.cut', cut)}</span>}
    </p>
    </div>
  )
}
