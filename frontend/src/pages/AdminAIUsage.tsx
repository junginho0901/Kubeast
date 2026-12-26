import { Suspense, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { RefreshCw } from '@/components/ui/icons'
import { api } from '@/services/api'
import type { AIUsageGroup, AIUsageRow } from '@/services/api'
import { formatDate, formatTime, parseTypedTime, utcTitle } from '@/utils/time'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'
import { DateTextInput } from '@/components/ui/DateTextInput'
import { Field } from '@/components/ui/Field'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import Select from '@/components/ui/Select'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th, Td } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { ListPager } from '@/components/ui/TablePagination'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { avgPromptChars, cachedPercent, isInvestigationRow, usageCuts, usageRowKey, usageTotals } from './aiUsageView'
import { RefreshFailure } from '@/components/RefreshFailure'
import { failureOf } from '@/hooks/useRefresh'
import { keepSameRead } from '@/utils/keepSameRead'
import { MODULES, aiUsagePanels, enabledModules } from '@/modules/registry'
import { useModulesOn } from '@/modules/useModulesOn'

// Admin view over the ai.chat.complete audit records (chat turns, Optimization
// explanations) and, in rows of their own, the ai.investigation.run records:
// who used the AI how much in a period (requests, tokens, tool calls).
// Visibility instead of a quota — the operator decides what to do when a bill
// looks wrong. Totals and the cut come from the server.

const DAY_MS = 24 * 60 * 60 * 1000
const COLUMNS = 10

function fmtInt(n: number): string {
  return Number.isFinite(n) ? Math.round(n).toLocaleString() : '-'
}

