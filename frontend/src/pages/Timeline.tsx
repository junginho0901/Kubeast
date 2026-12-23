import { useState, useMemo, useCallback, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import {
  Clock,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  ArrowUpCircle,
} from 'lucide-react'
import { api, isForbiddenError, TimelineEvent, RolloutRevision } from '@/services/api'
import { forbiddenResourceFromUrl } from '@/utils/forbiddenResource'
import CustomDropdown from '@/components/CustomDropdown'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { detailTarget } from '@/components/resource-detail/crDetail'
import { useAIContext } from '@/hooks/useAIContext'
import { useAdaptiveRowsPerPage } from '@/hooks/useAdaptiveRowsPerPage'
import { usePagedItems } from '@/hooks/usePagedItems'
import { ListPager } from '@/components/ListPager'
import { usePageSize } from '@/utils/pageSize'
import { absoluteTitle, formatAge, formatDate } from '@/utils/time'
import { rolloutsCount } from './timelineCards'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import RevisionDiffPanel from '@/components/resource-detail/workload-info/RevisionDiffPanel'
import { RefreshFailure } from '@/components/RefreshFailure'
import { failureOf } from '@/hooks/useRefresh'
import { failureText } from '@/utils/failureText'
import { failureFields } from '@/utils/aiContext/readFailure'
import { timelineRowKey } from './timelineRowKey'

const TIME_RANGES = [
  { value: 1, label: '1h' },
  { value: 6, label: '6h' },
  { value: 24, label: '24h' },
  { value: 168, label: '7d' },
] as const

type EventFilter = 'all' | 'Normal' | 'Warning'

const fmtRelative = formatAge
// the local time with the UTC value after it (the tooltip of each row)
const fmtAbsolute = absoluteTitle
const getDateKey = formatDate

type TimelineItem =
  | { type: 'event'; data: TimelineEvent; timestamp: string }
  | { type: 'rollout'; data: RolloutRevision; timestamp: string }

export default function Timeline() {
  const { t } = useTranslation()
  const { open: openDetail } = useResourceDetail()

  const [selectedNamespace, setSelectedNamespace] = useState<string>('')
  const [hours, setHours] = useState(24)
  const [eventFilter, setEventFilter] = useState<EventFilter>('all')

  const { data: namespaces } = useQuery({
    queryKey: ['namespaces'],
    queryFn: () => api.getNamespaces(),
    staleTime: 30000,
  })

  // '' = every namespace (the default); a name narrows to that namespace.
  const namespace = selectedNamespace
  const allNamespaces = namespace === ''

  // the server lists the newest events of the type chosen, so a Warning list is the newest warnings, not the
  // warnings among the newest events
  const eventType = eventFilter === 'all' ? undefined : eventFilter
  const { data: timeline, isLoading, isFetching, error, errorUpdatedAt, refetch } = useQuery({
    queryKey: ['timeline', allNamespaces ? '*' : namespace, hours, eventFilter],
    queryFn: () => (allNamespaces ? api.getClusterTimeline(hours, 500, eventType) : api.getNamespaceTimeline(namespace, hours, 500, eventType)),
    staleTime: 15000,
  })

  // a refused read leaves the screen only its refusal: none of the numbers held from before
  const held = isForbiddenError(error) ? undefined : timeline

  // Merge events + rollouts into a single sorted timeline
  const mergedItems = useMemo<TimelineItem[]>(() => {
    if (!timeline) return []
    const items: TimelineItem[] = []

    for (const e of timeline.events) {
      if (eventFilter !== 'all' && e.type !== eventFilter) continue
      items.push({ type: 'event', data: e, timestamp: e.timestamp })
    }

    if (eventFilter === 'all') {
      for (const r of timeline.rollout_history) {
        items.push({ type: 'rollout', data: r, timestamp: r.created_at })
      }
    }

    items.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    return items
  }, [timeline, eventFilter])

  // A page of the window at a time in a box sized to the screen: Fit counts the rows the box holds (rows that wrap or
  // a date line take more, and the box scrolls inside), 25/50/100 draw that many.
  const listRef = useRef<HTMLDivElement>(null)
  const listBodyRef = useRef<HTMLDivElement>(null)
  const firstRowRef = useRef<HTMLDivElement>(null)
  const fitRows = useAdaptiveRowsPerPage(listRef, { bodyRef: listBodyRef, rowRef: firstRowRef, headerHeight: 0, recalculationKey: mergedItems.length })
  const pageSize = usePageSize()
  const rowsPerPage = pageSize === 'fit' ? fitRows : pageSize
  const { items: visibleItems, page, totalPages, total, setPage } = usePagedItems(mergedItems, rowsPerPage, `${namespace}|${hours}|${eventFilter}`)

  // 플로팅 AI 위젯용 스냅샷
  const forbiddenText = isForbiddenError(error)
    ? t('common.forbiddenEmpty', { resource: forbiddenResourceFromUrl('/cluster/timeline'), defaultValue: 'You do not have permission to view {{resource}} in this cluster.' })
    : null
  const readFailedText = error && !timeline && !forbiddenText
    ? t('common.readFailed', { defaultValue: 'Could not read the list: {{reason}}', reason: failureText(error) })
    : null
  const aiSnapshot = useMemo(() => {
    // what the screen says in place of the list (a refusal, none of what was held, or a read that failed with nothing held),
    // told as it says it; a list held from an earlier read stays on screen beside its refresh failure
    const unread = forbiddenText ?? readFailedText
    if (unread) return { source: 'base' as const, summary: `timeline · ${unread}`, data: { filters: { namespace: allNamespaces ? '*' : namespace, hours, event_filter: eventFilter }, ...failureFields('', error) } }
    if (!timeline) return null
    // the cards' numbers: every event of the window, not the ones listed
    const totalEvents = timeline.summary.total_events
    const totalRollouts = rolloutsCount(timeline)
    const warnings = timeline.summary.warning_count
    const prefix = warnings > 0 ? '⚠️ ' : ''
    return {
      source: 'base' as const,
      summary: `${prefix}timeline · ${allNamespaces ? 'all namespaces' : namespace} · last ${hours}h · events ${totalEvents}, rollouts ${totalRollouts ?? 'not read'}${warnings ? `, Warning ${warnings}` : ''}`,
      data: {
        filters: { namespace: allNamespaces ? '*' : namespace, hours, event_filter: eventFilter },
        stats: {
          total_events: totalEvents, total_rollouts: totalRollouts, warnings,
          listed_events: timeline.events?.length ?? 0, events_matching: timeline.summary.events_matching,
          rollouts_error: timeline.summary.rollouts_error,
        },
        // the page of the list on screen; recent_items stays the newest of the whole window, whichever page is open
        shown: { page, total_pages: totalPages, from: total === 0 ? 0 : (page - 1) * rowsPerPage + 1, to: Math.min(page * rowsPerPage, total), of: total },
        recent_items: mergedItems.slice(0, 15).map((it) =>
          it.type === 'event'
            ? {
                kind: 'event',
                event_type: (it.data as TimelineEvent).type,
                reason: (it.data as TimelineEvent).reason,
                message: (it.data as TimelineEvent).message,
                involved_object: (it.data as TimelineEvent).involved_object,
                timestamp: it.timestamp,
              }
            : {
                kind: 'rollout',
                resource_kind: (it.data as RolloutRevision).kind,
                resource_name: (it.data as RolloutRevision).name,
                revision: (it.data as RolloutRevision).revision,
                cause: (it.data as RolloutRevision).change_cause,
                timestamp: it.timestamp,
              },
        ),
      },
    }
  }, [timeline, error, forbiddenText, readFailedText, namespace, allNamespaces, hours, eventFilter, mergedItems, page, totalPages, total, rowsPerPage])

  useAIContext(aiSnapshot, [aiSnapshot])

  // an event's object goes with its apiVersion, so a Kind two groups serve opens the right group's object
  const handleResourceClick = useCallback((kind: string, name: string, ns: string, apiVersion?: string) => {
    openDetail(detailTarget(kind, name, ns, apiVersion))
  }, [openDetail])

  // Collect unique namespaces from the list
  const namespaceOptions = useMemo(() => {
    if (!namespaces) return []
    return (namespaces as any[]).map((n: any) => n.name).sort()
  }, [namespaces])

  return (
    <div className="flex flex-col h-[calc(100vh-4rem-var(--app-bar-h,0px))] gap-4">
      {/* Header */}
      <div className="shrink-0">
        <h1 className="text-xl font-medium text-ink">
          {t('timeline.title', 'Change History Timeline')}
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          {t('timeline.subtitle', 'View K8s events and resource changes in chronological order.')}
        </p>
      </div>

      {/* Filter Bar */}
      <div className="shrink-0 flex flex-wrap items-center gap-3 bg-slate-800 border border-slate-700 rounded-lg p-3">
        {/* Namespace */}
        <CustomDropdown
          testId="timeline-namespace"
          className="min-w-44 max-w-xs"
          options={[
            { value: '', label: t('timeline.allNamespaces', 'All namespaces') },
            ...namespaceOptions.map((ns: string) => ({ value: ns, label: ns })),
          ]}
          value={namespace}
          onChange={(v) => setSelectedNamespace(v)}
          placeholder={t('timeline.namespace', 'Namespace')}
        />

        {/* Time Range */}
        <div className="flex items-center gap-1 bg-slate-700/50 rounded-md p-0.5">
          {TIME_RANGES.map((tr) => (
            <button
              key={tr.value}
              onClick={() => setHours(tr.value)}
              className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors ${
                hours === tr.value
                  ? 'bg-primary-600 text-white'
                  : 'text-slate-300 hover:text-ink'
              }`}
            >
              {t(`timeline.${tr.label}`, tr.label)}
            </button>
          ))}
        </div>

        {/* Event Type Filter */}
        <div className="flex items-center gap-1 bg-slate-700/50 rounded-md p-0.5">
          {(['all', 'Normal', 'Warning'] as EventFilter[]).map((f) => (
            <button
              key={f}
              onClick={() => setEventFilter(f)}
              className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors ${
                eventFilter === f
                  ? 'bg-primary-600 text-white'
                  : 'text-slate-300 hover:text-ink'
              }`}
            >
              {t(`timeline.${f.toLowerCase()}`, f)}
            </button>
          ))}
        </div>

        <div className="flex-1" />

        {/* Refresh */}
        <button
          onClick={() => refetch()}
          className="btn btn-primary flex items-center gap-2"
          title={t('timeline.refresh', 'Refresh')}
        >
          <RefreshCw className={`w-4 h-4 ${isFetching ? 'animate-spin' : ''}`} />
          {t('timeline.refresh', 'Refresh')}
        </button>
      </div>

      {/* Summary Cards: a refused read draws none, whatever was held */}
      {held && (
        <div className="shrink-0 grid grid-cols-2 sm:grid-cols-4 gap-3">
          <SummaryCard
            label={t('timeline.totalEvents', 'Total Events')}
            value={held.summary.total_events}
            color="blue"
          />
          <SummaryCard
            label={t('timeline.normalEvents', 'Normal Events')}
            value={held.summary.normal_count}
            color="green"
          />
          <SummaryCard
            label={t('timeline.warningEvents', 'Warning Events')}
            value={held.summary.warning_count}
            color="yellow"
          />
          <SummaryCard
            label={t('timeline.rollouts', 'Rollouts')}
            value={rolloutsCount(held) ?? '-'}
            color="blue"
          />
        </div>
      )}

      {/* Timeline — the list holds events and rollouts, so its count says both */}
      {held && mergedItems.length > 0 && (
        <p className="shrink-0 text-xs text-slate-400" data-testid="timeline-count">
          {t('timeline.listCount', {
            rows: mergedItems.length,
            events: mergedItems.filter((it) => it.type === 'event').length,
            rollouts: mergedItems.filter((it) => it.type === 'rollout').length,
            defaultValue: '{{rows}} items ({{events}} events · {{rollouts}} rollouts)',
          })}
        </p>
      )}
      {held && (held.summary.events_shown ?? 0) < (held.summary.events_matching ?? held.summary.total_events) && (
        <p className="shrink-0 text-xs text-slate-400" data-testid="timeline-events-capped">
          {eventFilter === 'all'
            ? t('timeline.eventsCapped', {
                shown: held.summary.events_shown,
                total: held.summary.events_matching ?? held.summary.total_events,
                defaultValue: 'The newest {{shown}} of the {{total}} events in this range are listed.',
              })
            : t('timeline.eventsCappedType', {
                shown: held.summary.events_shown,
                total: held.summary.events_matching,
                type: eventFilter,
                defaultValue: 'The newest {{shown}} of the {{total}} {{type}} events in this range are listed.',
              })}
        </p>
      )}
      {held?.summary.rollouts_error && (
        <p className="shrink-0 text-xs text-amber-400" data-testid="timeline-rollouts-error" title={held.summary.rollouts_error}>
          {t('timeline.rolloutsError', 'The rollouts could not be read, so none are listed.')}
        </p>
      )}
      <RefreshFailure failure={timeline && !isForbiddenError(error) ? failureOf(error, errorUpdatedAt) : null} />
      <div ref={listRef} data-list-card="" className="flex-1 min-h-0 flex flex-col bg-slate-800 border border-slate-700 rounded-xl">
        <div ref={listBodyRef} className="flex-1 min-h-0 overflow-y-auto">
        {isLoading ? (
          <div className="flex items-center justify-center py-20">
            <RefreshCw className="w-5 h-5 animate-spin text-slate-400" />
          </div>
        ) : isForbiddenError(error) ? (
          <div className="text-center py-16">
            <p className="text-sm text-slate-400" data-testid="timeline-forbidden">
              {t('common.forbiddenEmpty', { resource: forbiddenResourceFromUrl('/cluster/timeline'), defaultValue: 'You do not have permission to view {{resource}} in this cluster.' })}
            </p>
          </div>
        ) : error && !timeline ? (
          <div className="text-center py-16">
            <p className="text-sm text-red-400 break-words" role="alert" data-testid="timeline-read-error">
              {t('common.readFailed', { defaultValue: 'Could not read the list: {{reason}}', reason: failureText(error) })}
              <button type="button" onClick={() => void refetch()} className="ml-3 rounded-sm border border-slate-600 px-2 py-0.5 text-xs text-slate-200 hover:border-slate-400">
                {t('common.retry', { defaultValue: 'Retry' })}
              </button>
            </p>
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="text-center py-16">
            <Clock className="w-10 h-10 text-slate-500 mx-auto mb-3" />
            <p className="text-sm text-slate-400">
              {t('timeline.noEvents', 'No events in this period')}
            </p>
            <p className="text-xs text-slate-400 mt-1">
              {t('timeline.noEventsHint', 'K8s events typically have a ~1 hour TTL.')}
            </p>
          </div>
        ) : (
          <div className="relative">
            {/* Vertical line */}
            <div className="absolute left-[140px] top-0 bottom-0 w-px bg-slate-700 hidden md:block" />

            <div className="divide-y divide-slate-700/50">
              {visibleItems.map((item, idx) => {
                const prevItem = idx > 0 ? visibleItems[idx - 1] : null
                const showDateSep = !prevItem || getDateKey(item.timestamp) !== getDateKey(prevItem.timestamp)

                return (
                  <div key={timelineRowKey(item, idx)}>
                    {showDateSep && (
                      <div className="px-4 py-2 bg-slate-900/40">
                        <span className="text-xs font-medium text-slate-400">
                          {getDateKey(item.timestamp)}
                        </span>
                      </div>
                    )}
                    <div ref={idx === 0 ? firstRowRef : undefined} data-testid="timeline-row">
                      {item.type === 'event' ? (
                        <EventRow
                          event={item.data}
                          onResourceClick={handleResourceClick}
                          showNamespace={allNamespaces}
                          t={t}
                        />
                      ) : (
                        <RolloutRow
                          rollout={item.data}
                          onResourceClick={handleResourceClick}
                          showNamespace={allNamespaces}
                          t={t}
                        />
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}
        </div>
        {!isLoading && !isForbiddenError(error) && (
          <ListPager columnsId="timeline" currentPage={page} totalPages={totalPages} total={total} rowsPerPage={rowsPerPage} onPageChange={setPage} testId="timeline-pager" />
        )}
      </div>
    </div>
  )
}

function SummaryCard({ label, value, color }: { label: string; value: number | string; color: 'blue' | 'green' | 'yellow' }) {
  const colors = {
    blue: 'text-ink',
    green: 'text-green-400',
    yellow: 'text-yellow-400',
  }
  return (
    <div className={`border border-slate-700 bg-slate-800 rounded-xl p-3 ${colors[color]}`}>
      <p className="text-xs text-slate-400">{label}</p>
      <p className="text-2xl font-medium mt-0.5 tabular-nums">{value}</p>
    </div>
  )
}

function EventRow({
  event,
  onResourceClick,
  showNamespace = false,
  t,
}: {
  event: TimelineEvent
  onResourceClick: (kind: string, name: string, ns: string, apiVersion?: string) => void
  showNamespace?: boolean
  t: any
}) {
  const isWarning = event.type === 'Warning'
  return (
    <div className="flex items-start gap-3 px-4 py-2.5 hover:bg-slate-700/30 transition-colors group">
      {/* Time */}
      <div className="w-[120px] shrink-0 text-right hidden md:block">
        <span
          className="text-xs text-slate-400 cursor-default"
          title={fmtAbsolute(event.timestamp)}
        >
          {fmtRelative(event.timestamp)}
        </span>
      </div>

      {/* Icon */}
      <div className="shrink-0 mt-0.5">
        {isWarning ? (
          <AlertTriangle className="w-4 h-4 text-yellow-500" />
        ) : (
          <CheckCircle2 className="w-4 h-4 text-green-500" />
        )}
      </div>

      {/* Content */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm font-medium text-ink">
            {event.reason}
          </span>
          {event.count > 1 && (
            <span className="inline-flex items-center px-1.5 py-0.5 text-[10px] font-medium bg-slate-700 text-slate-300 rounded-sm">
              {t('timeline.repeated', '{{count}} times').replace('{{count}}', String(event.count))}
            </span>
          )}
          <span className="text-xs text-slate-400 md:hidden">
            {fmtRelative(event.timestamp)}
          </span>
        </div>
        <p className="text-xs text-slate-400 mt-0.5 wrap-break-word">
          {event.message}
        </p>
        <div className="flex flex-wrap items-center gap-2 mt-1">
          <button
            onClick={() => onResourceClick(event.resource.kind, event.resource.name, event.resource.namespace, event.resource.api_version)}
            className="max-w-full break-all text-left text-xs text-primary-400 hover:underline"
          >
            {showNamespace && event.resource.namespace ? `${event.resource.namespace} · ` : ''}{event.resource.kind}/{event.resource.name}
          </button>
          {event.source && (
            <span className="text-[11px] text-slate-400">
              {t('timeline.via', { defaultValue: 'via {{source}}', source: event.source })}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

function RolloutRow({
  rollout,
  onResourceClick,
  showNamespace = false,
  t,
}: {
  rollout: RolloutRevision
  onResourceClick: (kind: string, name: string, ns: string) => void
  showNamespace?: boolean
  t: any
}) {
  const diffOn = useClusterFeatures().data?.timelineDiff?.enabled === true
  const [showDiff, setShowDiff] = useState(false)
  return (
    <div className="flex items-start gap-3 px-4 py-2.5 bg-slate-900/20 hover:bg-slate-700/30 transition-colors">
      {/* Time */}
      <div className="w-[120px] shrink-0 text-right hidden md:block">
        <span
          className="text-xs text-slate-400 cursor-default"
          title={fmtAbsolute(rollout.created_at)}
        >
          {fmtRelative(rollout.created_at)}
        </span>
      </div>

      {/* Icon */}
      <div className="shrink-0 mt-0.5">
        <ArrowUpCircle className="w-4 h-4 text-primary-500" />
      </div>

      {/* Content */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm font-medium text-ink">
            {t('timeline.revision', 'Revision')} #{rollout.revision}
          </span>
          <span className="text-xs text-slate-400 md:hidden">
            {fmtRelative(rollout.created_at)}
          </span>
        </div>
        <div className="flex items-center gap-2 mt-0.5 flex-wrap">
          <button
            onClick={() => onResourceClick(rollout.kind, rollout.name, rollout.namespace)}
            className="max-w-full break-all text-left text-xs text-primary-400 hover:underline"
          >
            {showNamespace && rollout.namespace ? `${rollout.namespace} · ` : ''}{rollout.kind}/{rollout.name}
          </button>
          <span className="max-w-full break-all text-xs text-slate-400">
            {rollout.images.join(', ')}
          </span>
        </div>
        {rollout.change_cause && (
          <p className="break-words text-xs text-slate-400 mt-0.5">
            {t('timeline.changeCause', 'Change cause')}: {rollout.change_cause}
          </p>
        )}
        {diffOn && rollout.revision > 1 && (
          <>
            <button
              type="button"
              data-testid="rollout-diff-toggle"
              aria-expanded={showDiff}
              onClick={() => setShowDiff((v) => !v)}
              className="mt-1 text-xs text-primary-400 hover:underline"
            >
              {showDiff ? t('timeline.hideChanges', 'Hide changes') : t('timeline.showChanges', 'Show changes from the revision before')}
            </button>
            {showDiff && <RevisionDiffPanel namespace={rollout.namespace} name={rollout.name} kind={rollout.kind} to={rollout.revision} />}
          </>
        )}
      </div>
    </div>
  )
}
