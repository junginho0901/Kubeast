import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { FileSearch, RefreshCw, Siren } from '@/components/ui/icons'

import { api } from '@/services/api'
import type { InvestigationSummary } from '@/services/api/investigations'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { useAIContext } from '@/hooks/useAIContext'
import { useFailedHold } from '../alerts/useFailedHold'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { alertInvestigationEnabled } from '@/utils/features'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { Field } from '@/components/ui/Field'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import Select from '@/components/ui/Select'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { ListPager } from '@/components/ui/TablePagination'
import { TextField } from '@/components/ui/TextField'
import InvestigationReportModal from '@/components/InvestigationReportModal'
import { duration, investigationTone, severityClass, skipReason } from '@/utils/investigationFormat'
import { formatWhen } from './accessRequestFormat'
import { investigationsView } from './investigationsView'
import { serverPageRead } from '@/utils/fitServerPage'
import { keepSameRead } from '@/utils/keepSameRead'
import { utcTitle } from '@/utils/time'
import { RefreshFailure } from '@/components/RefreshFailure'
import { failureOf } from '@/hooks/useRefresh'
import { unlessRefused } from '@/services/queryDefaults'
import { isImeKey } from '@/utils/ime'

// Admin → Investigations: the reports the alert investigator wrote (features.alertInvestigation).
// Opening one is audited server-side (ai.investigation.view).

const COLUMNS = 9
const STATUSES = ['queued', 'running', 'done', 'failed', 'skipped'] as const