export default function AdminAIUsage() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, unknown>) =>
    t(key, { defaultValue: fallback, ...options })

  const [sinceDay, setSinceDay] = useState(() => formatDate(Date.now() - 30 * DAY_MS))
  const [untilDay, setUntilDay] = useState(() => formatDate(Date.now()))
  const [group, setGroup] = useState<AIUsageGroup>('user')
  // the first row on screen: a new rows per page (Fit or a choice) shows the page that holds it
  const [firstRow, setFirstRow] = useState(0)

  // Days are inclusive on both ends; the API takes [since, until). A day that is not typed as YYYY-MM-DD yet asks
  // nothing and keeps the last report of the same grouping on screen; a range that reads, or another grouping, waits
  // for its own answer as on first open.
  const { query, rangeOk } = useMemo(() => {
    const since = parseTypedTime(sinceDay)
    const until = parseTypedTime(untilDay)
    return {
      rangeOk: !!since && !!until && since <= until,
      query: {
        since: since?.toISOString() ?? '',
        until: until ? new Date(until.getTime() + DAY_MS).toISOString() : '',
        group,
      },
    }
  }, [sinceDay, untilDay, group])

  // panels a module on draws under the table (the dashboards module's marks on its AI's answers); none with it off
  const modulesOn = useModulesOn()
  const usagePanels = aiUsagePanels(enabledModules(MODULES, modulesOn.names))
  const usageKey = ['admin-ai-usage', query]
  // called on every render, so every range read is noted as one read (a refusal of one range takes down the others'), not
  // only while a date is half typed
  const keepRange = keepSameRead(usageKey, ['since', 'until'])
  const { data, isLoading, isFetching, refetch, error: listError, errorUpdatedAt } = useQuery({
    queryKey: usageKey,
    queryFn: () => api.adminAIUsage(query),
    enabled: rangeOk,
    placeholderData: rangeOk ? undefined : keepRange,
    // Each read is itself audited (admin.audit.read), so no background polling.
    staleTime: 60_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
  })

  const rows: AIUsageRow[] = useMemo(() => data?.rows ?? [], [data?.rows])
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({ rowHeight: 37, recalculationKey: rows.length })
  const pageCount = Math.max(1, Math.ceil(rows.length / rowsPerPage))
  const currentPage = Math.min(Math.floor(firstRow / rowsPerPage) + 1, pageCount)
  const pageRows = rows.slice((currentPage - 1) * rowsPerPage, currentPage * rowsPerPage)
  const partialTokens = rows.some((r) => r.token_requests < r.requests)
  const totals = usageTotals(data)
  const cuts = usageCuts(data)
  // the heading is the grouping of the answer on screen
  const shownGroup: AIUsageGroup = data?.group ?? group

  const groupLabel: Record<AIUsageGroup, string> = {
    user: tr('adminAIUsage.group.user', 'User'),
    model: tr('adminAIUsage.group.model', 'Model'),
    cluster: tr('adminAIUsage.group.cluster', 'Cluster'),
  }
  const sourceLabel = {
    chat: tr('adminAIUsage.source.chat', 'Chat and Optimization'),
    investigation: tr('adminAIUsage.source.investigation', 'Alert investigations'),
  }
  const num = (n: number | undefined) => (n === undefined ? '-' : fmtInt(n))

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('adminAIUsage.title', 'AI Usage')}
        description={tr('adminAIUsage.subtitle', 'The audit records written per chat turn, per Optimization AI explanation and per alert investigation, added up. It shows requests, tokens and tool calls. Alert investigations are rows of their own, never added into a chat row. No quota; see who used how much.')}
        actions={
          <ActionButton hcPrimary loading={isFetching} onClick={() => refetch()} prefixIcon={<RefreshCw className="h-4 w-4" />}>
            {tr('common.refresh', 'Refresh')}
          </ActionButton>
        }
      />

      <Card className="shrink-0 flex flex-wrap items-end gap-3">
        <Field label={tr('adminAIUsage.since', 'From')}>
          {({ id }) => <DateTextInput id={id} value={sinceDay} onChange={(v) => { setSinceDay(v); setFirstRow(0) }} testId="ai-usage-since" />}
        </Field>
        <Field label={tr('adminAIUsage.until', 'To')}>
          {({ id }) => <DateTextInput id={id} value={untilDay} onChange={(v) => { setUntilDay(v); setFirstRow(0) }} testId="ai-usage-until" />}
        </Field>
        <Select
          className="w-36"
          label={tr('adminAIUsage.groupBy', 'Group by')}
          testId="ai-usage-group"
          value={group}
          onChange={(v) => { setGroup(v as AIUsageGroup); setFirstRow(0) }}
          options={(['user', 'model', 'cluster'] as AIUsageGroup[]).map((g) => ({ value: g, label: groupLabel[g] }))}
        />
        <div className="ml-auto text-xs text-fg-neutral-muted text-right leading-5">
          <div>
            {tr('adminAIUsage.totals', 'Total')}: {num(totals?.all.requests)} {tr('adminAIUsage.requests', 'requests')} ·{' '}
            {num(totals?.all.total_tokens)} {tr('adminAIUsage.tokens', 'tokens')} · {num(totals?.all.tool_calls)} {tr('adminAIUsage.toolCalls', 'Tool calls')}
            {totals && totals.all.failures > 0 ? ` · ${fmtInt(totals.all.failures)} ${tr('adminAIUsage.failures', 'Failures')}` : ''}
          </div>
          <div>
            {sourceLabel.chat}: {num(totals?.chat.total_tokens)} {tr('adminAIUsage.tokens', 'tokens')} ({num(totals?.chat.requests)} {tr('adminAIUsage.requests', 'requests')}) ·{' '}
            {sourceLabel.investigation}: {num(totals?.investigation.total_tokens)} {tr('adminAIUsage.tokens', 'tokens')} ({num(totals?.investigation.requests)} {tr('adminAIUsage.runs', 'runs')})
          </div>
        </div>
      </Card>

      <RefreshFailure failure={rows.length ? failureOf(listError, errorUpdatedAt) : null} />
      <Card ref={containerRef} fill>
        <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table size="dense" className="!text-sm leading-[1.125rem] [&_tr>*]:py-2" data-testid="ai-usage-table">
          <TableHead ref={theadRef}>
            <tr>
              <Th>{groupLabel[shownGroup]}</Th>
              <Th align="right">{tr('adminAIUsage.requests', 'requests')}</Th>
              <Th align="right">{tr('adminAIUsage.promptTokens', 'Prompt tokens')}</Th>
              <Th align="right">{tr('adminAIUsage.cachedTokens', 'Cached')}</Th>
              <Th align="right">{tr('adminAIUsage.completionTokens', 'Completion tokens')}</Th>
              <Th align="right">{tr('adminAIUsage.totalTokens', 'Total tokens')}</Th>
              <Th align="right">{tr('adminAIUsage.toolCalls', 'Tool calls')}</Th>
              <Th align="right">{tr('adminAIUsage.avgDuration', 'Avg duration (s)')}</Th>
              <Th align="right">{tr('adminAIUsage.failures', 'Failures')}</Th>
              <Th>{tr('adminAIUsage.lastAt', 'Last')}</Th>
            </tr>
          </TableHead>
          <TableBody divided={false}>
            {isLoading ? (
              <TableSkeletonRows columns={COLUMNS} label={tr('common.loading', 'Loading…')} />
            ) : rows.length === 0 ? (
              <TableEmptyRow colSpan={COLUMNS} resource="ai-usage" searching error={listError} onRetry={() => void refetch()} className="px-3 py-6 text-center text-fg-neutral-subtle" />
            ) : (
              pageRows.map((r, idx) => {
                const investigation = isInvestigationRow(r)
                const chars = avgPromptChars(r)
                const cachedPct = cachedPercent(r)
                return (
                <tr key={usageRowKey(r)} ref={idx === 0 ? firstRowRef : undefined} className="border-t border-stroke-neutral-muted hover:bg-bg-layer-basement/40">
                  <Td className="text-fg-neutral">
                    <div className="flex items-center gap-2">
                      <span className="block max-w-[240px] truncate" title={r.key || undefined}>{r.key || '-'}</span>
                      {investigation && <Badge data-testid="ai-usage-source-investigation">{tr('adminAIUsage.source.investigationRow', 'Alert investigation')}</Badge>}
                    </div>
                  </Td>
                  <Td className="text-right text-fg-neutral">{fmtInt(r.requests)}</Td>
                  <td
                    className="px-2 py-2 text-right text-fg-neutral"
                    title={chars === null ? undefined : tr('adminAIUsage.avgPromptChars', 'Average prompt sent: {{n}} characters (system, tool definitions, history, message)', { n: fmtInt(chars) })}
                  >
                    {fmtInt(r.prompt_tokens)}
                  </td>
                  <td
                    className="px-2 py-2 text-right text-fg-neutral"
                    title={cachedPct === null ? undefined : tr('adminAIUsage.cachedShare', '{{pct}}% of the prompt tokens were served from the provider\'s cache.', { pct: cachedPct })}
                  >
                    {typeof r.cached_tokens === 'number' ? fmtInt(r.cached_tokens) : '-'}
                    {cachedPct !== null && r.prompt_tokens > 0 ? <span className="ml-1 text-xs text-fg-neutral-subtle">{cachedPct}%</span> : null}
                  </td>
                  <Td className="text-right text-fg-neutral">{fmtInt(r.completion_tokens)}</Td>
                  <Td className="text-right text-fg-neutral">
                    {fmtInt(r.total_tokens)}
                    {r.token_requests < r.requests ? (
                      <span
                        className="ml-1 text-xs text-fg-warning"
                        title={investigation
                          ? tr('adminAIUsage.partialRuns', 'Runs with no token count (failed before the end, or the provider sent none), not in the sum: {{n}}', { n: r.requests - r.token_requests })
                          : tr('adminAIUsage.partialTokens', 'Requests with no token usage from the provider, not in the sum: {{n}}', { n: r.requests - r.token_requests })}
                      >
                        *
                      </span>
                    ) : null}
                  </Td>
                  <Td className="text-right text-fg-neutral">{fmtInt(r.tool_calls)}</Td>
                  <Td className="text-right text-fg-neutral">{(r.avg_duration_ms / 1000).toFixed(1)}</Td>
                  <Td className={`text-right ${r.failures > 0 ? 'text-fg-critical-contrast' : 'text-fg-neutral-subtle'}`}>{fmtInt(r.failures)}</Td>
                  <Td className="text-fg-neutral whitespace-nowrap" title={utcTitle(r.last_at)}>{formatTime(r.last_at)}</Td>
                </tr>
                )
              })
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pageRows.length} columnCount={COLUMNS} cellClassName="py-2" />
        </Table>
        </div>
        <ListPager columnsId="admin/ai-usage" currentPage={currentPage} totalPages={pageCount} total={rows.length} rowsPerPage={rowsPerPage} onPageChange={(p) => setFirstRow((p - 1) * rowsPerPage)} testId="ai-usage-pager" />
      </Card>
      {/* list-page-note: ends clear of the floating chat button, as the footer's page buttons do (index.css) */}
      <p className="list-page-note shrink-0 text-xs text-fg-neutral-subtle" data-testid="ai-usage-note">
        {cuts.map((c) => (
          <span key={c.source} className="mr-1 text-fg-warning" data-testid={`ai-usage-cut-${c.source}`}>
            {tr('adminAIUsage.cut', '{{source}} by {{group}}: {{shown}} of {{groups}} listed, most tokens first; the totals count all {{groups}}.', {
              source: sourceLabel[c.source], group: groupLabel[shownGroup], shown: fmtInt(c.shown), groups: fmtInt(c.groups),
            })}
          </span>
        ))}
        {data?.feedback_failed && (
          <span className="mr-1 block text-fg-warning" data-testid="ai-usage-feedback-failed">
            {tr('adminAIUsage.feedbackFailed', 'The marks on answers could not be read.')}
          </span>
        )}
        {(data?.feedback?.length ?? 0) > 0 && (
          <span className="mr-1 block text-fg-neutral" data-testid="ai-usage-feedback">
            <span className="text-fg-neutral-muted">{tr('adminAIUsage.feedback', 'Marks on answers by model (good +, bad −)')}:</span>{' '}
            {data!.feedback!.map((f) => `${f.model || '-'} +${fmtInt(f.up)} −${fmtInt(f.down)}`).join(' · ')}
          </span>
        )}
        {rangeOk && usagePanels.map(({ id, panel: Panel }) => (
          <Suspense key={id} fallback={null}><Panel since={query.since} until={query.until} /></Suspense>
        ))}
        {partialTokens && <span className="mr-1 text-fg-warning" data-testid="ai-usage-partial-legend">* {tr('adminAIUsage.partialLegend', 'Some requests have no token count, and the row total leaves them out. The provider sent none, or an alert investigation failed before the end.')}</span>}
        {tr('adminAIUsage.note', 'Token counts are added up only when the provider sends the usage value in its response. The raw records are in the audit log. Filter by the actions ai.chat.complete and ai.investigation.run; CSV export is there.')}
      </p>
    </PageShell>
  )
}
