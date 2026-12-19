// Issues modal — the rows of /api/v1/cluster/issues (pods, workloads, nodes,
// PVCs, Warning events of the last window) grouped per kind, with a search
// box, severity chips, the events window and the restart-history toggle.
// The parent owns the query and the derived lists; a row opens the drawer.
// The rows page 50 at a time in the order they are listed (issuesOnPage), each
// kind's heading keeping the count of the whole kind.

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, CheckCircle, RefreshCw, Search, X } from 'lucide-react'

import { ListPager } from '@/components/ListPager'
import { ModalOverlay } from '@/components/ModalOverlay'
import { useAIContext } from '@/hooks/useAIContext'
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

  useAIContext(open && !isLoading ? {
    source: 'IssuesModal',
    summary: `cluster problem list — all ${issuesSummary.all}${issuesSummary.total !== issuesSummary.all ? `, by search ${issuesSummary.total}` : ''} (critical ${issuesSummary.critical}, warning ${issuesSummary.warning}, info ${issuesSummary.info})`,
    data: {
      filters: { search: searchQuery || undefined, window_minutes: windowMinutes ?? defaultWindowMinutes, include_restart_history: includeRestartHistory },
      generated_at: generatedAt,
      error,
      visible_items: sortedIssues.slice(0, 30).map((i) => ({
        kind: i.kind, api_version: i.apiVersion, name: i.name, namespace: i.namespace, severity: i.severity, title: i.title, detail: i.subtitle,
        restarts: i.restarts, failed: i.failed, events: i.events, last_seen: i.lastSeen, _link: i.name && i.kind !== 'MissingReference' ? buildResourceLink(i.kind, i.namespace, i.name) : undefined,
      })),
    },
  } : null, [open, isLoading, issuesSummary, sortedIssues, searchQuery, windowMinutes, defaultWindowMinutes, includeRestartHistory, generatedAt, error])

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
    <ModalOverlay onClose={onClose}>
      <div
        className="bg-slate-800 rounded-xl border border-hairline shadow-xl max-w-4xl w-full h-[80vh] overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="max-h-[50%] overflow-y-auto p-5 border-b border-hairline shrink-0">
          <div className="flex items-start justify-between gap-3 mb-4">
            <div>
              <h2 className="text-lg font-semibold text-ink">{tr('dashboard.issues.title', 'Issues')}</h2>
              <p className="text-sm text-slate-400">
                {tr(
                  'dashboard.issues.subtitle',
                  'Pods, workloads, nodes, PVCs and the Warning events of the last {{window}}, with the reason and the last message.',
                  { window: windowLabel(effectiveWindow) },
                )}
              </p>
            </div>
            <button
              onClick={onClose}
              className="p-2 hover:bg-slate-700 rounded-lg transition-colors hit-area-40"
              aria-label={tr('common.close', 'Close')}
            >
              <X className="w-5 h-5 text-slate-400" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 mb-4">
            <span className="text-xs text-slate-400">{tr('dashboard.issues.totalLabel', 'Total')}</span>
            <span className="badge badge-neutral" data-testid="issues-total">
              {issuesSummary.total !== issuesSummary.all
                ? tr('dashboard.resourceModal.totalFiltered', '{{shown}} of {{count}}', { shown: issuesSummary.total, count: issuesSummary.all })
                : tr('dashboard.issues.totalCount', '{{count}}', { count: issuesSummary.total })}
            </span>
            <span className="badge badge-error">{tr('dashboard.issues.criticalLabel', 'Critical')} {issuesSummary.critical}</span>
            <span className="badge badge-warning">{tr('dashboard.issues.warningLabel', 'Warning')} {issuesSummary.warning}</span>
            <span className="badge badge-info">{tr('dashboard.issues.infoLabel', 'Info')} {issuesSummary.info}</span>
            {generatedAt && (
              <span className="text-xs text-slate-500 ml-auto">
                {tr('dashboard.issues.generatedAt', 'Collected {{age}} ago', { age: formatAge(nowMs - Date.parse(generatedAt)) })}
              </span>
            )}
          </div>

          <div className="flex flex-col gap-3 mb-4 sm:flex-row sm:items-stretch">
            <div className="flex flex-wrap items-center justify-between gap-3 py-2 sm:w-72">
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-200">{tr('dashboard.issues.window', 'Events window')}</p>
                <p className="text-xs text-slate-400">
                  {tr('dashboard.issues.windowHint', 'Warning events newer than this are attached to their object.')}
                </p>
              </div>
              <div className="flex items-center gap-1" role="group" aria-label={tr('dashboard.issues.window', 'Events window')}>
                {windowOptions.map((m) => (
                  <button
                    key={m}
                    type="button"
                    data-testid={`issues-window-${m}`}
                    aria-pressed={m === effectiveWindow}
                    onClick={() => setWindowMinutes(m === defaultWindowMinutes ? null : m)}
                    className={`px-2 py-1 rounded text-xs font-medium transition-colors ${m === effectiveWindow ? 'bg-primary-600 text-white' : 'bg-slate-700 hover:bg-slate-600 text-slate-200'}`}
                  >
                    {windowLabel(m)}
                  </button>
                ))}
              </div>
            </div>

            <label className="flex flex-1 items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-200">
                  {tr('dashboard.issues.includeRestarts', 'Include restart history')}
                </p>
                <p className="text-xs text-slate-400">
                  {tr(
                    'dashboard.issues.includeRestartsHint',
                    'Include past restarts for currently healthy (Running/Ready) pods as Info.',
                  )}
                </p>
              </div>
              <input
                type="checkbox"
                checked={includeRestartHistory}
                onChange={(e) => setIncludeRestartHistory(e.target.checked)}
                className="h-4 w-4 rounded-sm border-slate-600 bg-slate-700 accent-primary-500 focus:ring-primary-500"
              />
            </label>
          </div>

          {hasTopics && (
            <div className="flex items-center gap-2 mb-3" role="group" aria-label={tr('dashboard.issues.groupBy', 'Group by')}>
              <span className="text-xs text-slate-400">{tr('dashboard.issues.groupBy', 'Group by')}</span>
              {(['kind', 'topic'] as const).map((g) => (
                <button
                  key={g}
                  type="button"
                  data-testid={`issues-group-${g}`}
                  aria-pressed={groupBy === g}
                  onClick={() => setGroupBy(g)}
                  className={`px-2 py-1 rounded text-xs font-medium transition-colors ${groupBy === g ? 'bg-primary-600 text-white' : 'bg-slate-700 hover:bg-slate-600 text-slate-200'}`}
                >
                  {g === 'kind' ? 'Kind' : 'Topic'}
                </button>
              ))}
            </div>
          )}

          <div className="relative">
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input
              type="text"
              placeholder={tr('dashboard.issues.searchPlaceholder', 'Search issues (name/namespace/kind/severity/message)...')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full h-10 pl-10 pr-10 bg-slate-900 text-sm text-ink rounded-lg border border-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 focus:border-primary-500 transition-colors"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 transform -translate-y-1/2 p-1 hover:bg-slate-600 rounded-sm transition-colors"
                aria-label={tr('common.clearSearch', 'Clear the search')}
              >
                <X className="w-4 h-4 text-slate-400" />
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-5">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center h-full min-h-[240px]">
              <RefreshCw className="w-7 h-7 text-primary-400 animate-spin mb-3" />
              <p className="text-slate-400">{tr('dashboard.issues.loading', 'Collecting issues...')}</p>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center h-full min-h-[240px]" data-testid="issues-error">
              <AlertCircle className="w-9 h-9 text-red-400 mb-3" />
              <p className="text-slate-300 font-medium">{tr('dashboard.issues.error', 'Failed to collect issues')}</p>
              <p className="text-sm text-slate-400 mt-1 wrap-break-word">{error}</p>
            </div>
          ) : sortedIssues.length === 0 && searchQuery.trim() ? (
            // a search that kept none of them is not a cluster without issues: no green check
            <div className="flex flex-col items-center justify-center h-full min-h-[240px]" data-testid="issues-no-search-results">
              <p className="text-slate-300 font-medium">{tr('common.noSearchResults', 'No results found.')}</p>
              <button type="button" onClick={() => setSearchQuery('')} className="mt-2 text-sm text-primary-400 hover:underline">
                {tr('common.clearSearch', 'Clear the search')}
              </button>
            </div>
          ) : sortedIssues.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full min-h-[240px]">
              <CheckCircle className="w-9 h-9 text-green-400 mb-3" />
              <p className="text-slate-300 font-medium">{tr('dashboard.issues.none', 'No issues detected')}</p>
              <p className="text-sm text-slate-400 mt-1">
                {tr('dashboard.issues.noneHint', 'Check your filters/search terms')}
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {shown.groups.map(({ kind, total: kindTotal, rows: items }) => {
                return (
                  <div key={kind} className="space-y-2" data-testid={`issues-kind-${kind}`}>
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-slate-200">{kindLabel(kind)}</h3>
                      <span className="text-xs text-slate-400">
                        {tr('dashboard.issues.count', '{{count}}', { count: kindTotal })}
                      </span>
                    </div>
                    <div className="divide-y divide-slate-700 rounded-lg border border-slate-700 overflow-hidden">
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
                          className={`p-3 bg-slate-900/20 ${openable ? 'cursor-pointer hover:bg-slate-700/40 transition-colors' : ''}`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={`badge ${issue.severity === 'critical'
                                      ? 'badge-error'
                                      : issue.severity === 'warning'
                                        ? 'badge-warning'
                                        : 'badge-info'
                                    }`}
                                >
                                  {issueSeverityLabels[issue.severity] || issue.severity.toUpperCase()}
                                </span>
                                <p className="text-sm font-medium text-ink truncate" title={issue.title}>
                                  {issue.title}
                                </p>
                                {byTopic && (
                                  <span className="text-xs text-slate-400" data-testid="issue-row-kind">{tr(`dashboard.issues.kind.${issue.kind.toLowerCase()}`, issue.kind)}</span>
                                )}
                                {issue.namespace && (
                                  <span className="text-xs text-slate-400">
                                    <span className="font-medium">{tr('dashboard.labels.namespaceShort', 'ns:')}</span> {issue.namespace}
                                  </span>
                                )}
                              </div>
                              {issue.subtitle && (
                                <p className="mt-1 text-xs text-slate-400 line-clamp-2 wrap-break-word" title={issue.subtitle}>{issue.subtitle}</p>
                              )}
                            </div>
                            {(issue.lastSeen || issue.restarts || issue.failed || issue.events) && (
                              <div className="shrink-0 text-right text-xs text-slate-500 space-y-0.5">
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
                    </div>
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
    </ModalOverlay>
  )
}
