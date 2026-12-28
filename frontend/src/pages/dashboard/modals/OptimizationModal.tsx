// Optimization modal — namespace picker, the deterministic table from
// /api/v1/cluster/optimization (requests/limits vs. usage, recommendation,
// flags) and, below it, the AI explanation stream with Stop / Copy. The
// table query and the streaming state are owned by the parent; the
// dropdown's outside-click detection is local to this component.

import { useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { AlertCircle, Check, Copy, MessageSquare, StopCircle, X, Zap } from '@/components/ui/icons'
import { Accordion } from '@/components/ui/Accordion'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Box } from '@/components/ui/Box'
import { Callout } from '@/components/ui/Callout'
import { FieldButton } from '@/components/ui/FieldButton'
import { LinkButton } from '@/components/ui/LinkButton'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { Menu, MenuItem } from '@/components/ui/Menu'
import { ResultSection } from '@/components/ui/ResultSection'
import { Table, TableBody, TableHead, Th } from '@/components/ui/Table'
import type { Tone } from '@/components/ui/badgeTone'
import { AIMarkdown } from '@/components/AIMarkdown'

import { Dialog } from '@/components/ui/Dialog'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { api } from '@/services/api'
import type { OptimizationResponse, OptimizationRow, ResizeResult } from '@/services/api/types'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { usePermission } from '@/hooks/usePermission'
import { useWritesRefusedIn } from '@/hooks/useCanCreate'
import { useAIContext } from '@/hooks/useAIContext'
import { classifyReadFailure, failureFields } from '@/utils/aiContext/readFailure'
import { optimizationRowTarget } from '@/utils/detailTargets'
import { aiEnabled } from '@/utils/features'
import { useConfirm } from '@/services/confirm'

import { formatBytes, formatMillicores, optimizationApply, optimizationResizeRequest, optimizationRowKey } from '../utils'
import { formatMoney } from '@/utils/money'

interface UsageInfo {
  completion_tokens?: number
}

interface MetaInfo {
  finish_reason?: string | null
  max_tokens?: number | null
}

interface Props {
  open: boolean
  onClose: () => void

  // Namespace picker
  namespace: string
  setNamespace: (ns: string) => void
  namespaces: string[]
  isLoadingNamespaces: boolean
  isDropdownOpen: boolean
  setIsDropdownOpen: (b: boolean) => void

  // Table
  table?: OptimizationResponse
  isTableLoading: boolean
  tableError?: string
  // the error behind tableError (its status tells a refusal from a failure)
  tableErrorSource?: unknown

  // Streaming state
  isStreaming: boolean
  copied: boolean
  copyFailed: boolean
  fullMarkdown: string
  observedMarkdown: string
  answerMarkdown: string
  answerMarkdownForStreaming: string
  answerContent: string
  streamError: string
  usage: UsageInfo | null
  meta: MetaInfo | null

  // Handlers
  onRun: () => void
  onStop: () => void
  onCopy: () => void
}

const FLAG_TONE: Record<string, Tone> = {
  cpu_under: 'critical',
  mem_under: 'critical',
  cpu_over: 'warning',
  mem_over: 'warning',
  no_cpu_request: 'informative',
  no_mem_request: 'informative',
  no_mem_limit: 'informative',
}

