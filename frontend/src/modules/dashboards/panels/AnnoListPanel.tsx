import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/Badge'
import { ListItem } from '@/components/ui/ListItem'
import { ActionButton } from '@/components/ui/ActionButton'
import { formatAge } from '@/utils/time'
import { annoRows, noteRows, withNotes, type AnnoRow } from './annoList'
import { handAnnotationsApi, notesKey, notesRange } from '../handAnnotations'
import { annoWindow } from './annoWindow'
import { timelineUnread } from '../annotations'
import type { PanelProps } from './common'
import { readTimeline } from './consoleReads'
import { ANNO_LIST_EVERY_MS, annoCut, annoHours, annoListOptions, annoReadLimit, noteListOptions, type SelfShown } from './listKinds'
import { SelfNote } from './selfRead'
import { listEvery, readState, useTell } from './selfState'

// An annotations list panel: what happened in the panel's cluster, from the console's timeline (its events and, with
// showRollouts, the rollouts), newest first, at most `limit`. One read of the timeline route, as the signed-in person,
// for the last day or the dashboard's range (never past the server's 90 days); asked while the panel is near the screen
// and the tab shown, every ANNO_LIST_EVERY_MS, and panels with the same options share it.
export default function AnnoListPanel({ panel, cluster, fromMs, toMs, active = false, live, nowMs: resolvedNowMs, onSelf, onZoom, dashboardId }: PanelProps) {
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
  // the dashboard's own notes: the read the notes bar and the marks share in the dashboard's range, else the last day
  const noted = dashboardId ? noteListOptions(panel) : null
  const span = opts.onlyInTimeRange ? notesRange(fromMs, toMs) : undefined
  const notes = useQuery({
    // the last day keeps one key, its ends read when it is asked: a key moving each minute would empty the list and ask twice
    queryKey: span ? notesKey(dashboardId ?? '', span.from, span.to) : ['dashboards', 'notes', dashboardId ?? '', 'lastDay'],
    queryFn: ({ signal }) => {
      const at = Date.now()
      return handAnnotationsApi.list(dashboardId ?? '', span?.from ?? at - 24 * 3_600_000, span?.to ?? at + 60_000, signal)
    },
    enabled: active && !!noted,
    refetchInterval: listEvery(ANNO_LIST_EVERY_MS, live),
    retry: false,
    staleTime: ANNO_LIST_EVERY_MS / 2,
  })
  const events = read.data ? annoRows(read.data, opts, fromMs, toMs) : undefined
  const rows = events && noted ? withNotes(events, noteRows(notes.data?.annotations ?? [], opts, noted, fromMs, toMs, (author) => t('dashboards.notes.by', { author })), opts.limit) : events
  const show = { rollouts: !!opts.showRollouts && !opts.type, events: 'all' }
  const unread = timelineUnread(read.data, show)
  // a rollout list that failed whole is not a namespace left out: said in the timeline's words, without the server's text
  const whole = show.rollouts && !read.data?.summary?.not_read_in?.rollouts && !!read.data?.summary?.rollouts_error
  const parts = whole && read.data ? timelineUnread({ ...read.data, summary: { ...read.data.summary, rollouts_error: undefined } }, show) : unread
  const unreadText = [
    parts.length > 0 ? t('timeline.notReadIn', { parts: parts.join('; '), defaultValue: 'Some namespaces are not counted here: {{parts}}' }) : '',
    whole ? t('timeline.rolloutsError', 'The rollouts could not be read, so none are listed.') : '',
  ].filter(Boolean).join(' ')
  const state = readState({ active, loading: read.isLoading, error: read.error, items: rows?.length })
  const shown: SelfShown = unread.length > 0 && !read.error ? { ...state, not_read_in: unread } : state
  useTell(onSelf, shown)

  if (read.error) {
    const refused = shown.state === 'refused'
    return (
      <SelfNote tone={shown.state === 'limited' ? 'quiet' : 'failed'} text={refused ? t('dashboards.lists.refused', { reason: shown.reason }) : t('dashboards.lists.failed', { reason: shown.reason })} testId="annolist-error">
        {!refused && <ActionButton size="xsmall" onClick={() => void read.refetch()} data-testid="annolist-retry">{t('dashboards.issue.retry')}</ActionButton>}
      </SelfNote>
    )
  }
  if (!rows) return <p className="text-xs text-fg-neutral-muted" data-testid="panel-waiting">{active ? t('dashboards.panel.loading') : ''}</p>
  const cut = annoCut(opts, limit, rows.length, read.data?.summary)
  const notesState = noted ? { showTime: noted.showTime, unread: notes.isError, loading: notes.isLoading, more: !!notes.data?.more } : undefined
  // notes not read, or cut by the server, are said over an empty list too
  if (rows.length === 0 && !(notesState && (notesState.unread || notesState.loading || notesState.more))) {
    if (unreadText) return <SelfNote tone="quiet" text={unreadText} testId="annolist-unread" />
    if (cut) return <SelfNote tone="quiet" text={t('dashboards.lists.annotations.cut', cut)} testId="annolist-cut" />
    return <SelfNote tone="quiet" text={panel.fieldDefaults?.noValue || t('dashboards.lists.annotations.none')} testId="annolist-none" />
  }
  return <AnnoRows rows={rows} cut={cut} unread={unreadText} notes={notesState} {...(onZoom ? { onPick: (r: AnnoRow) => { const w = annoWindow(r.atMs, panel.options, resolvedNowMs ?? Date.now()); onZoom(w.fromMs, w.toMs) } } : {})} />
}

