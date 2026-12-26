// Issues modal — the rows of /api/v1/cluster/issues (pods, workloads, nodes,
// PVCs, Warning events of the last window) grouped per kind, with a search
// box, severity chips, the events window and the restart-history toggle.
// The parent owns the query and the derived lists; a row opens the drawer.
// The rows page 50 at a time in the order they are listed (issuesOnPage), each
// kind's heading keeping the count of the whole kind.

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, CheckCircle } from '@/components/ui/icons'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Box } from '@/components/ui/Box'
import { Checkbox } from '@/components/ui/Checkbox'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { SearchInput } from '@/components/ui/SearchInput'
import { SegmentedControl } from '@/components/ui/SegmentedControl'

import { ListPager } from '@/components/ui/TablePagination'
import { Dialog } from '@/components/ui/Dialog'
import { useAIContext } from '@/hooks/useAIContext'
import { classifyReadFailure, failureFieldsOf } from '@/utils/aiContext/readFailure'
import { buildResourceLink } from '@/utils/resourceLink'
import type { IssueItem, IssueKind, IssueSeverity } from '../types'
import { formatAge } from '../utils'
import { NO_DRAWER_KINDS, groupByTopic } from '../issues'
import { WINDOW_PAGE, issuesOnPage } from './windowPages'

interface Props {
  open: boolean
  onClose: () => void

  // Filter / search controls
  includeRestartHistory: boolean
  setIncludeRestartHistory: (b: boolean) => void
  windowMinutes: number | null
  setWindowMinutes: (m: number | null) => void
  defaultWindowMinutes: number
  searchQuery: string
  setSearchQuery: (q: string) => void

  // Derived data (parent computes these from the query result)
  isLoading: boolean
  error?: string
  // the read's failure itself, told to the chat as refused or failed
  readError?: unknown
  generatedAt?: string
  sortedIssues: IssueItem[]
  issuesByKind: Record<IssueKind, IssueItem[]>
  kinds: IssueKind[]
  issuesSummary: { total: number; critical: number; warning: number; info: number; all: number }
  onOpenIssue: (issue: IssueItem) => void
}