export function OptimizationModal({
  open,
  onClose,
  namespace,
  setNamespace,
  namespaces,
  isLoadingNamespaces,
  isDropdownOpen,
  setIsDropdownOpen,
  table,
  isTableLoading,
  tableError,
  tableErrorSource,
  isStreaming,
  copied,
  copyFailed,
  fullMarkdown,
  observedMarkdown,
  answerMarkdown,
  answerMarkdownForStreaming,
  answerContent,
  streamError,
  usage,
  meta,
  onRun,
  onStop,
  onCopy,
}: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const empty = tr('common.empty', '-')

  // "Apply without restart": the row's recommendation on the workload's running
  // pods through the pod resize subresource. Shown when the chart switch is on,
  // the server is 1.35+ and the user may edit pods.
  const { data: features } = useClusterFeatures()
  const { has } = usePermission()
  const confirm = useConfirm()
  const { open: openDetail } = useResourceDetail()
  const queryClient = useQueryClient()
  const canResize = !!features?.inPlaceResize?.enabled && !!features?.inPlaceResize?.serverSupports && has('resource.pod.edit')
  // The cluster has an OpenCost: the server priced each row's requests (cost.go).
  const priced = !!table?.pricing
  const rowKey = optimizationRowKey
  const [resizeResults, setResizeResults] = useState<Record<string, ResizeResult | { error: string }>>({})
  const resize = useMutation({
    mutationFn: (row: OptimizationRow) => api.resizeOptimization(row.namespace, optimizationResizeRequest(row)),
    onSuccess: (res, row) => {
      setResizeResults((m) => ({ ...m, [rowKey(row)]: res }))
      queryClient.invalidateQueries({ queryKey: ['cluster-optimization'] })
    },
    onError: (err: any, row) => {
      setResizeResults((m) => ({ ...m, [rowKey(row)]: { error: err?.response?.data?.detail ?? err?.response?.data?.error ?? err?.message ?? String(err) } }))
    },
  })
  const writesRefused = useWritesRefusedIn()
  const applyOf = (row: OptimizationRow) => optimizationApply(row, canResize && !writesRefused(row.namespace), table?.resize_kinds)
  const applyResize = async (row: OptimizationRow) => {
    const ok = await confirm({
      title: tr('dashboard.optimization.resize.title', 'Apply without restart'),
      message: tr('dashboard.optimization.resize.message', '{{workload}} · {{container}}: CPU {{cpu}}, memory {{mem}} on {{pods}} running pods, through the pod resize subresource.', {
        workload: `${row.kind}/${row.name}`,
        container: row.container,
        cpu: row.cpu_recommend_m != null ? formatMillicores(row.cpu_recommend_m) : '-',
        mem: row.mem_recommend_bytes != null ? formatBytes(row.mem_recommend_bytes) : '-',
        pods: row.pods,
      }),
      warning: tr('dashboard.optimization.resize.warning', 'The workload template is not changed: the next rollout restores its values. Containers whose resizePolicy restarts on this change are skipped, and the QoS class is kept.'),
      warningTone: 'caution',
      confirmLabel: tr('dashboard.optimization.resize.confirm', 'Apply'),
    })
    if (ok) resize.mutate(row)
  }
  const resizeResultText = (r: ResizeResult) => {
    const parts = [tr('dashboard.optimization.resize.result', '{{resized}}/{{total}} resized', { resized: r.resized, total: r.pods.length })]
    if (r.unconfirmed) parts.push(tr('dashboard.optimization.resize.unconfirmed', 'sent but not confirmed {{count}}', { count: r.unconfirmed }))
    if (r.pending) parts.push(tr('dashboard.optimization.resize.pending', 'pending {{count}}', { count: r.pending }))
    if (r.skipped) parts.push(tr('dashboard.optimization.resize.skipped', 'skipped {{count}}', { count: r.skipped }))
    if (r.failed) parts.push(tr('dashboard.optimization.resize.failed', 'failed {{count}}', { count: r.failed }))
    const reasons = Array.from(new Set(r.pods.filter((p) => p.result !== 'resized' && p.reason).map((p) => p.reason as string)))
    return reasons.length ? `${parts.join(' · ')} — ${reasons.join('; ')}` : parts.join(' · ')
  }

  const namespaceButton = useRef<HTMLButtonElement>(null)

  // the table did not come: the window says so with the reason (below), and so does the floating chat
  const tableRefused = !!tableErrorSource && classifyReadFailure(tableErrorSource).refused === true
  const tableHeadline = tableRefused
    ? tr('dashboard.optimization.tableRefused', 'You may not read the table.')
    : tr('dashboard.optimization.tableError', 'Could not load the table.')
  useAIContext(open && tableError && !(isTableLoading && !table) ? {
    source: 'OptimizationModal',
    summary: `resource optimization — ${tableHeadline.replace(/\.$/, '')}: ${tableError}`,
    data: tableErrorSource ? failureFields('', tableErrorSource) : { failed: { status: undefined, reason: tableError } },
  } : null, [open, tableError, tableErrorSource, tableHeadline, isTableLoading, table])

  useAIContext(open && table && !tableError ? {
    source: 'OptimizationModal',
    summary: `resource optimization — ${table.namespace} namespace, containers: ${table.rows.length} (observed ${table.window_hours}h, ${table.source})${table.store_refused ? "; the metrics store is not read until an admin fixes this cluster's registration" : ''}${table.store_failed ? `; the metrics store could not be read, so its history is not used: ${table.store_failed_reason}` : ''}${table.store_mixes_clusters ? "; the metrics store holds several clusters and this cluster has no cluster value, so the usage may be another cluster's and earlier Pods are not counted" : ''}${table.pricing_unread ? '; the OpenCost prices could not be read, so no amounts are given' : ''}`,
    data: {
      ...(table.store_refused ? { store_refused: true } : {}),
      ...(table.store_mixes_clusters ? { store_mixes_clusters: true } : {}),
      ...(table.pricing_unread ? { pricing_unread: true } : {}),
      ...(table.store_failed ? { store_failed: true, store_failed_reason: table.store_failed_reason } : {}),
      ...(table.source === 'prometheus' ? { usage_covers: table.store_mixes_clusters ? 'memory peak and CPU p95: the Pods running now only; earlier Pods are not counted' : 'memory peak: the running Pods and the same workload\'s earlier Pods in the window; CPU p95: the Pods running now only' } : {}),
      totals: table.totals,
      ...(table.pricing ? { currency: table.pricing.currency ?? 'USD' } : {}),
      ...(table.pricing?.currency && table.pricing.currency !== 'USD' ? { amounts: 'the *_usd fields are in this currency, not US dollars' } : {}),
      resize_kinds: table.resize_kinds,
      ...(table.rows.length > 30 ? { rows_given: 30, rows_total: table.rows.length } : {}),
      rows: table.rows.slice(0, 30).map((r) => ({
        kind: r.kind, api_version: r.api_version, name: r.name, container: r.container, pods: r.pods, flags: r.flags,
        apply: optimizationApply(r, canResize && !writesRefused(r.namespace), table.resize_kinds),
        cpu_request_m: r.cpu_request_m, cpu_usage_m: r.cpu_usage_m, cpu_recommend_m: r.cpu_recommend_m,
        mem_request_bytes: r.mem_request_bytes, mem_usage_bytes: r.mem_usage_bytes, mem_recommend_bytes: r.mem_recommend_bytes,
        saving_month_usd: r.saving_month_usd,
      })),
      ai_suggestion: answerContent ? answerContent.slice(0, 2000) : undefined,
      ...(answerContent && (answerContent.length > 2000 || isStreaming || meta?.finish_reason !== 'stop') ? { ai_suggestion_incomplete: true } : {}),
    },
  } : null, [open, table, tableError, answerContent, isStreaming, meta])

  // edge fade and chevron while the table is wider than the dialog
  const { bodyRef } = useAdaptiveTable({ recalculationKey: `${open}:${table?.rows.length ?? 0}` })

  if (!open) return null

  const reqLim = (req: number, lim: number, fmt: (v: number) => string) =>
    `${req ? fmt(req) : '-'} / ${lim ? fmt(lim) : '-'}`
  const flagLabel = (flag: string) => tr(`dashboard.optimization.flags.${flag}`, flag)
  const sourceLabel = (tbl: OptimizationResponse) =>
    tbl.source === 'prometheus' && tbl.store_mixes_clusters
      ? tr('dashboard.optimization.source.prometheusRunningOnly', 'Prometheus · last {{hours}}h · memory peak and CPU p95 of the Pods running now only; earlier Pods are not counted', { hours: tbl.window_hours })
      : tbl.source === 'prometheus'
      ? tr('dashboard.optimization.source.prometheus', 'Prometheus · last {{hours}}h · memory peak with each workload\'s earlier Pods counted, CPU p95 of the Pods running now only (less than that after a recent rollout, except for a StatefulSet)', { hours: tbl.window_hours })
      : tbl.source === 'metrics-server'
        ? tr('dashboard.optimization.source.metricsServer', 'metrics-server · one instant sample')
        : tbl.store_failed
          ? tr('dashboard.optimization.source.noneStoreFailed', 'No usage data (the metrics store could not be read, and metrics-server gave none)')
          : tbl.store_refused
          ? tr('dashboard.optimization.source.noneStoreRefused', 'No usage data (the metrics store is not read here, and metrics-server gave none)')
          : tr('dashboard.optimization.source.none', 'No usage data (no series for this namespace in Prometheus, or no Prometheus, and metrics-server gave none)')

  const renderRow = (row: OptimizationRow) => (
    <tr key={rowKey(row)} data-testid="optimization-row" className="border-t border-stroke-neutral-subtle/60">
      <td className="px-2 py-1.5 whitespace-nowrap">
        {/* the drawer opens over this window (the modal stack) */}
        <LinkButton tone="neutral" onClick={() => openDetail(optimizationRowTarget(row))} className="text-left" data-testid="optimization-open">
          <span className="text-fg-neutral-muted">{row.kind}/</span>
          <span className="text-fg-neutral font-medium">{row.name}</span>
        </LinkButton>
      </td>
      <td className="px-2 py-1.5 text-fg-neutral whitespace-nowrap">{row.container}</td>
      <td className="px-2 py-1.5 text-right text-fg-neutral">{row.pods}</td>
      <td className="px-2 py-1.5 text-right text-fg-neutral whitespace-nowrap">{reqLim(row.cpu_request_m, row.cpu_limit_m, formatMillicores)}</td>
      <td className="px-2 py-1.5 text-right text-fg-neutral">{row.cpu_usage_m != null ? formatMillicores(row.cpu_usage_m) : '-'}</td>
      <td className="px-2 py-1.5 text-right text-fg-neutral">{row.cpu_recommend_m != null ? formatMillicores(row.cpu_recommend_m) : '-'}</td>
      <td className="px-2 py-1.5 text-right text-fg-neutral whitespace-nowrap">{reqLim(row.mem_request_bytes, row.mem_limit_bytes, formatBytes)}</td>
      <td className="px-2 py-1.5 text-right text-fg-neutral">{row.mem_usage_bytes != null ? formatBytes(row.mem_usage_bytes) : '-'}</td>
      <td className="px-2 py-1.5 text-right text-fg-neutral">{row.mem_recommend_bytes != null ? formatBytes(row.mem_recommend_bytes) : '-'}</td>
      {priced && <td className="px-2 py-1.5 text-right text-fg-neutral whitespace-nowrap" data-testid="optimization-cost">{formatMoney(row.cost_month_usd, table?.pricing?.currency)}</td>}
      {priced && <td className="px-2 py-1.5 text-right text-fg-neutral whitespace-nowrap" data-testid="optimization-saving">{formatMoney(row.saving_month_usd, table?.pricing?.currency)}</td>}
      {canResize && (
        <td className="px-2 py-1.5 max-w-[260px]">
          {writesRefused(row.namespace) && optimizationApply(row, true, table?.resize_kinds) === 'apply' && (
            <p data-testid="optimization-resize-guarded" className="text-t1 text-fg-neutral-muted break-words">
              {tr('dashboard.optimization.resize.guarded', 'Kubeast guards this namespace: this cannot be applied here.')}
            </p>
          )}
          {applyOf(row) === 'kind' && (
            <p data-testid="optimization-resize-kind" className="text-t1 text-fg-neutral-muted break-words">
              {tr('dashboard.optimization.resize.kindRefused', 'Not available for {{kind}}: only {{kinds}} can be applied here.', { kind: row.kind, kinds: (table?.resize_kinds ?? []).join(', ') })}
            </p>
          )}
          {applyOf(row) === 'apply' && (
            <ActionButton
              size="xsmall"
              onClick={() => applyResize(row)}
              disabled={resize.isPending}
              loading={resize.isPending && !!resize.variables && rowKey(resize.variables) === rowKey(row)}
              prefixIcon={<Zap className="h-3 w-3" />}
              data-testid="optimization-resize"
              title={tr('dashboard.optimization.resize.title', 'Apply without restart')}
            >
              {resize.isPending && resize.variables && rowKey(resize.variables) === rowKey(row)
                ? tr('dashboard.optimization.resize.applying', 'Applying…')
                : tr('dashboard.optimization.resize.button', 'Apply')}
            </ActionButton>
          )}
          {resizeResults[rowKey(row)] && (
            <p
              data-testid="optimization-resize-result"
              className={`mt-1 text-t1 break-words ${'error' in resizeResults[rowKey(row)] ? 'text-fg-critical-contrast' : 'text-fg-neutral'}`}
            >
              {'error' in resizeResults[rowKey(row)]
                ? tr('dashboard.optimization.resize.error', 'Not applied: {{error}}', { error: (resizeResults[rowKey(row)] as { error: string }).error })
                : resizeResultText(resizeResults[rowKey(row)] as ResizeResult)}
            </p>
          )}
        </td>
      )}
      <td className="px-2 py-1.5">
        {/* the table is as wide as its content (w-max): a bounded box lets the badges wrap instead of running off */}
        <div className="flex flex-wrap gap-1 max-w-[220px]">
          {row.flags.length === 0 ? (
            <span className="text-fg-neutral-subtle">-</span>
          ) : (
            row.flags.map((flag) => (
              <Badge key={flag} tone={FLAG_TONE[flag] ?? 'informative'} title={flag}>{flagLabel(flag)}</Badge>
            ))
          )}
        </div>
      </td>
    </tr>
  )

  return (
    <Dialog
      size="full"
      fill={85}
      keepChat
      footer={null}
      onClose={onClose}
      title={tr('dashboard.optimization.title', 'Optimization suggestions')}
      subtitle={tr(
        'dashboard.optimization.subtitle',
        'Requests and limits of each workload container against its usage; recommendation = CPU 95th percentile, memory peak + 15%.',
      )}
    >
      <div className="-mx-6 -mb-6 flex min-h-0 flex-1 flex-col">
        <div className="px-6 pb-5 border-b border-stroke-neutral-muted shrink-0">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <FieldButton
                ref={namespaceButton}
                open={isDropdownOpen}
                onClick={() => setIsDropdownOpen(!isDropdownOpen)}
                className="w-[240px] max-w-full"
                title={tr('dashboard.optimization.selectNamespaceTitle', 'Select namespace')}
                disabled={isLoadingNamespaces}
                value={namespace || (isLoadingNamespaces
                  ? tr('dashboard.loading', 'Loading data…')
                  : tr('dashboard.optimization.selectNamespace', 'Select namespace'))}
              />
              {isDropdownOpen && (
                <Menu
                  aria-label={tr('dashboard.optimization.selectNamespaceTitle', 'Select namespace')}
                  anchorRef={namespaceButton}
                  onClose={() => setIsDropdownOpen(false)}
                  className="w-[240px] max-h-[340px]"
                >
                  {namespaces.length === 0 ? (
                    <MenuItem disabled>{tr('dashboard.optimization.noNamespaces', 'No namespaces to display.')}</MenuItem>
                  ) : (
                    namespaces.map((ns) => (
                      <MenuItem key={ns} checked={namespace === ns} onSelect={() => setNamespace(ns)}>
                        {ns}
                      </MenuItem>
                    ))
                  )}
                </Menu>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <ActionButton
                variant="brandSolid"
                size="xsmall"
                onClick={onRun}
                disabled={!namespace || isStreaming || !table}
                loading={isStreaming}
                prefixIcon={<MessageSquare className="h-4 w-4" />}
                title={tr('dashboard.optimization.runTitle', 'Ask the AI to explain this table')}
              >
                {isStreaming
                  ? tr('dashboard.optimization.running', 'Explaining…')
                  : tr('dashboard.optimization.run', 'Explain with AI')}
              </ActionButton>

              {isStreaming && (
                <ActionButton
                  size="xsmall"
                  onClick={onStop}
                  prefixIcon={<StopCircle className="h-4 w-4" />}
                  title={tr('dashboard.optimization.stopTitle', 'Stop')}
                >
                  {tr('dashboard.optimization.stop', 'Stop')}
                </ActionButton>
              )}

              <ActionButton
                size="xsmall"
                onClick={onCopy}
                disabled={!fullMarkdown}
                prefixIcon={copied ? <Check className="h-4 w-4" /> : copyFailed ? <X className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                title={copyFailed
                  ? t('common.copyFailed', { defaultValue: 'Not copied: the browser did not take it. Select the text and copy it yourself.' })
                  : tr('dashboard.optimization.copyTitle', 'Copy result')}
                data-testid="optimization-copy"
              >
                {copied
                  ? tr('dashboard.optimization.copied', 'Copied')
                  : copyFailed
                    ? t('common.notCopied', { defaultValue: 'Not copied' })
                    : tr('dashboard.optimization.copy', 'Copy')}
              </ActionButton>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Badge tone="informative">
              {tr('dashboard.optimization.namespaceBadge', 'Namespace {{namespace}}', {
                namespace: namespace || empty,
              })}
            </Badge>
            {table && (
              <Badge tone={table.source === 'none' ? 'warning' : 'informative'} data-testid="optimization-source" wrap>
                {sourceLabel(table)}
              </Badge>
            )}
            {table?.store_refused && (
              <span className="text-xs text-fg-neutral-muted" data-testid="optimization-store-refused">
                {tr('dashboard.storage.usageBlocked', "This metrics store is not read here until an admin fixes this cluster's registration (Admin → Clusters → Check says what to fix).")}
              </span>
            )}
            {table?.store_mixes_clusters && (
              <span className="text-xs text-fg-warning-contrast" data-testid="optimization-store-mixed">
                {tr('dashboard.optimization.storeMixed', "The metrics store holds several clusters and this cluster has no cluster value, so the usage may be another cluster's and earlier Pods are not counted. Set it in Admin → Clusters.")}
              </span>
            )}
            {table?.store_failed && (
              <span className="text-xs text-fg-warning-contrast" data-testid="optimization-store-failed">
                {tr('dashboard.optimization.storeFailed', 'The metrics store could not be read, so its history is not used here: {{reason}}', { reason: table.store_failed_reason })}
              </span>
            )}
            {table && table.source !== 'none' && table.rows.length > 0 && (
              <span className="text-xs text-fg-neutral" data-testid="optimization-totals">
                {tr('dashboard.optimization.totals', 'Requests {{cpuReq}} CPU · {{memReq}} memory → recommended {{cpuRec}} · {{memRec}}', {
                  cpuReq: formatMillicores(table.totals.cpu_request_m),
                  memReq: formatBytes(table.totals.mem_request_bytes),
                  cpuRec: formatMillicores(table.totals.cpu_recommend_m),
                  memRec: formatBytes(table.totals.mem_recommend_bytes),
                })}
                {table.totals.unmeasured_rows > 0 && (
                  <> {tr('dashboard.optimization.totalsUnmeasured', '({{count}} rows without usage kept at their requests)', {
                    count: table.totals.unmeasured_rows,
                  })}</>
                )}
                {priced && table.totals.cost_month_usd != null && (
                  <> {tr('dashboard.optimization.totalsCost', '→ requests cost {{cost}}/mo, the recommendation saves {{saving}}/mo', {
                    cost: formatMoney(table.totals.cost_month_usd, table.pricing?.currency),
                    saving: formatMoney(table.totals.saving_month_usd ?? 0, table.pricing?.currency),
                  })}</>
                )}
              </span>
            )}
            {table?.pricing_unread && (
              <Badge tone="warning" data-testid="optimization-pricing-unread">
                {tr('dashboard.optimization.pricingUnread', 'OpenCost prices could not be read: no cost shown')}
              </Badge>
            )}
            {table?.pricing && (
              <Badge data-testid="optimization-pricing">
                {tr('dashboard.optimization.pricing', 'OpenCost prices · CPU {{cpu}}/core-h · memory {{ram}}/GiB-h · requests × 730 h', {
                  cpu: formatMoney(table.pricing.cpu_core_hour_usd, table.pricing.currency),
                  ram: formatMoney(table.pricing.ram_byte_hour_usd * 1024 ** 3, table.pricing.currency),
                })}
              </Badge>
            )}
            {!!usage && (
              <Badge tone="informative">
                {tr('dashboard.optimization.tokensBadge', 'Tokens {{used}}{{max}}', {
                  used: usage.completion_tokens,
                  max: meta?.max_tokens ? `/${meta.max_tokens}` : '',
                })}
              </Badge>
            )}
            {!!meta?.finish_reason && meta.finish_reason !== 'stop' && (
              <span className={`text-xs ${meta.finish_reason === 'length' ? 'text-fg-warning-contrast' : 'text-fg-warning-strong'}`}>
                {tr(
                  'dashboard.optimization.finishReason',
                  'The response did not end with stop and may be truncated ({{reason}})',
                  { reason: meta.finish_reason },
                )}
              </span>
            )}
            {!!streamError && (
              <span className="text-xs text-fg-critical-contrast wrap-break-word" data-testid="optimization-stream-error">
                {tr('dashboard.optimization.streamError', 'Stream error')}: {streamError}
              </span>
            )}
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 space-y-4 text-sm">
          <Box padding="none">
          <div ref={bodyRef} className="overflow-x-auto">
            {isTableLoading && !table ? (
              <LoadingSection size={24} label={tr('dashboard.optimization.tableLoading', 'Computing the table…')} className="flex-row py-5" />
            ) : tableError ? (
              <Callout tone="critical" icon={<AlertCircle />} title={tableHeadline} data-testid={tableRefused ? 'optimization-table-refused' : 'optimization-table-error'}>
                <p className="wrap-break-word">{tableError}</p>
              </Callout>
            ) : !table ? (
              <ResultSection size="small" className="py-10" title={tr('dashboard.optimization.selectPrompt', 'Select a namespace to load its table.')} />
            ) : table.rows.length === 0 ? (
              <ResultSection size="small" className="py-10" data-testid="optimization-table-empty" title={tr('dashboard.optimization.tableEmpty', 'No running pods in this namespace.')} />
            ) : (
              <Table size="dense" className="min-w-full w-max!" data-testid="optimization-table">
                <TableHead>
                  <tr>
                    <Th className="font-medium">{tr('dashboard.optimization.table.workload', 'Workload')}</Th>
                    <Th className="font-medium">{tr('dashboard.optimization.table.container', 'Container')}</Th>
                    <Th align="right" className="font-medium">{tr('dashboard.optimization.table.pods', 'Pods')}</Th>
                    <Th align="right" className="font-medium">{tr('dashboard.optimization.table.cpuReqLim', 'CPU req / lim')}</Th>
                    <Th align="right" className="font-medium">{tr('dashboard.optimization.table.cpuUsage', 'CPU usage')}</Th>
                    <Th align="right" className="font-medium">{tr('dashboard.optimization.table.cpuRecommend', 'CPU rec.')}</Th>
                    <Th align="right" className="font-medium">{tr('dashboard.optimization.table.memReqLim', 'Mem req / lim')}</Th>
                    <Th align="right" className="font-medium">{tr('dashboard.optimization.table.memUsage', 'Mem usage')}</Th>
                    <Th align="right" className="font-medium">{tr('dashboard.optimization.table.memRecommend', 'Mem rec.')}</Th>
                    {priced && <Th align="right" className="font-medium">{tr('dashboard.optimization.table.costMonth', 'Cost / mo')}</Th>}
                    {priced && <Th align="right" className="font-medium">{tr('dashboard.optimization.table.savingMonth', 'Saving / mo')}</Th>}
                    {canResize && <Th className="font-medium">{tr('dashboard.optimization.resize.column', 'Apply')}</Th>}
                    <Th className="font-medium">{tr('dashboard.optimization.table.flags', 'Flags')}</Th>
                  </tr>
                </TableHead>
                <TableBody divided={false}>{table.rows.map(renderRow)}</TableBody>
              </Table>
            )}
          </div>
          </Box>

          {isStreaming && !fullMarkdown ? (
            <Box padding="none">
              <LoadingSection
                className="py-10"
                label={
                  <>
                    <span className="block">{tr('dashboard.optimization.generating', 'Asking the model to explain the table…')}</span>
                    <span className="mt-1 block text-xs">{tr('dashboard.optimization.modelLatency', 'Model calls can take up to ~1 minute.')}</span>
                  </>
                }
              />
            </Box>
          ) : streamError && !fullMarkdown ? (
            <Callout
              tone="critical"
              icon={<AlertCircle />}
              title={tr('dashboard.optimization.failed', 'Could not write the explanation. Try again.')}
              action={
                <ActionButton size="xsmall" onClick={onRun}>
                  {tr('dashboard.optimization.retry', 'Retry')}
                </ActionButton>
              }
            >
              <p className="wrap-break-word">{streamError}</p>
            </Callout>
          ) : !fullMarkdown ? (
            <p className="text-center text-xs text-fg-neutral-subtle py-2">
              {tr('dashboard.optimization.promptNote', '“Explain with AI” sends this table to the model and asks why the numbers look like this and what to change first; the numbers stay as they are.')}
            </p>
          ) : (
            <>
              {!!observedMarkdown && (
                <Accordion title={tr('dashboard.optimization.observedData', 'Table as sent to the model')}>
                  <div className="prose prose-invert prose-sm max-w-none leading-snug overflow-x-auto [&_table]:min-w-full [&_table]:w-max [&_table]:text-xs [&_th]:px-2 [&_td]:px-2 [&_th]:py-1 [&_td]:py-1 [&_pre]:text-xs">
                    <AIMarkdown>{observedMarkdown}</AIMarkdown>
                  </div>
                </Accordion>
              )}

              {aiEnabled(features) && <div className="border-t border-stroke-neutral-muted pt-3" data-testid="optimization-ai">
                {isStreaming ? (
                  <div className="prose prose-invert prose-sm max-w-none leading-snug overflow-x-auto [&_table]:min-w-full [&_table]:w-max [&_table]:text-xs [&_th]:px-2 [&_td]:px-2 [&_th]:py-1 [&_td]:py-1 [&_pre]:text-xs">
                    <AIMarkdown>{answerMarkdownForStreaming}</AIMarkdown>
                    {!answerContent && (
                      <p className="text-t1 text-fg-neutral-subtle">
                        {tr('dashboard.optimization.writing', 'AI is writing…')}
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="prose prose-invert prose-sm max-w-none leading-snug overflow-x-auto [&_table]:min-w-full [&_table]:w-max [&_table]:text-xs [&_th]:px-2 [&_td]:px-2 [&_th]:py-1 [&_td]:py-1 [&_pre]:text-xs">
                    <AIMarkdown>{answerMarkdown}</AIMarkdown>
                  </div>
                )}
              </div>}
            </>
          )}
        </div>
      </div>
    </Dialog>
  )
}