/** The rows of an annotations list: when, what (the word first, colour second) and about which object. With `onPick` a click (or Enter) on a row picks it: the dashboard moves to the span around its time. */
export function AnnoRows({ rows, cut, unread, notes, onPick }: { rows: AnnoRow[]; cut?: { shown: number; total: number }; unread?: string; notes?: { showTime: boolean; unread: boolean; loading?: boolean; more?: boolean }; onPick?: (row: AnnoRow) => void }) {
  const { t } = useTranslation()
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="annolist-panel">
    <ul className="min-h-0 flex-1 divide-y divide-stroke-neutral-muted overflow-auto text-xs">
      {rows.map((r) => {
        const cells = (
          <>
            <Badge tone={r.tone === 'warning' ? 'warning' : 'neutral'} className="justify-self-start">{r.kind === 'note' ? t('dashboards.lists.annotations.note') : r.kind === 'rollout' ? t('dashboards.lists.annotations.rollout') : r.tone === 'warning' ? t('dashboards.lists.annotations.warning') : t('dashboards.lists.annotations.normal')}</Badge>
            <span className="min-w-0 truncate text-fg-neutral" title={r.message}>{r.title}{(r.kind !== 'note' || r.about) && <span className="text-fg-neutral-muted"> · {r.about}</span>}</span>
            <span className="text-fg-neutral-muted">{r.kind === 'note' && notes && !notes.showTime ? '' : formatAge(r.atMs)}</span>
          </>
        )
        const row = 'min-h-8 px-2 py-1 text-xs'
        const grid = <span className="grid grid-cols-[5rem_minmax(0,1fr)_auto] items-center gap-2">{cells}</span>
        return (
          <li key={r.key} data-testid="annolist-row" data-kind={r.kind} data-tone={r.tone}>
            {r.panel
              // a note made for a panel goes to that panel
              ? <ListItem className={row} onPress={() => document.querySelector(`[data-panel="${CSS.escape(r.panel ?? '')}"]`)?.scrollIntoView({ block: 'nearest' })} data-testid="annolist-note-panel">{grid}</ListItem>
              : onPick
              ? <ListItem className={row} onPress={() => onPick(r)} data-testid="annolist-pick">{grid}</ListItem>
              : <ListItem className={row}>{grid}</ListItem>}
          </li>
        )
      })}
    </ul>
    <p className="shrink-0 pt-1 text-t1 text-fg-neutral-muted" data-testid="annolist-source">
      {notes ? t('dashboards.lists.annotations.sourceNotes') : t('dashboards.lists.annotations.source')}
      {notes?.unread && <span className="text-fg-warning" data-testid="annolist-notes-unread"> {t('dashboards.lists.annotations.notesUnread')}</span>}
      {notes?.loading && <span data-testid="annolist-notes-loading"> {t('dashboards.panel.loading')}</span>}
      {notes?.more && <span className="text-fg-warning" data-testid="annolist-notes-more"> {t('dashboards.lists.annotations.notesMore')}</span>}
      {cut && <span data-testid="annolist-cut"> {t('dashboards.lists.annotations.cut', cut)}</span>}
      {unread && <span className="text-fg-warning" data-testid="annolist-unread"> {unread}</span>}
    </p>
    </div>
  )
}