export function IssuesModal({
  open,
  onClose,
  includeRestartHistory,
  setIncludeRestartHistory,
  windowMinutes,
  setWindowMinutes,
  defaultWindowMinutes,
  searchQuery,
  setSearchQuery,
  isLoading,
  error,
  readError,
  generatedAt,
  sortedIssues,
  issuesByKind,
  kinds,
  issuesSummary,
  onOpenIssue,
}: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })

  // issues that could not be read are not 0 issues
  const failure = readError ? classifyReadFailure(readError) : null
  useAIContext(open && !isLoading ? (failure ? {
    source: 'IssuesModal',
    summary: `cluster problem list — ${failure.refused ? 'no permission to view' : 'could not be read'}: ${failure.reason}`,
    data: { filters: { window_minutes: windowMinutes ?? defaultWindowMinutes, include_restart_history: includeRestartHistory }, ...failureFieldsOf('', failure) },
  } : {
    source: 'IssuesModal',
    summary: `cluster problem list — all ${issuesSummary.all}${issuesSummary.total !== issuesSummary.all ? `, by search ${issuesSummary.total}` : ''} (critical ${issuesSummary.critical}, warning ${issuesSummary.warning}, info ${issuesSummary.info})`,
    data: {
      filters: { search: searchQuery || undefined, window_minutes: windowMinutes ?? defaultWindowMinutes, include_restart_history: includeRestartHistory },
      generated_at: generatedAt,
      error,
      visible_items: sortedIssues.slice(0, 30).map((i) => ({
        kind: i.kind, api_version: i.apiVersion, name: i.name, namespace: i.namespace, severity: i.severity, title: i.title, detail: i.subtitle,
        restarts: i.restarts, failed: i.failed, events: i.events, last_seen: i.lastSeen, _link: i.name && i.kind !== 'MissingReference' ? buildResourceLink(i.kind, i.namespace, i.name, i.apiVersion?.includes('/') ? i.apiVersion : undefined) : undefined,
      })),
    },
  }) : null, [open, isLoading, readError, issuesSummary, sortedIssues, searchQuery, windowMinutes, defaultWindowMinutes, includeRestartHistory, generatedAt, error])

  // a new search, window or restart choice, or the window opened again, starts at the first page
  const [page, setPage] = useState(1)
  // the wider check gives each row a topic: then the rows can be grouped by it instead of by kind
  const [groupBy, setGroupBy] = useState<'kind' | 'topic'>('kind')
  useEffect(() => setPage(1), [open, searchQuery, windowMinutes, includeRestartHistory, groupBy])
  const hasTopics = sortedIssues.some((i) => !!i.topic)
  const byTopic = groupBy === 'topic' && hasTopics ? groupByTopic(sortedIssues) : null
  const shown = byTopic ? issuesOnPage(byTopic.topics, byTopic.byTopic, page) : issuesOnPage(kinds, issuesByKind, page)

  if (!open) return null

  const kindLabel = (kind: IssueKind) => byTopic
    ? tr(`dashboard.issues.topic.${kind}`, kind)
    : tr(`dashboard.issues.kind.${kind.toLowerCase()}`, kind)

  const issueSeverityLabels: Record<IssueSeverity, string> = {
    critical: tr('dashboard.issues.severity.critical', 'CRITICAL'),
    warning: tr('dashboard.issues.severity.warning', 'WARNING'),
    info: tr('dashboard.issues.severity.info', 'INFO'),
  }

  const effectiveWindow = windowMinutes ?? defaultWindowMinutes
  const windowOptions = Array.from(new Set([defaultWindowMinutes, 60, 360, 1440])).sort((a, b) => a - b)
  const windowLabel = (m: number) => (m % 60 === 0 ? `${m / 60}h` : `${m}m`)
  const nowMs = Date.now()

  return (
    <Dialog
      size="lg"
      fill={80}
      keepChat
      footer={null}
      onClose={onClose}
      title={tr('dashboard.issues.title', 'Issues')}
      subtitle={tr(
        'dashboard.issues.subtitle',
        'Pods, workloads, nodes, PVCs and the Warning events of the last {{window}}, with the reason and the last message.',
        { window: windowLabel(effectiveWindow) },
      )}
    >
      <div className="-mx-6 -mb-6 flex min-h-0 flex-1 flex-col">
        <div className="max-h-[50%] overflow-y-auto px-6 pb-5 border-b border-stroke-neutral-muted shrink-0">
          <div className="flex flex-wrap items-center gap-2 mb-4">
            <span className="text-xs text-fg-neutral-muted">{tr('dashboard.issues.totalLabel', 'Total')}</span>
            <Badge data-testid="issues-total">
              {issuesSummary.total !== issuesSummary.all
                ? tr('dashboard.resourceModal.totalFiltered', '{{shown}} of {{count}}', { shown: issuesSummary.total, count: issuesSummary.all })
                : tr('dashboard.issues.totalCount', '{{count}}', { count: issuesSummary.total })}
            </Badge>
            <Badge tone="critical">{tr('dashboard.issues.criticalLabel', 'Critical')} {issuesSummary.critical}</Badge>
            <Badge tone="warning">{tr('dashboard.issues.warningLabel', 'Warning')} {issuesSummary.warning}</Badge>
            <Badge tone="informative">{tr('dashboard.issues.infoLabel', 'Info')} {issuesSummary.info}</Badge>
            {generatedAt && (
              <span className="text-xs text-fg-neutral-subtle ml-auto">
                {tr('dashboard.issues.generatedAt', 'Collected {{age}} ago', { age: formatAge(nowMs - Date.parse(generatedAt)) })}
              </span>
            )}
          </div>

          <div className="flex flex-col gap-3 mb-4 sm:flex-row sm:items-stretch">
            <div className="flex flex-wrap items-center justify-between gap-3 py-2 sm:shrink-0">
              <div className="min-w-0">
                <p className="text-sm font-medium text-fg-neutral">{tr('dashboard.issues.window', 'Events window')}</p>
                <p className="text-xs text-fg-neutral-muted">
                  {tr('dashboard.issues.windowHint', 'Warning events newer than this are attached to their object.')}
                </p>
              </div>
              <SegmentedControl
                aria-label={tr('dashboard.issues.window', 'Events window')}
                value={String(effectiveWindow)}
                onValueChange={(v) => setWindowMinutes(Number(v) === defaultWindowMinutes ? null : Number(v))}
                options={windowOptions.map((m) => ({ value: String(m), label: windowLabel(m), testId: `issues-window-${m}` }))}
              />
            </div>

            <label className="flex flex-1 items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="text-sm font-medium text-fg-neutral">
                  {tr('dashboard.issues.includeRestarts', 'Include restart history')}
                </p>
                <p className="text-xs text-fg-neutral-muted">
                  {tr(
                    'dashboard.issues.includeRestartsHint',
                    'Include past restarts for currently healthy (Running/Ready) pods as Info.',
                  )}
                </p>
              </div>
              <Checkbox checked={includeRestartHistory} onCheckedChange={setIncludeRestartHistory} />
            </label>
          </div>

          {hasTopics && (
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <span className="text-xs text-fg-neutral-muted">{tr('dashboard.issues.groupBy', 'Group by')}</span>
              <SegmentedControl
                aria-label={tr('dashboard.issues.groupBy', 'Group by')}
                value={groupBy}
                onValueChange={setGroupBy}
                options={(['kind', 'topic'] as const).map((g) => ({ value: g, label: g === 'kind' ? 'Kind' : 'Topic', testId: `issues-group-${g}` }))}
              />
            </div>
          )}

          <SearchInput
            value={searchQuery}
            onValueChange={setSearchQuery}
            aria-label={tr('dashboard.issues.searchPlaceholder', 'Search issues (name/namespace/kind/severity/message)…')}
            placeholder={tr('dashboard.issues.searchPlaceholder', 'Search issues (name/namespace/kind/severity/message)…')}
            className="w-full"
          />
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5">
          {isLoading ? (
            <LoadingSection label={tr('dashboard.issues.loading', 'Collecting issues…')} className="h-full min-h-[240px] justify-center" />
          ) : error ? (
            <ResultSection
              tone="critical"
              data-testid="issues-error"
              className="h-full min-h-[240px] justify-center"
              icon={<AlertCircle />}
              title={tr('dashboard.issues.error', 'Could not collect the issues. Try again in a moment.')}
              description={<p className="wrap-break-word">{error}</p>}
            />
          ) : sortedIssues.length === 0 && searchQuery.trim() ? (
            // a search that kept none of them is not a cluster without issues: no green check
            <ResultSection
              data-testid="issues-no-search-results"
              className="h-full min-h-[240px] justify-center"
              title={tr('common.noSearchResults', 'No results found.')}
              action={
                <ActionButton variant="ghost" size="xsmall" onClick={() => setSearchQuery('')}>
                  {tr('common.clearSearch', 'Clear the search')}
                </ActionButton>
              }
            />
          ) : sortedIssues.length === 0 ? (
            <ResultSection
              className="h-full min-h-[240px] justify-center"
              icon={<CheckCircle />}
              title={tr('dashboard.issues.none', 'No issues detected.')}
              description={tr('dashboard.issues.noneHint', 'Check your filters/search terms')}
            />
          ) : (
            <div className="space-y-6">
              {shown.groups.map(({ kind, total: kindTotal, rows: items }) => {
                return (
                  <div key={kind} className="space-y-2" data-testid={`issues-kind-${kind}`}>
                    <div className="flex items-center justify-between">
                      <h3 className="text-subsection-title text-fg-neutral">{kindLabel(kind)}</h3>
                      <span className="text-xs text-fg-neutral-muted">
                        {tr('dashboard.issues.count', '{{count}}', { count: kindTotal })}
                      </span>
                    </div>
                    <Box padding="none" className="divide-y divide-stroke-neutral-muted overflow-hidden">
                      {items.map((issue) => {
                        const openable = !NO_DRAWER_KINDS.has(issue.kind)
                        return (
                        <div
                          key={issue.id}
                          data-testid="issue-row"
                          role={openable ? 'button' : undefined}
                          tabIndex={openable ? 0 : undefined}
                          onClick={openable ? () => onOpenIssue(issue) : undefined}
                          onKeyDown={openable ? (e) => { if (e.key === 'Enter') onOpenIssue(issue) } : undefined}
                          title={openable ? tr('dashboard.issues.openHint', 'Open details') : undefined}
                          className={`p-3 bg-bg-layer-basement/20 ${openable ? 'cursor-pointer hover:bg-bg-neutral-weak/40 transition-colors' : ''}`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <Badge tone={issue.severity === 'critical' ? 'critical' : issue.severity === 'warning' ? 'warning' : 'informative'}>
                                  {issueSeverityLabels[issue.severity] || issue.severity.toUpperCase()}
                                </Badge>
                                <p className="text-sm font-medium text-fg-neutral truncate" title={issue.title}>
                                  {issue.title}
                                </p>
                                {byTopic && (
                                  <span className="text-xs text-fg-neutral-muted" data-testid="issue-row-kind">{tr(`dashboard.issues.kind.${issue.kind.toLowerCase()}`, issue.kind)}</span>
                                )}
                                {issue.namespace && (
                                  <span className="text-xs text-fg-neutral-muted">
                                    <span className="font-medium">{tr('dashboard.labels.namespaceShort', 'ns:')}</span> {issue.namespace}
                                  </span>
                                )}
                              </div>
                              {issue.subtitle && (
                                <p className="mt-1 text-xs text-fg-neutral-muted line-clamp-2 wrap-break-word" title={issue.subtitle}>{issue.subtitle}</p>
                              )}
                            </div>
                            {(issue.lastSeen || issue.restarts || issue.failed || issue.events) && (
                              <div className="shrink-0 text-right text-xs text-fg-neutral-subtle space-y-0.5">
                                {issue.lastSeen && (
                                  <p>{tr('dashboard.issues.lastSeen', 'last {{age}} ago', { age: formatAge(nowMs - Date.parse(issue.lastSeen)) })}</p>
                                )}
                                {!!issue.restarts && <p>{tr('dashboard.issues.restarts', 'Restarts {{count}}', { count: issue.restarts })}</p>}
                                {!!issue.failed && <p>{tr('dashboard.issues.failed', 'Failed {{count}}', { count: issue.failed })}</p>}
                                {!!issue.events && issue.events > 1 && (
                                  <p>{tr('dashboard.issues.eventTimes', 'Event ×{{count}}', { count: issue.events })}</p>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                        )
                      })}
                    </Box>
                  </div>
                )
              })}
            </div>
          )}
        </div>
        {!isLoading && !error && (
          <ListPager
            currentPage={shown.page}
            totalPages={shown.pages}
            total={shown.total}
            rowsPerPage={WINDOW_PAGE}
            onPageChange={setPage}
            showPageSize={false}
            testId="issues-pager"
          />
        )}
      </div>
    </Dialog>
  )
}
