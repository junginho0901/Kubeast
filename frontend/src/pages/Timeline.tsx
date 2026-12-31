import { useState, useMemo, useCallback, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import {
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  ArrowUpCircle,
} from '@/components/ui/icons'
import { api, isForbiddenError, TimelineEvent, RolloutRevision, TimelineStillReading } from '@/services/api'
import { forbiddenResourceFromUrl } from '@/utils/forbiddenResource'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'
import { LinkButton } from '@/components/ui/LinkButton'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { ResultSection } from '@/components/ui/ResultSection'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import Select from '@/components/ui/Select'
import { Stat } from '@/components/ui/Stat'
import { ListPager } from '@/components/ui/TablePagination'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { detailTarget } from '@/components/resource-detail/crDetail'
import { useAIContext } from '@/hooks/useAIContext'
import { useAdaptiveRowsPerPage } from '@/hooks/useAdaptiveRowsPerPage'
import { usePagedItems } from '@/hooks/usePagedItems'
import { usePageSize } from '@/utils/pageSize'
import { absoluteTitle, formatAge, formatDate, formatTime } from '@/utils/time'
import { rolloutsCount } from './timelineCards'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import RevisionDiffPanel from '@/components/resource-detail/workload-info/RevisionDiffPanel'
import { retryUnlessTimedOut } from '@/services/queryDefaults'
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
  // the server's last answer while it is still reading the list; only the loading words use it
  const [stillReading, setStillReading] = useState<TimelineStillReading | null>(null)
  const { data: timeline, isLoading, isFetching, error, errorUpdatedAt, refetch } = useQuery({
    queryKey: ['timeline', allNamespaces ? '*' : namespace, hours, eventFilter],
    queryFn: ({ signal }) => {
      setStillReading(null)
      // each k8s-service pod reads for itself, so the next answer may have read less: never show fewer in one read
      let most = 0
      const onReading = (r: TimelineStillReading) => {
        const read = r.reading.events_read
        if (read === undefined) return setStillReading(r)
        most = Math.max(most, read)
        setStillReading({ reading: { ...r.reading, events_read: most } })
      }
      const watch = { signal, onReading }
      return allNamespaces ? api.getClusterTimeline(hours, 500, eventType, undefined, true, watch) : api.getNamespaceTimeline(namespace, hours, 500, eventType, undefined, true, watch)
    },
    staleTime: 15000,
    // past the limit the Refresh button asks again
    retry: retryUnlessTimedOut(1),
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
      summary: `${prefix}timeline · ${allNamespaces ? (timeline.summary.not_read_in ? 'namespaces (some not read, see not_read_in)' : 'all namespaces') : namespace} · last ${hours}h · events ${totalEvents}, rollouts ${totalRollouts ?? 'not read'}${warnings ? `, Warning ${warnings}` : ''}`,
      data: {
        filters: { namespace: allNamespaces ? '*' : namespace, hours, event_filter: eventFilter },
        stats: {
          total_events: totalEvents, total_rollouts: totalRollouts, warnings,
          listed_events: timeline.events?.length ?? 0, events_matching: timeline.summary.events_matching,
          rollouts_error: timeline.summary.rollouts_error,
          read_at: timeline.summary.read_at,
          newer_not_ready: timeline.summary.newer_not_ready,
          cluster_unreachable: timeline.summary.cluster_unreachable,
          not_read_in: timeline.summary.not_read_in,
        },
        // the line about old events, where the screen draws it
        ...(hours > 1 || mergedItems.length === 0 ? { older_events: t('timeline.noEventsHint', 'K8s events typically have a ~1 hour TTL. Older events may not be available.') } : {}),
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
  }, [timeline, error, forbiddenText, readFailedText, namespace, allNamespaces, hours, eventFilter, mergedItems, page, totalPages, total, rowsPerPage, t])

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
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      {/* Header */}
      <PageHead
        className="shrink-0"
        title={t('timeline.title', 'Change History')}
        description={t('timeline.subtitle', 'View K8s events and resource changes in chronological order.')}
        actions={
          <ActionButton
            variant="brandSolid"
            hcPrimary
            loading={isFetching}
            onClick={() => refetch()}
            title={t('timeline.refresh', 'Refresh')}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {t('timeline.refresh', 'Refresh')}
          </ActionButton>
        }
      />

      {/* Filter Bar */}
      <Card padding="sm" className="shrink-0 flex flex-wrap items-center gap-3">
        {/* Namespace */}
        <Select
          size="small"
          testId="timeline-namespace"
          className="min-w-[11rem] max-w-xs"
          options={[
            { value: '', label: t('timeline.allNamespaces', 'All namespaces') },
            ...namespaceOptions.map((ns: string) => ({ value: ns, label: ns })),
          ]}
          value={namespace}
          onChange={(v) => setSelectedNamespace(v)}
          placeholder={t('timeline.namespace', 'Namespace')}
        />

        {/* Time Range */}
        <SegmentedControl
          activation="manual"
          aria-label={t('timeline.timeRange', 'Time range')}
          value={String(hours)}
          onValueChange={(v) => setHours(Number(v))}
          options={TIME_RANGES.map((range) => ({ value: String(range.value), label: t(`timeline.${range.label}`, range.label) }))}
        />

        {/* Event Type Filter */}
        <SegmentedControl
          activation="manual"
          aria-label={t('timeline.eventType', 'Event type')}
          value={eventFilter}
          onValueChange={setEventFilter}
          options={(['all', 'Normal', 'Warning'] as EventFilter[]).map((f) => ({ value: f, label: t(`timeline.${f.toLowerCase()}`, f) }))}
        />
      </Card>

      {/* Summary Cards: a refused read draws none, whatever was held */}
      {held && (
        <div className="shrink-0 grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Stat label={t('timeline.totalEvents', 'Events')} value={held.summary.total_events} />
          <Stat label={t('timeline.normalEvents', 'Normal Events')} value={held.summary.normal_count} tone="positive" />
          <Stat label={t('timeline.warningEvents', 'Warning Events')} value={held.summary.warning_count} tone="warning" />
          <Stat label={t('timeline.rollouts', 'Rollouts')} value={rolloutsCount(held) ?? '-'} />
        </div>
      )}

      {/* Timeline — the list holds events and rollouts, so its count says both */}
      {held && mergedItems.length > 0 && (
        <p className="shrink-0 text-xs text-fg-neutral-muted" data-testid="timeline-count">
          {t('timeline.listCount', {
            rows: mergedItems.length,
            events: mergedItems.filter((it) => it.type === 'event').length,
            rollouts: mergedItems.filter((it) => it.type === 'rollout').length,
            defaultValue: '{{rows}} items ({{events}} events · {{rollouts}} rollouts)',
          })}
        </p>
      )}
      {held && (held.summary.events_shown ?? 0) < (held.summary.events_matching ?? held.summary.total_events) && (
        <p className="shrink-0 text-xs text-fg-neutral-muted" data-testid="timeline-events-capped">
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
      {/* a range longer than events are usually kept lists only what is left of them */}
      {held && hours > 1 && mergedItems.length > 0 && (
        <p className="shrink-0 text-xs text-fg-neutral-muted" data-testid="timeline-events-ttl">
          {t('timeline.noEventsHint', 'K8s events typically have a ~1 hour TTL. Older events may not be available.')}
        </p>
      )}
      {held?.summary.read_at && (
        <p className={`shrink-0 text-xs ${held.summary.cluster_unreachable ? 'text-fg-warning' : 'text-fg-neutral-muted'}`} data-testid="timeline-read-at" title={absoluteTitle(held.summary.read_at)}>
          {held.summary.cluster_unreachable
            ? t('timeline.readAtUnreached', { time: formatTime(held.summary.read_at), defaultValue: 'Read at {{time}}. The cluster cannot be reached now, so what happened after that is not here.' })
            : held.summary.newer_not_ready
            ? t('timeline.readAtLate', { time: formatTime(held.summary.read_at), defaultValue: 'Read at {{time}}. A newer list is not ready yet. Press Refresh in a moment.' })
            : t('timeline.readAt', { time: formatTime(held.summary.read_at), defaultValue: 'Read at {{time}}. A list this large is read once in 30 seconds.' })}
        </p>
      )}
      {held?.summary.not_read_in && (
        <p className="shrink-0 text-xs text-fg-warning" data-testid="timeline-not-read-in">
          {t('timeline.notReadIn', {
            parts: Object.entries(held.summary.not_read_in).map(([part, why]) => `${part} ${why}`).join('; '),
            defaultValue: 'Some namespaces are not counted here: {{parts}}',
          })}
        </p>
      )}
      {held?.summary.rollouts_error && (
        <p className="shrink-0 text-xs text-fg-warning" data-testid="timeline-rollouts-error" title={held.summary.rollouts_error}>
          {t('timeline.rolloutsError', 'The rollouts could not be read, so none are listed.')}
        </p>
      )}
      <RefreshFailure failure={timeline && !isForbiddenError(error) ? failureOf(error, errorUpdatedAt) : null} />
      <Card ref={listRef} data-list-card="" data-list-long-rows="" fill>
        <div ref={listBodyRef} className="flex-1 min-h-0 overflow-y-auto">
        {isLoading ? (
          <LoadingSection
            size={24}
            label={stillReading?.reading.events_read !== undefined && stillReading.reading.events_of !== undefined
              ? t('timeline.reading', { read: stillReading.reading.events_read, of: stillReading.reading.events_of, defaultValue: 'Reading the events: {{read}} of {{of}}.' })
              : undefined}
          />
        ) : isForbiddenError(error) ? (
          <ResultSection size="small"
            title={<span data-testid="timeline-forbidden">{t('common.forbiddenEmpty', { resource: forbiddenResourceFromUrl('/cluster/timeline'), defaultValue: 'You do not have permission to view {{resource}} in this cluster.' })}</span>}
          />
        ) : error && !timeline ? (
          <ResultSection
            tone="critical"
            title={<span className="break-words" data-testid="timeline-read-error">{t('common.readFailed', { defaultValue: 'Could not read the list: {{reason}}', reason: failureText(error) })}</span>}
            action={<ActionButton size="xsmall" onClick={() => void refetch()}>{t('common.retry', { defaultValue: 'Retry' })}</ActionButton>}
          />
        ) : visibleItems.length === 0 ? (
          <ResultSection size="small"
            title={t('timeline.noEvents', 'No events in this period.')}
            description={t('timeline.noEventsHint', 'K8s events typically have a ~1 hour TTL. Older events may not be available.')}
          />
        ) : (
          <div className="relative">
            {/* Vertical line */}
            <div data-timeline-line="" className="absolute left-[140px] top-0 bottom-0 w-px bg-bg-neutral-weak hidden md:block" />

            <div className="divide-y divide-stroke-neutral-subtle/50">
              {visibleItems.map((item, idx) => {
                const prevItem = idx > 0 ? visibleItems[idx - 1] : null
                const showDateSep = !prevItem || getDateKey(item.timestamp) !== getDateKey(prevItem.timestamp)

                return (
                  <div key={timelineRowKey(item, idx)}>
                    {showDateSep && (
                      <div className="px-4 py-2 bg-bg-layer-basement/40">
                        <span className="text-xs font-medium text-fg-neutral-muted">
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
      </Card>
    </PageShell>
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
    <div className="flex items-start gap-3 px-4 py-2.5 hover:bg-bg-neutral-weak/30 transition-colors group">
      {/* Time */}
      <div className="w-[120px] shrink-0 text-right hidden md:block">
        <span
          className="text-xs text-fg-neutral-muted cursor-default"
          title={fmtAbsolute(event.timestamp)}
        >
          {fmtRelative(event.timestamp)}
        </span>
      </div>

      {/* Icon */}
      <div className="shrink-0 mt-0.5">
        {isWarning ? (
          <AlertTriangle className="w-4 h-4 text-fg-warning" />
        ) : (
          <CheckCircle2 className="w-4 h-4 text-fg-positive" />
        )}
      </div>

      {/* Content */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm font-medium text-fg-neutral">
            {event.reason}
          </span>
          {event.count > 1 && (
            <Badge>
              {t('timeline.repeated', 'seen {{count}}×').replace('{{count}}', String(event.count))}
            </Badge>
          )}
          <span className="text-xs text-fg-neutral-muted md:hidden">
            {fmtRelative(event.timestamp)}
          </span>
        </div>
        <p className="text-xs text-fg-neutral-muted mt-0.5 wrap-break-word">
          {event.message}
        </p>
        <div className="flex flex-wrap items-center gap-2 mt-1">
          <LinkButton
            size="xs"
            onClick={() => onResourceClick(event.resource.kind, event.resource.name, event.resource.namespace, event.resource.api_version)}
            className="min-h-6 max-w-full break-all text-left"
          >
            {showNamespace && event.resource.namespace ? `${event.resource.namespace} · ` : ''}{event.resource.kind}/{event.resource.name}
          </LinkButton>
          {event.source && (
            <span className="text-t1 text-fg-neutral-muted">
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
    <div className="flex items-start gap-3 px-4 py-2.5 bg-bg-layer-basement/20 hover:bg-bg-neutral-weak/30 transition-colors">
      {/* Time */}
      <div className="w-[120px] shrink-0 text-right hidden md:block">
        <span
          className="text-xs text-fg-neutral-muted cursor-default"
          title={fmtAbsolute(rollout.created_at)}
        >
          {fmtRelative(rollout.created_at)}
        </span>
      </div>

      {/* Icon */}
      <div className="shrink-0 mt-0.5">
        <ArrowUpCircle className="w-4 h-4 text-state-info" />
      </div>

      {/* Content */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm font-medium text-fg-neutral">
            {t('timeline.revision', 'Revision')} #{rollout.revision}
          </span>
          <span className="text-xs text-fg-neutral-muted md:hidden">
            {fmtRelative(rollout.created_at)}
          </span>
        </div>
        <div className="flex items-center gap-2 mt-0.5 flex-wrap">
          <LinkButton
            size="xs"
            onClick={() => onResourceClick(rollout.kind, rollout.name, rollout.namespace)}
            className="min-h-6 max-w-full break-all text-left"
          >
            {showNamespace && rollout.namespace ? `${rollout.namespace} · ` : ''}{rollout.kind}/{rollout.name}
          </LinkButton>
          <span className="max-w-full break-all text-xs text-fg-neutral-muted">
            {rollout.images.join(', ')}
          </span>
        </div>
        {rollout.change_cause && (
          <p className="break-words text-xs text-fg-neutral-muted mt-0.5">
            {t('timeline.changeCause', 'Change cause')}: {rollout.change_cause}
          </p>
        )}
        {diffOn && rollout.revision > 1 && (
          <>
            <LinkButton
              size="xs"
              data-testid="rollout-diff-toggle"
              aria-expanded={showDiff}
              onClick={() => setShowDiff((v) => !v)}
              className="min-h-6"
            >
              {showDiff ? t('timeline.hideChanges', 'Hide changes') : t('timeline.showChanges', 'Show changes from the revision before')}
            </LinkButton>
            {showDiff && <RevisionDiffPanel namespace={rollout.namespace} name={rollout.name} kind={rollout.kind} to={rollout.revision} />}
          </>
        )}
      </div>
    </div>
  )
}
