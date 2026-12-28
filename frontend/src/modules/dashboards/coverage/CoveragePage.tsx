import { useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'
import { LinkButton } from '@/components/ui/LinkButton'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { PageHead } from '@/components/ui/PageHead'
import { ResultSection } from '@/components/ui/ResultSection'
import { Table } from '@/components/ui/Table'
import { ActionButton } from '@/components/ui/ActionButton'
import { Radar, RefreshCw } from '@/components/ui/icons'

import { api } from '@/services/api'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { useCluster } from '@/contexts/ClusterContext'
import Select from '@/components/ui/Select'
import { ListPager } from '@/components/ui/TablePagination'
import { TableFillerRows } from '@/components/ui/TableFillerRows'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { pageOf } from '@/utils/listPages'
import { useAIContext } from '@/hooks/useAIContext'
import { failureText } from '@/utils/failureText'
import { useObsSources } from '@/hooks/useObsSources'
import { hasPermission, parsePermissions } from '@/utils/permissions'
import '../strings'
import { availability } from './available'
import { buildCoverage, sortRows } from './build'
import { SIGNALS, type Cell, type Row, type Signal, type SignalColumns } from './model'
import { readCoverage, liveReads, type CoverageData } from './read'
import { coverageLayer, coverageStateLayer } from './layer'
import { rowsOfRule, ruleParam } from './ruleFilter'
import { ALERTABLE, ruleDraftEntry } from './seeds'
import { Toggle } from '../edit/controls'

// the line under the map for each reason the alerting rules were not read
const NO_RULES = {
  refused: 'dashboards.coverage.noRulesRefused',
  notAnswering: 'dashboards.coverage.noRulesNotAnswering',
  noStore: 'dashboards.coverage.noRulesNoStore',
  failed: 'dashboards.coverage.noRules',
} as const

const readStatus = (err: unknown) => (err as { response?: { status?: unknown } } | null | undefined)?.response?.status

// /coverage: for each Deployment of the cluster, which of six signals a stored dashboard's panel or an alerting rule
// already looks at (requests, errors, latency, saturation, logs, dependencies). A cell nothing looks at has two buttons:
// "Make a panel with AI" opens the floating chat with a sentence to read and send (nothing is made without the person),
// and "Make an alert" hands the cell to the alert rule draft where that feature is on. Opening it reads the cluster's
// Deployments, its alerting rules and the stored dashboards, once a minute at most; nothing is read in the background.
export default function CoveragePage() {
  const { t } = useTranslation()
  const { currentCluster: cluster } = useCluster()
  // ?rule=<name> (from the Alerts Rules tab) keeps the rows that rule covers; it is a filter on what is read, not a read
  const [params, setParams] = useSearchParams()
  const rule = ruleParam(params.get('rule'))
  const sources = useObsSources(cluster)
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  const avail = availability(sources, me.data, cluster)
  // alerting.mode c: the engine's rules watch too. The read waits for the features, so it is not made twice. Features that
  // could not be read leave the mode unknown: the engine is asked, and a failed answer leaves the rules unread.
  const features = useClusterFeatures()
  const engine = features.isError || features.data?.alerting?.mode === 'c'
  const read = useQuery({
    queryKey: ['dashboards', 'coverage', cluster, engine],
    queryFn: ({ signal }) => readCoverage(cluster, liveReads(cluster, engine), signal, avail.kind === 'ok' && avail.rules),
    enabled: avail.kind === 'ok' && !!cluster && !features.isPlaceholderData,
    staleTime: 60_000,
    gcTime: 120_000,
    retry: false,
    refetchOnWindowFocus: false,
  })
  // the box of a new dashboard is where the sentence goes, and it makes drafts only for whoever holds the AI tool
  const aiOn = sources.ai === 'on' && sources.write === 'on' && hasPermission(parsePermissions(me.data?.permissions_matrix), 'ai.tool.dashboards_create', cluster)
  // the floating chat is told why there is no map; with a map the view tells it what the map shows
  // a failed read that leaves an earlier map on screen is told with that map, as one layer
  // the sources that could not be read leave the screen waiting for good, so it says so
  const sourcesFailed = avail.kind === 'waiting' && sources.readError !== undefined
  // with no Prometheus, a list of log or trace stores that was not read leaves nothing to wait for
  const storesUnread = !!me.data && avail.kind === 'waiting' && !sourcesFailed && sources.metrics?.state === 'off' && !!(sources.logs.unread || sources.traces.unread)
  const why = avail.kind === 'off' ? avail.why : sourcesFailed || storesUnread ? 'sources_failed' : avail.kind === 'ok' && read.isError && !read.data ? 'failed' : null
  const whyError = why === 'sources_failed' ? sources.readError : why === 'failed' ? read.error : undefined
  useAIContext(why ? coverageStateLayer(cluster, why, whyError) : null, [cluster, why, whyError])
  return (
    <div className="flex h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] flex-col gap-4" data-testid="coverage-page">
      <PageHead
        className="items-center"
        title={<span className="flex items-center gap-3"><Radar aria-hidden className="h-7 w-7 text-fg-neutral-muted" />{t('dashboards.coverage.title')}</span>}
        description={t('dashboards.coverage.about')}
        actions={avail.kind === 'ok' && (
          <ActionButton hcPrimary onClick={() => void read.refetch()} loading={read.isFetching} disabled={read.isFetching} prefixIcon={<RefreshCw size={14} aria-hidden />} data-testid="coverage-refresh">{t('dashboards.coverage.refresh')}</ActionButton>
        )}
      />
      {sourcesFailed && <ResultSection tone="critical" title={t('dashboards.coverage.sourcesFailed', { reason: failureText(sources.readError) })} data-testid="coverage-sources-failed" />}
      {storesUnread && <ResultSection tone="critical" title={t('dashboards.signal.storesUnread')} data-testid="coverage-stores-unread" />}
      {avail.kind === 'waiting' && !sourcesFailed && !storesUnread && <LoadingSection label={t('dashboards.coverage.waiting')} testId="coverage-waiting" />}
      {avail.kind === 'off' && <ResultSection title={t(`dashboards.coverage.off.${avail.why}`)} data-testid="coverage-off" />}
      {avail.kind === 'ok' && read.isPending && <LoadingSection label={t('dashboards.coverage.reading')} testId="coverage-reading" />}
      {avail.kind === 'ok' && read.isError && <ResultSection title={t(readStatus(read.error) === 403 ? 'dashboards.coverage.failedRefused' : 'dashboards.coverage.failed', { reason: failureText(read.error) })} data-testid="coverage-failed" />}
      {avail.kind === 'ok' && read.data && <CoverageView cluster={cluster} data={read.data} refreshError={read.isError ? read.error : undefined} columns={avail.columns} aiOn={aiOn} rule={rule} onClearRule={() => setParams((p) => { const n = new URLSearchParams(p); n.delete('rule'); return n }, { replace: true })} />}
    </div>
  )
}

export function CoverageView({ cluster, data, refreshError, columns, aiOn, rule = '', onClearRule }: { cluster: string; data: CoverageData; refreshError?: unknown; columns: SignalColumns; aiOn: boolean; rule?: string; onClearRule?: () => void }) {
  const { t } = useTranslation()
  const [namespace, setNamespace] = useState('')
  const [gapsOnly, setGapsOnly] = useState(true)
  // the page number belongs to a rule and cluster: another one reads page 1 on its first draw, not after an effect
  const scope = `${cluster}|${rule}`
  const [pager, setPager] = useState({ scope, page: 1 })
  const page = pager.scope === scope ? pager.page : 1
  const setPage = (n: number) => setPager({ scope, page: n })
  const rows = useMemo(() => sortRows(buildCoverage({ workloads: data.workloads, panels: data.panels, rules: data.rules, rulesRead: (data.rulesRead && !data.rulesUnlabelled) || !data.rulesAsked, panelsRead: data.listRead, columns })), [data, columns])
  const namespaces = useMemo(() => [...new Set(data.workloads.map((w) => w.namespace))].sort(), [data.workloads])
  // a rule's rows are covered ones, so the gaps-only choice does not apply while a rule is named
  const visible = rowsOfRule(rows, rule).filter((r) => (!namespace || r.workload.namespace === namespace) && (rule !== '' || !gapsOnly || r.gaps > 0))
  // no row to show says "no gap" only when every cell it would have shown could be told
  const untold = rows.some((r) => (!namespace || r.workload.namespace === namespace) && !!r.untold?.length)
  const signals = SIGNALS.filter((s) => columns[s])
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({ recalculationKey: `${visible.length}:${signals.length}` })
  const shown = pageOf(visible, page, rowsPerPage)
  const entry = ruleDraftEntry()
  const layer = useMemo(() => coverageLayer(cluster, rows, columns, data, refreshError), [cluster, rows, columns, data, refreshError])
  useAIContext(layer, [layer.summary, data, refreshError])
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="coverage-view">
      {data.dashboardsLeftOut && <p className="text-xs text-fg-neutral-muted" data-testid="coverage-left-out">{t('dashboards.coverage.leftOut', { count: data.dashboardsRead })}</p>}
      {data.dashboardsFailed > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="coverage-unread">{t('dashboards.coverage.unread', { count: data.dashboardsFailed })}</p>}
      {!data.listRead && <p className="text-xs text-fg-neutral-muted" data-testid="coverage-list-failed">{t('dashboards.coverage.listFailed')}</p>}
      {data.rulesAsked && !data.rulesRead && <p className="text-xs text-fg-neutral-muted" data-testid="coverage-no-rules" data-why={data.rulesWhy?.kind ?? 'failed'}>{t(NO_RULES[data.rulesWhy?.kind ?? 'failed'], { reason: data.rulesWhy?.reason || t('dashboards.coverage.noReason') })}</p>}
      {!data.rulesAsked && <p className="text-xs text-fg-neutral-muted" data-testid="coverage-rules-none">{t('dashboards.coverage.rulesNone')}</p>}
      {data.rulesRead && data.rulesShared && <p className="text-xs text-fg-neutral-muted" data-testid="coverage-rules-shared">{t('dashboards.coverage.rulesShared')}</p>}
      {!!data.rulesUnlabelled && <p className="text-xs text-fg-neutral-muted" data-testid="coverage-rules-unlabelled">{t('dashboards.coverage.rulesUnlabelled', { count: data.rulesUnlabelled })}</p>}
      {rule !== '' && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-fg-neutral-muted" data-testid="coverage-rule-chip">
          <Badge className="whitespace-normal [overflow-wrap:anywhere]">{t('dashboards.coverage.ruleChip', { name: rule })}</Badge>
          {onClearRule && <ActionButton size="xsmall" onClick={onClearRule} data-testid="coverage-rule-clear">{t('dashboards.coverage.ruleClear')}</ActionButton>}
          <span>{t('dashboards.coverage.ruleSameName')}</span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <div className="flex items-center gap-2">
          <span>{t('dashboards.coverage.namespace')}</span>
          <Select
            size="xsmall"
            className="w-48"
            value={namespace}
            onChange={(v) => { setNamespace(v); setPage(1) }}
            options={[{ value: '', label: t('dashboards.coverage.allNamespaces') }, ...namespaces.map((n) => ({ value: n, label: n }))]}
            ariaLabel={t('dashboards.coverage.namespace')}
            testId="coverage-namespace"
          />
        </div>
        <Toggle on={gapsOnly} onChange={(on) => { setGapsOnly(on); setPage(1) }} testId="coverage-gaps-only">{t('dashboards.coverage.gapsOnly')}</Toggle>
      </div>
      {visible.length === 0 ? (
        <ResultSection size="small" title={t(data.workloads.length === 0 ? 'dashboards.coverage.noWorkloads' : untold ? 'dashboards.coverage.gapsUntold' : 'dashboards.coverage.noGaps')} data-testid="coverage-empty" />
      ) : (
        <Card ref={containerRef} fill padding="none" className="overflow-hidden">
          <div ref={bodyRef} className="min-h-0 flex-1 overflow-x-auto">
          <Table className="text-left" data-testid="coverage-table">
            <thead ref={theadRef} className="bg-bg-layer-default text-fg-neutral-muted">
              <tr>
                <th className="px-2 py-1">{t('dashboards.coverage.workload')}</th>
                {signals.map((s) => <th key={s} className="px-2 py-1">{t(`dashboards.coverage.signal.${s}`)}</th>)}
              </tr>
            </thead>
            <tbody>
              {shown.rows.map((r, i) => (
                <tr key={`${r.workload.namespace}/${r.workload.name}`} ref={i === 0 ? firstRowRef : undefined} className="border-t border-stroke-neutral-muted" data-testid="coverage-row">
                  <td className="px-2 py-1 font-mono text-xs [overflow-wrap:anywhere]">{r.workload.namespace}/{r.workload.name}</td>
                  {signals.map((s) => <td key={s} className={`px-2 py-1 align-top ${rule !== '' && r.cells[s].rules.some((x) => x.name === rule) ? 'bg-bg-layer-default' : ''}`}><CellView row={r} cluster={cluster} signal={s} cell={r.cells[s]} aiOn={aiOn} alertOn={!!entry && ALERTABLE.includes(s)} /></td>)}
                </tr>
              ))}
            </tbody>
            <TableFillerRows count={rowsPerPage - shown.rows.length} columnCount={signals.length + 1} />
          </Table>
          </div>
          <ListPager columnsId="dashboards/coverage" currentPage={shown.page} totalPages={shown.pages} total={visible.length} rowsPerPage={rowsPerPage} onPageChange={setPage} testId="coverage-pager" />
        </Card>
      )}
    </div>
  )
}

export function CellView({ row, cluster, signal, cell, aiOn, alertOn }: { row: Row; cluster: string; signal: Signal; cell: Cell; aiOn: boolean; alertOn: boolean }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const w = row.workload
  const id = `${w.namespace}/${w.name}/${signal}`
  if (cell.state === 'covered') {
    return (
      <div className="flex flex-col gap-0.5 text-xs" data-testid="coverage-cell-covered">
        {cell.panels.slice(0, 2).map((p) => <LinkButton key={`${p.dashboardId}/${p.panel}`} className="underline [overflow-wrap:anywhere]" to={`/dashboards/${encodeURIComponent(p.dashboardId)}`}>{p.title || p.panel}</LinkButton>)}
        {cell.panels.length > 2 && <span className="text-fg-neutral-muted">{t('dashboards.coverage.morePanels', { count: cell.panels.length - 2 })}</span>}
        {cell.rules.length > 0 && <span className="text-fg-neutral-muted [overflow-wrap:anywhere]">{t('dashboards.coverage.rules', { count: cell.rules.length, name: cell.rules[0].name })}</span>}
      </div>
    )
  }
  if (cell.state === 'grouped') {
    return (
      <div className="flex flex-col items-start gap-1 text-xs" data-testid="coverage-cell-grouped">
        <span className="text-fg-warning-contrast">{t('dashboards.coverage.grouped')}</span>
        {cell.panels.slice(0, 2).map((p) => <LinkButton key={`${p.dashboardId}/${p.panel}`} className="underline [overflow-wrap:anywhere]" to={`/dashboards/${encodeURIComponent(p.dashboardId)}`}>{p.title || p.panel}</LinkButton>)}
        {aiOn && (
          <ActionButton size="xsmall" className="whitespace-nowrap" data-testid={`coverage-ai-${id}`}
            onClick={() => navigate('/dashboards/new', { state: { aiPrompt: t('dashboards.coverage.askPanel', { signal: t(`dashboards.coverage.signalIn.${signal}`), workload: w.name, namespace: w.namespace, cluster }) } })}>
            {t('dashboards.coverage.makePanel')}
          </ActionButton>
        )}
        {alertOn && (
          <ActionButton size="xsmall" className="whitespace-nowrap" data-testid={`coverage-alert-${id}`} onClick={() => ruleDraftEntry()?.({ cluster, workload: w, signal })}>{t('dashboards.coverage.makeAlert')}</ActionButton>
        )}
      </div>
    )
  }
  if (cell.state === 'unknown') return <span className="text-xs text-fg-neutral-subtle" data-testid="coverage-cell-unknown">{t('dashboards.coverage.unknown')}</span>
  return (
    <div className="flex flex-col items-start gap-1 text-xs" data-testid="coverage-cell-gap">
      <span className="text-fg-warning-contrast">{t('dashboards.coverage.gap')}</span>
      {aiOn && (
        <ActionButton size="xsmall" className="whitespace-nowrap" data-testid={`coverage-ai-${id}`}
          onClick={() => navigate('/dashboards/new', { state: { aiPrompt: t('dashboards.coverage.askPanel', { signal: t(`dashboards.coverage.signalIn.${signal}`), workload: w.name, namespace: w.namespace, cluster }) } })}>
          {t('dashboards.coverage.makePanel')}
        </ActionButton>
      )}
      {alertOn && (
        <ActionButton size="xsmall" className="whitespace-nowrap" data-testid={`coverage-alert-${id}`} onClick={() => ruleDraftEntry()?.({ cluster, workload: w, signal })}>{t('dashboards.coverage.makeAlert')}</ActionButton>
      )}
    </div>
  )
}