export default function Investigations() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const [params, setParams] = useSearchParams()
  const openId = params.get('id')
  // The status applies when picked; the cluster ID when Search or Enter is pressed (an unfinished ID lists nothing).
  const [cluster, setCluster] = useState('')
  const [applied, setApplied] = useState({ status: '', cluster: '' })
  // the first row on screen: a new rows per page (Fit or a choice) shows the page that holds it
  const [firstRow, setFirstRow] = useState(0)
  const features = useClusterFeatures()

  // the first row's height is measured once rows have come (recalculationKey)
  const [rowsIn, setRowsIn] = useState(false)
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage: fitted, fit } = useAdaptiveTable({ rowHeight: 57, recalculationKey: String(rowsIn) })
  const { perPage: rowsPerPage, settle } = useFailedHold(fitted)
  const page = Math.floor(firstRow / rowsPerPage) + 1
  // with Fit the first page is one block cut at the rows that fit (utils/fitServerPage), so opening the list is one read
  const read = serverPageRead(page, rowsPerPage, fit)

  // The rows on screen stay while another page or page size loads, with their range, page and AI context; another
  // status or cluster waits for its own answer.
  const listKey = ['investigations', 'list', applied, page, read]
  const { data, isLoading, refetch, isFetching, error: listError, errorUpdatedAt } = useQuery({
    queryKey: listKey,
    queryFn: async () => ({
      ...(await api.listInvestigations({ ...applied, ...read })),
      filter: applied, page, limit: read.limit,
    }),
    placeholderData: keepSameRead(listKey, [3, 4]),
    // while something is queued or running, follow it
    refetchInterval: (q) => unlessRefused(q.state.error, (q.state.data?.items ?? []).some((r) => r.status === 'queued' || r.status === 'running') ? 5_000 : 30_000),
  })
  settle(!!listError, isFetching)
  const view = investigationsView(data, page, rowsPerPage)
  const { rows, total, shownPage, shownFilter } = view
  const hasRows = rows.length > 0
  // once, in the render the rows first come in, so the row height is measured before that frame is painted
  if (hasRows && !rowsIn) setRowsIn(true)
  const clusterPending = cluster.trim() !== applied.cluster
  const applyCluster = () => {
    setApplied((a) => ({ ...a, cluster: cluster.trim() }))
    setFirstRow(0)
  }

  const open = (id: string | null) => {
    const next = new URLSearchParams(params)
    if (id) next.set('id', id)
    else next.delete('id')
    setParams(next, { replace: true })
  }

  const statusTitle = (r: InvestigationSummary) =>
    r.status === 'skipped' ? skipReason(r, tr).text : undefined

  useAIContext(data ? {
    summary: `alert investigation reports: ${total}${shownFilter.status ? ` (status ${shownFilter.status})` : ''}${shownFilter.cluster ? ` (cluster ${shownFilter.cluster})` : ''}`,
    data: {
      filters: { status: shownFilter.status || undefined, cluster: shownFilter.cluster || undefined, page: shownPage },
      items: rows.map((r) => ({
        alertname: r.alertname, cluster: r.cluster, namespace: r.namespace, severity: r.severity, status: r.status,
        skip_reason: r.skip_reason || undefined, received_at: r.received_at, repeat_count: r.repeat_count,
        tool_call_count: r.tool_call_count, total_tokens: r.total_tokens,
      })),
    },
  } : null, [data, total, shownFilter, shownPage, rows])

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-start gap-3 shrink-0"
        title={<span className="flex items-center gap-2"><Siren className="w-6 h-6 text-fg-neutral-muted" />{tr('investigations.title', 'Investigations')}</span>}
        description={tr('investigations.subtitle', 'What the AI found with read-only tools when an alert came in (Alertmanager or Grafana). Opening a report is audited.')}
        actions={
          <ActionButton variant="brandSolid" hcPrimary onClick={() => refetch()} loading={isFetching}>
            <RefreshCw className="w-4 h-4" /> {tr('investigations.refresh', 'Refresh')}
          </ActionButton>
        }
      />

      {features.data && !alertInvestigationEnabled(features.data) && (
        <Callout tone="warning" className="shrink-0" data-testid="investigations-disabled">
          {tr('investigations.disabled', 'Alert investigation is off on this installation (features.alertInvestigation.enabled). Earlier reports stay listed.')}
        </Callout>
      )}

      <RefreshFailure failure={rows.length ? failureOf(listError, errorUpdatedAt) : null} />
      <Card {...{ ref: containerRef }} data-list-tall-head="" fill>
        <div className="flex flex-wrap items-end gap-3 mb-4 shrink-0">
          <div className="w-44">
            <Select
              size="small"
              label={tr('investigations.filter.status', 'Status')}
              value={applied.status}
              onChange={(v) => {
                setApplied((a) => ({ ...a, status: v }))
                setFirstRow(0)
              }}
              options={[
                { value: '', label: tr('investigations.status.all', 'All') },
                ...STATUSES.map((s) => ({ value: s, label: tr(`investigations.status.${s}`, s) })),
              ]}
            />
          </div>
          <Field label={tr('investigations.filter.cluster', 'Cluster')}>
            {(ids) => (
              <TextField
                {...ids}
                size="small"
                value={cluster}
                onChange={(e) => setCluster(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !isImeKey(e)) applyCluster()
                }}
                placeholder={tr('investigations.filter.clusterPlaceholder', 'cluster ID')}
                className="w-48"
                data-testid="investigations-cluster-filter"
              />
            )}
          </Field>
          <ActionButton
            variant="brandSolid"
            size="small"
            onClick={applyCluster}
            data-testid="investigations-search"
          >
            {tr('investigations.filter.apply', 'Search')}
          </ActionButton>
          {/* kept in place while hidden, so the row does not move when it shows */}
          <span className={`h-9 flex items-center text-xs text-fg-warning ${clusterPending ? '' : 'invisible'}`} aria-hidden={!clusterPending} data-testid="investigations-cluster-pending">
            {tr('investigations.filter.pending', 'Not applied yet: press Search or Enter.')}
          </span>
        </div>

        <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
          <Table data-testid="investigations-table">
            <TableHead ref={theadRef}>
              <tr>
                <Th>{tr('investigations.col.received', 'Received')}</Th>
                <Th>{tr('investigations.col.cluster', 'Cluster')}</Th>
                <Th>{tr('investigations.col.alert', 'Alert')}</Th>
                <Th>{tr('investigations.col.namespace', 'Namespace')}</Th>
                <Th>{tr('investigations.col.status', 'Status')}</Th>
                <Th align="right">{tr('investigations.col.repeats', 'Repeats')}</Th>
                <Th align="right">{tr('investigations.col.tokens', 'Tokens')}</Th>
                <Th align="right">{tr('investigations.col.duration', 'Duration')}</Th>
                <Th />
              </tr>
            </TableHead>
            <TableBody>
              {isLoading ? (
                <TableSkeletonRows columns={COLUMNS} label={tr('investigations.loading', 'Loading…')} />
              ) : rows.length === 0 ? (
                <TableEmptyRow colSpan={COLUMNS} resource="investigations" error={listError} onRetry={() => void refetch()} />
              ) : (
                rows.map((r, idx) => (
                  <tr key={r.id} ref={idx === 0 ? firstRowRef : undefined} data-testid={`investigation-row-${r.id}`}>
                    <td className="px-4 py-2 text-fg-neutral whitespace-nowrap" title={utcTitle(r.received_at)}>{formatWhen(r.received_at)}</td>
                    <td className="px-4 py-2 text-fg-neutral whitespace-nowrap">{r.cluster}</td>
                    <td className="px-4 py-2">
                      <span className="block max-w-[260px] truncate font-medium text-fg-neutral" title={r.alertname}>{r.alertname || '-'}</span>
                      <span className={`text-xs ${severityClass[r.severity] ?? 'text-fg-neutral-muted'}`}>{r.severity || '-'}</span>
                    </td>
                    <td className="px-4 py-2 font-mono text-xs text-fg-neutral whitespace-nowrap">{r.namespace || '-'}</td>
                    <td className="px-4 py-2">
                      <Badge tone={investigationTone[r.status]} title={statusTitle(r)}>
                        {tr(`investigations.status.${r.status}`, r.status)}
                      </Badge>
                    </td>
                    <td className="px-4 py-2 text-right text-fg-neutral">{r.repeat_count}</td>
                    <td className="px-4 py-2 text-right text-fg-neutral whitespace-nowrap">{r.total_tokens ?? '-'}</td>
                    <td className="px-4 py-2 text-right text-fg-neutral whitespace-nowrap">{duration(r.duration_ms)}</td>
                    <td className="px-4 py-2 text-right">
                      <ActionButton
                        size="xsmall"
                        onClick={() => open(r.id)}
                        disabled={r.status === 'queued' || r.status === 'running'}
                        data-testid={`investigation-open-${r.id}`}
                      >
                        <FileSearch className="w-3.5 h-3.5" /> {tr('investigations.open', 'Report')}
                      </ActionButton>
                    </td>
                  </tr>
                ))
              )}
            </TableBody>
            <TableFillerRows count={rowsPerPage - rows.length} columnCount={COLUMNS} cellClassName="py-2" />
          </Table>
        </div>

        <ListPager
          columnsId="admin/investigations"
          currentPage={shownPage}
          totalPages={view.pages}
          total={total}
          rowsPerPage={view.limit}
          onPageChange={(p) => setFirstRow((p - 1) * view.limit)}
          testId="investigations-pager"
        />
      </Card>

      {openId && <InvestigationReportModal id={openId} load={() => api.getInvestigation(openId)} onClose={() => open(null)} />}
    </PageShell>
  )
}
