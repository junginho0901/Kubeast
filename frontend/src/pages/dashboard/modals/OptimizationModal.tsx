// Optimization modal — namespace picker, the deterministic table from
// /api/v1/cluster/optimization (requests/limits vs. usage, recommendation,
// flags) and, below it, the AI explanation stream with Stop / Copy. The
// table query and the streaming state are owned by the parent; the
// dropdown's outside-click detection is local to this component.

import { useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import {
  AlertCircle,
  Check,
  CheckCircle,
  ChevronDown,
  Copy,
  RefreshCw,
  MessageSquare,
  StopCircle,
  X,
  Zap,
} from 'lucide-react'
import { AIMarkdown } from '@/components/AIMarkdown'

import { ModalOverlay } from '@/components/ModalOverlay'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { api } from '@/services/api'
import type { OptimizationResponse, OptimizationRow, ResizeResult } from '@/services/api/types'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { usePermission } from '@/hooks/usePermission'
import { useWritesRefusedIn } from '@/hooks/useCanCreate'
import { useAIContext } from '@/hooks/useAIContext'
import { classifyReadFailure, failureFields } from '@/utils/aiContext/readFailure'
import { optimizationRowTarget } from '@/utils/detailTargets'
import { aiEnabled } from '@/utils/features'
import { useConfirm } from '@/services/confirm'

import { formatBytes, formatMillicores, optimizationApply, optimizationResizeRequest, optimizationRowKey } from '../utils'
import { formatMoney } from '@/utils/money'
import { useDismiss } from '@/hooks/useDismiss'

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

const FLAG_BADGE: Record<string, string> = {
  cpu_under: 'badge-error',
  mem_under: 'badge-error',
  cpu_over: 'badge-warning',
  mem_over: 'badge-warning',
  no_cpu_request: 'badge-info',
  no_mem_request: 'badge-info',
  no_mem_limit: 'badge-info',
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
      confirmLabel: tr('dashboard.optimization.resize.confirm', 'Apply'),
    })
    if (ok) resize.mutate(row)
  }
  const resizeResultText = (r: ResizeResult) => {
    const parts = [tr('dashboard.optimization.resize.result', '{{resized}}/{{total}} resized', { resized: r.resized, total: r.pods.length })]
    if (r.pending) parts.push(tr('dashboard.optimization.resize.pending', 'pending {{count}}', { count: r.pending }))
    if (r.skipped) parts.push(tr('dashboard.optimization.resize.skipped', 'skipped {{count}}', { count: r.skipped }))
    if (r.failed) parts.push(tr('dashboard.optimization.resize.failed', 'failed {{count}}', { count: r.failed }))
    const reasons = Array.from(new Set(r.pods.filter((p) => p.result !== 'resized' && p.reason).map((p) => p.reason as string)))
    return reasons.length ? `${parts.join(' · ')} — ${reasons.join('; ')}` : parts.join(' · ')
  }

  // Outside-click → close namespace dropdown.
  const dropdownRef = useRef<HTMLDivElement>(null)
  useDismiss(isDropdownOpen, dropdownRef, setIsDropdownOpen)

  // the table did not come: the window says so with the reason (below), and so does the floating chat
  const tableRefused = !!tableErrorSource && classifyReadFailure(tableErrorSource).refused === true
  const tableHeadline = tableRefused
    ? tr('dashboard.optimization.tableRefused', 'You may not read the table')
    : tr('dashboard.optimization.tableError', 'Failed to load the table')
  useAIContext(open && tableError && !(isTableLoading && !table) ? {
    source: 'OptimizationModal',
    summary: `resource optimization — ${tableHeadline}: ${tableError}`,
    data: tableErrorSource ? failureFields('', tableErrorSource) : { failed: { status: undefined, reason: tableError } },
  } : null, [open, tableError, tableErrorSource, tableHeadline, isTableLoading, table])

  useAIContext(open && table && !tableError ? {
    source: 'OptimizationModal',
    summary: `resource optimization — ${table.namespace} namespace, containers: ${table.rows.length} (observed ${table.window_hours}h, ${table.source})${table.store_refused ? "; the metrics store is not read until an admin fixes this cluster's registration" : ''}`,
    data: {
      ...(table.store_refused ? { store_refused: true } : {}),
      totals: table.totals,
      resize_kinds: table.resize_kinds,
      rows: table.rows.slice(0, 30).map((r) => ({
        kind: r.kind, api_version: r.api_version, name: r.name, container: r.container, pods: r.pods, flags: r.flags,
        apply: optimizationApply(r, canResize && !writesRefused(r.namespace), table.resize_kinds),
        cpu_request_m: r.cpu_request_m, cpu_usage_m: r.cpu_usage_m, cpu_recommend_m: r.cpu_recommend_m,
        mem_request_bytes: r.mem_request_bytes, mem_usage_bytes: r.mem_usage_bytes, mem_recommend_bytes: r.mem_recommend_bytes,
        saving_month_usd: r.saving_month_usd,
      })),
      ai_suggestion: answerContent ? answerContent.slice(0, 2000) : undefined,
    },
  } : null, [open, table, tableError, answerContent])

  if (!open) return null

  const reqLim = (req: number, lim: number, fmt: (v: number) => string) =>
    `${req ? fmt(req) : '-'} / ${lim ? fmt(lim) : '-'}`
  const flagLabel = (flag: string) => tr(`dashboard.optimization.flags.${flag}`, flag)
  const sourceLabel = (tbl: OptimizationResponse) =>
    tbl.source === 'prometheus'
      ? tr('dashboard.optimization.source.prometheus', 'Prometheus · last {{hours}}h (CPU p95, memory peak)', { hours: tbl.window_hours })
      : tbl.source === 'metrics-server'
        ? tr('dashboard.optimization.source.metricsServer', 'metrics-server · one instant sample')
        : tr('dashboard.optimization.source.none', 'No usage data (no Prometheus or metrics-server in this cluster)')

  const renderRow = (row: OptimizationRow) => (
    <tr key={rowKey(row)} data-testid="optimization-row" className="border-t border-slate-700/60">
      <td className="px-2 py-1.5 whitespace-nowrap">
        {/* the drawer opens over this window (the modal stack) */}
        <button type="button" onClick={() => openDetail(optimizationRowTarget(row))} className="text-left hover:underline" data-testid="optimization-open">
          <span className="text-slate-400">{row.kind}/</span>
          <span className="text-slate-100 font-medium">{row.name}</span>
        </button>
      </td>
      <td className="px-2 py-1.5 text-slate-300 whitespace-nowrap">{row.container}</td>
      <td className="px-2 py-1.5 text-right text-slate-300">{row.pods}</td>
      <td className="px-2 py-1.5 text-right text-slate-300 whitespace-nowrap">{reqLim(row.cpu_request_m, row.cpu_limit_m, formatMillicores)}</td>
      <td className="px-2 py-1.5 text-right text-slate-300">{row.cpu_usage_m != null ? formatMillicores(row.cpu_usage_m) : '-'}</td>
      <td className="px-2 py-1.5 text-right text-slate-100">{row.cpu_recommend_m != null ? formatMillicores(row.cpu_recommend_m) : '-'}</td>
      <td className="px-2 py-1.5 text-right text-slate-300 whitespace-nowrap">{reqLim(row.mem_request_bytes, row.mem_limit_bytes, formatBytes)}</td>
      <td className="px-2 py-1.5 text-right text-slate-300">{row.mem_usage_bytes != null ? formatBytes(row.mem_usage_bytes) : '-'}</td>
      <td className="px-2 py-1.5 text-right text-slate-100">{row.mem_recommend_bytes != null ? formatBytes(row.mem_recommend_bytes) : '-'}</td>
      {priced && <td className="px-2 py-1.5 text-right text-slate-300 whitespace-nowrap" data-testid="optimization-cost">{formatMoney(row.cost_month_usd)}</td>}
      {priced && <td className="px-2 py-1.5 text-right text-slate-100 whitespace-nowrap" data-testid="optimization-saving">{formatMoney(row.saving_month_usd)}</td>}
      {canResize && (
        <td className="px-2 py-1.5 max-w-[260px]">
          {writesRefused(row.namespace) && optimizationApply(row, true, table?.resize_kinds) === 'apply' && (
            <p data-testid="optimization-resize-guarded" className="text-[11px] text-slate-400 break-words">
              {tr('dashboard.optimization.resize.guarded', 'Kubeast guards this namespace: this cannot be applied here.')}
            </p>
          )}
          {applyOf(row) === 'kind' && (
            <p data-testid="optimization-resize-kind" className="text-[11px] text-slate-400 break-words">
              {tr('dashboard.optimization.resize.kindRefused', 'Not available for {{kind}}: only {{kinds}} can be applied here.', { kind: row.kind, kinds: (table?.resize_kinds ?? []).join(', ') })}
            </p>
          )}
          {applyOf(row) === 'apply' && (
            <button
              type="button"
              onClick={() => applyResize(row)}
              disabled={resize.isPending}
              data-testid="optimization-resize"
              className="h-7 px-2 rounded-sm bg-slate-700 hover:bg-slate-600 disabled:opacity-50 disabled:cursor-not-allowed text-[11px] text-ink inline-flex items-center gap-1 whitespace-nowrap"
              title={tr('dashboard.optimization.resize.title', 'Apply without restart')}
            >
              <Zap className="w-3 h-3" />
              {resize.isPending && resize.variables && rowKey(resize.variables) === rowKey(row)
                ? tr('dashboard.optimization.resize.applying', 'Applying...')
                : tr('dashboard.optimization.resize.button', 'Apply')}
            </button>
          )}
          {resizeResults[rowKey(row)] && (
            <p
              data-testid="optimization-resize-result"
              className={`mt-1 text-[11px] break-words ${'error' in resizeResults[rowKey(row)] ? 'text-red-300' : 'text-slate-300'}`}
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
            <span className="text-slate-500">-</span>
          ) : (
            row.flags.map((flag) => (
              <span key={flag} className={`badge ${FLAG_BADGE[flag] ?? 'badge-info'}`} title={flag}>{flagLabel(flag)}</span>
            ))
          )}
        </div>
      </td>
    </tr>
  )

  return (
    <ModalOverlay onClose={onClose}>
      <div
        className="bg-slate-800 rounded-xl border border-hairline shadow-xl max-w-[98vw] w-full h-[85vh] overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-5 border-b border-hairline shrink-0">
          <div className="flex items-start justify-between gap-3 mb-4">
            <div>
              <h2 className="text-lg font-semibold text-ink">
                {tr('dashboard.optimization.title', 'Optimization suggestions')}
              </h2>
              <p className="text-xs text-slate-400">
                {tr(
                  'dashboard.optimization.subtitle',
                  'Requests and limits of each workload container against its usage; recommendation = CPU 95th percentile, memory peak + 15%.',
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

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative" ref={dropdownRef}>
              <button
                onClick={() => setIsDropdownOpen(!isDropdownOpen)}
                aria-expanded={isDropdownOpen}
                className="h-10 px-4 bg-slate-900 hover:bg-slate-700 text-ink rounded-lg border border-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 focus:border-primary-500 transition-colors flex items-center gap-2 w-[240px] max-w-full justify-between disabled:opacity-60 disabled:cursor-not-allowed"
                title={tr('dashboard.optimization.selectNamespaceTitle', 'Select namespace')}
                disabled={isLoadingNamespaces}
              >
                <span className="text-xs font-medium truncate">
                  {namespace || (isLoadingNamespaces
                    ? tr('dashboard.loading', 'Loading...')
                    : tr('dashboard.optimization.selectNamespace', 'Select namespace'))}
                </span>
                <ChevronDown
                  className={`w-4 h-4 text-slate-400 transition-transform motion-reduce:transition-none ${isDropdownOpen ? 'rotate-180' : ''}`}
                />
              </button>

              {isDropdownOpen && (
                <div className="absolute top-full left-0 mt-2 w-full bg-slate-700 border border-slate-600 rounded-lg shadow-xl z-50 max-h-[340px] overflow-y-auto">
                  {namespaces.length === 0 ? (
                    <div className="px-4 py-3 text-sm text-slate-200">
                      {tr('dashboard.optimization.noNamespaces', 'No namespaces to display')}
                    </div>
                  ) : (
                    namespaces.map((ns) => (
                      <button
                        key={ns}
                        onClick={() => {
                          setNamespace(ns)
                          setIsDropdownOpen(false)
                        }}
                        className="w-full px-4 py-2.5 text-left text-sm text-ink hover:bg-slate-600 transition-colors flex items-center gap-2 first:rounded-t-lg last:rounded-b-lg"
                      >
                        {namespace === ns && (
                          <CheckCircle className="w-4 h-4 text-primary-400 shrink-0" />
                        )}
                        <span className={namespace === ns ? 'font-medium' : ''}>{ns}</span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <button
                onClick={onRun}
                disabled={!namespace || isStreaming || !table}
                className="h-9 px-3 rounded-lg text-xs font-medium transition-colors bg-primary-600 hover:bg-primary-700 text-white disabled:bg-slate-700 disabled:text-slate-400 disabled:cursor-not-allowed flex items-center gap-2"
                title={tr('dashboard.optimization.runTitle', 'Ask the AI to explain this table')}
              >
                {isStreaming ? <RefreshCw className="w-4 h-4 animate-spin" /> : <MessageSquare className="w-4 h-4" />}
                {isStreaming
                  ? tr('dashboard.optimization.running', 'Explaining...')
                  : tr('dashboard.optimization.run', 'Explain with AI')}
              </button>

              {isStreaming && (
                <button
                  onClick={onStop}
                  className="h-10 px-4 rounded-lg text-sm font-medium transition-colors bg-slate-700 hover:bg-slate-600 text-slate-200 flex items-center gap-2"
                  title={tr('dashboard.optimization.stopTitle', 'Stop')}
                >
                  <StopCircle className="w-4 h-4" />
                  {tr('dashboard.optimization.stop', 'Stop')}
                </button>
              )}

              <button
                onClick={onCopy}
                disabled={!fullMarkdown}
                className={`h-9 px-3 rounded-lg text-xs font-medium transition-colors bg-slate-700 hover:bg-slate-600 disabled:opacity-60 disabled:cursor-not-allowed flex items-center gap-2 ${
                  copied ? 'text-emerald-300' : copyFailed ? 'text-red-400' : 'text-slate-200'
                }`}
                title={copyFailed
                  ? t('common.copyFailed', { defaultValue: 'Not copied: the browser did not take it. Select the text and copy it yourself.' })
                  : tr('dashboard.optimization.copyTitle', 'Copy result')}
                data-testid="optimization-copy"
              >
                {copied ? <Check className="w-4 h-4" /> : copyFailed ? <X className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                {copied
                  ? tr('dashboard.optimization.copied', 'Copied')
                  : copyFailed
                    ? t('common.notCopied', { defaultValue: 'Not copied' })
                    : tr('dashboard.optimization.copy', 'Copy')}
              </button>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="badge badge-info">
              {tr('dashboard.optimization.namespaceBadge', 'Namespace {{namespace}}', {
                namespace: namespace || empty,
              })}
            </span>
            {table && (
              <span className={`badge ${table.source === 'none' ? 'badge-warning' : 'badge-info'}`} data-testid="optimization-source">
                {sourceLabel(table)}
              </span>
            )}
            {table?.store_refused && (
              <span className="text-xs text-slate-300" data-testid="optimization-store-refused">
                {tr('dashboard.storage.usageBlocked', "This metrics store is not read here until an admin fixes this cluster's registration (Admin → Clusters → Check says what to fix).")}
              </span>
            )}
            {table && table.source !== 'none' && table.rows.length > 0 && (
              <span className="text-xs text-slate-300" data-testid="optimization-totals">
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
                    cost: formatMoney(table.totals.cost_month_usd),
                    saving: formatMoney(table.totals.saving_month_usd ?? 0),
                  })}</>
                )}
              </span>
            )}
            {table?.pricing && (
              <span className="badge badge-neutral" data-testid="optimization-pricing">
                {tr('dashboard.optimization.pricing', 'OpenCost prices · CPU {{cpu}}/core-h · memory {{ram}}/GiB-h · requests × 730 h', {
                  cpu: formatMoney(table.pricing.cpu_core_hour_usd),
                  ram: formatMoney(table.pricing.ram_byte_hour_usd * 1024 ** 3),
                })}
              </span>
            )}
            {!!usage && (
              <span className="badge badge-info">
                {tr('dashboard.optimization.tokensBadge', 'Tokens {{used}}{{max}}', {
                  used: usage.completion_tokens,
                  max: meta?.max_tokens ? `/${meta.max_tokens}` : '',
                })}
              </span>
            )}
            {!!meta?.finish_reason && meta.finish_reason !== 'stop' && (
              <span className={`text-xs ${meta.finish_reason === 'length' ? 'text-yellow-300' : 'text-yellow-200'}`}>
                {tr(
                  'dashboard.optimization.finishReason',
                  'The response did not end with stop and may be truncated ({{reason}})',
                  { reason: meta.finish_reason },
                )}
              </span>
            )}
            {!!streamError && (
              <span className="text-xs text-red-300 wrap-break-word" data-testid="optimization-stream-error">
                {tr('dashboard.optimization.streamError', 'Stream error')}: {streamError}
              </span>
            )}
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4 text-sm">
          <div className="rounded-lg border border-slate-700 bg-slate-900/20 overflow-x-auto">
            {isTableLoading && !table ? (
              <div className="flex items-center justify-center gap-2 py-10 text-slate-400">
                <RefreshCw className="w-5 h-5 text-primary-400 animate-spin" />
                {tr('dashboard.optimization.tableLoading', 'Computing the table...')}
              </div>
            ) : tableError ? (
              <div className="flex items-start gap-3 p-4" data-testid={tableRefused ? 'optimization-table-refused' : 'optimization-table-error'}>
                <AlertCircle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-100">{tableHeadline}</p>
                  <p className="text-xs text-slate-400 mt-1 wrap-break-word">{tableError}</p>
                </div>
              </div>
            ) : !table ? (
              <p className="py-10 text-center text-slate-400">{tr('dashboard.optimization.selectPrompt', 'Select a namespace to load its table.')}</p>
            ) : table.rows.length === 0 ? (
              <p className="py-10 text-center text-slate-400" data-testid="optimization-table-empty">
                {tr('dashboard.optimization.tableEmpty', 'No running pods in this namespace')}
              </p>
            ) : (
              <table className="min-w-full w-max text-xs" data-testid="optimization-table">
                <thead className="text-slate-400">
                  <tr>
                    <th className="px-2 py-2 text-left font-medium">{tr('dashboard.optimization.table.workload', 'Workload')}</th>
                    <th className="px-2 py-2 text-left font-medium">{tr('dashboard.optimization.table.container', 'Container')}</th>
                    <th className="px-2 py-2 text-right font-medium">{tr('dashboard.optimization.table.pods', 'Pods')}</th>
                    <th className="px-2 py-2 text-right font-medium">{tr('dashboard.optimization.table.cpuReqLim', 'CPU req / lim')}</th>
                    <th className="px-2 py-2 text-right font-medium">{tr('dashboard.optimization.table.cpuUsage', 'CPU usage')}</th>
                    <th className="px-2 py-2 text-right font-medium">{tr('dashboard.optimization.table.cpuRecommend', 'CPU rec.')}</th>
                    <th className="px-2 py-2 text-right font-medium">{tr('dashboard.optimization.table.memReqLim', 'Mem req / lim')}</th>
                    <th className="px-2 py-2 text-right font-medium">{tr('dashboard.optimization.table.memUsage', 'Mem usage')}</th>
                    <th className="px-2 py-2 text-right font-medium">{tr('dashboard.optimization.table.memRecommend', 'Mem rec.')}</th>
                    {priced && <th className="px-2 py-2 text-right font-medium">{tr('dashboard.optimization.table.costMonth', 'Cost / mo')}</th>}
                    {priced && <th className="px-2 py-2 text-right font-medium">{tr('dashboard.optimization.table.savingMonth', 'Saving / mo')}</th>}
                    {canResize && <th className="px-2 py-2 text-left font-medium">{tr('dashboard.optimization.resize.column', 'Apply')}</th>}
                    <th className="px-2 py-2 text-left font-medium">{tr('dashboard.optimization.table.flags', 'Flags')}</th>
                  </tr>
                </thead>
                <tbody>{table.rows.map(renderRow)}</tbody>
              </table>
            )}
          </div>

          {isStreaming && !fullMarkdown ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-slate-700 bg-slate-900/20 py-10">
              <RefreshCw className="w-7 h-7 text-primary-400 animate-spin mb-3" />
              <p className="text-slate-400">
                {tr('dashboard.optimization.generating', 'Asking the model to explain the table...')}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                {tr('dashboard.optimization.modelLatency', 'Model calls can take up to ~1 minute')}
              </p>
            </div>
          ) : streamError && !fullMarkdown ? (
            <div className="rounded-lg border border-slate-700 bg-slate-900/20 p-4">
              <div className="flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-100">
                    {tr('dashboard.optimization.failed', 'Failed to generate the explanation')}
                  </p>
                  <p className="text-xs text-slate-400 mt-1 wrap-break-word">{streamError}</p>
                  <div className="mt-3 flex items-center gap-2">
                    <button
                      onClick={onRun}
                      className="px-3 py-2 rounded-lg text-sm font-medium transition-colors bg-slate-700 hover:bg-slate-600 text-slate-200"
                    >
                      {tr('dashboard.optimization.retry', 'Retry')}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : !fullMarkdown ? (
            <p className="text-center text-xs text-slate-500 py-2">
              {tr('dashboard.optimization.promptNote', '"Explain with AI" sends this table to the model and asks why the numbers look like this and what to change first; the numbers stay as they are.')}
            </p>
          ) : (
            <>
              {!!observedMarkdown && (
                <details className="border-t border-hairline pt-3">
                  <summary className="cursor-pointer select-none text-xs font-medium text-slate-200">
                    {tr('dashboard.optimization.observedData', 'Table as sent to the model')}
                  </summary>
                  <div className="mt-2 prose prose-invert prose-sm max-w-none leading-snug overflow-x-auto [&_table]:min-w-full [&_table]:w-max [&_table]:text-xs [&_th]:px-2 [&_td]:px-2 [&_th]:py-1 [&_td]:py-1 [&_pre]:text-xs">
                    <AIMarkdown>{observedMarkdown}</AIMarkdown>
                  </div>
                </details>
              )}

              {aiEnabled(features) && <div className="border-t border-hairline pt-3" data-testid="optimization-ai">
                {isStreaming ? (
                  <div className="prose prose-invert prose-sm max-w-none leading-snug overflow-x-auto [&_table]:min-w-full [&_table]:w-max [&_table]:text-xs [&_th]:px-2 [&_td]:px-2 [&_th]:py-1 [&_td]:py-1 [&_pre]:text-xs">
                    <AIMarkdown>{answerMarkdownForStreaming}</AIMarkdown>
                    {!answerContent && (
                      <p className="text-[11px] text-slate-500">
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
    </ModalOverlay>
  )
}
