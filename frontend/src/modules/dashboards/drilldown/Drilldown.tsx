import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'
import { LinkButton } from '@/components/ui/LinkButton'
import { Table } from '@/components/ui/Table'
import { TextField } from '@/components/ui/TextField'
import { ActionButton } from '@/components/ui/ActionButton'
import { Layers } from '@/components/ui/icons'

import { useCluster } from '@/contexts/ClusterContext'
import { useAIContext } from '@/hooks/useAIContext'
import { useObsSources } from '@/hooks/useObsSources'
import { failureText } from '@/utils/failureText'
import { openFloatingChatWith } from '@/utils/floatingChatDraft'
import '../strings'
import { queryApi } from '../api'
import { sourceStanding } from '../edit/panel/sourceChoices'
import { panelOf } from '../explore/explorePanel'
import { METRIC_NAMES_MAX } from '../explore/source'
import { utcOffsetSec } from '../layout'
import PanelFrame from '../PanelFrame'
import { dashboardQueries, labelRange, panelRequests, type PanelContext } from '../queries'
import { useAfter, usePageVisible } from '../screenHooks'
import { resolveRange } from '../timeRange'
import { useLogStore } from '../useLogStore'
import { usePanelResult } from '../usePanelResult'
import { useTraceStore } from '../useTraceStore'
import OutlierSortPanel from './OutlierSortPanel'
import TraceFunnel from '../funnel/TraceFunnel'
import { redTableLayer } from './redLayer'
import { metricSubject, planLogs, planMetrics, RED_QUERIES, redRows, redSearchHref, streamSelector, type DrillPanel } from './model'

const DEFAULT_RANGE = { from: 'now-1h', to: 'now' }
const NAME_STALE_MS = 60_000

type Screen = 'metrics' | 'logs' | 'traces'

// Under a signal screen's Explore: a closed line that reads nothing. Opened, Metrics and Logs break the query's subject
// down by each of its labels (and Metrics lists related metrics) in panels that read only while they are on screen, and
// Traces shows the RED table of server spans. The AI button puts a fixed question in the floating chat; it makes no call.
export default function Drilldown({ screen }: { screen: Screen }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [nowMs, setNowMs] = useState(0)
  const toggle = () => {
    setNowMs(Date.now())
    setOpen((v) => !v)
  }
  return (
    <section className="w-full" aria-label={t('dashboards.signal.drilldown.title')} data-testid="drilldown">
      <ActionButton size="xsmall" className="flex h-8 items-center gap-2" aria-expanded={open} data-on={open} onClick={toggle} data-testid="drilldown-toggle">
        <Layers aria-hidden className="h-4 w-4" />
        {t(open ? 'dashboards.signal.drilldown.close' : 'dashboards.signal.drilldown.open')}
      </ActionButton>
      {open && <DrilldownBody screen={screen} nowMs={nowMs} onRefresh={() => setNowMs(Date.now())} />}
    </section>
  )
}

function DrilldownBody({ screen, nowMs, onRefresh }: { screen: Screen; nowMs: number; onRefresh: () => void }) {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const { currentCluster: cluster } = useCluster()
  const obs = useObsSources()
  const logStore = useLogStore()
  const traceStore = useTraceStore()
  const namespace = screen === 'metrics' ? '' : params.get('namespace')?.trim() ?? ''
  const range = { from: params.get('from') ?? DEFAULT_RANGE.from, to: params.get('to') ?? DEFAULT_RANGE.to }
  const resolved = resolveRange(range, nowMs, params.get('tz') ?? '')
  const ctx = useMemo<PanelContext | null>(() => (cluster && resolved ? {
    cluster, screen: 'explore', range: `${range.from}|${range.to}`, fromMs: resolved.fromMs, toMs: resolved.toMs,
    scope: { variables: [], fromMs: resolved.fromMs, toMs: resolved.toMs }, utcOffsetSec: utcOffsetSec('', resolved.toMs), widthPx: 400,
    logStore: logStore ?? undefined, traceStore: traceStore ?? undefined, ...(namespace ? { namespace } : {}),
  } : null), [cluster, range.from, range.to, resolved?.fromMs, resolved?.toMs, logStore, traceStore, namespace]) // eslint-disable-line react-hooks/exhaustive-deps
  const [draft, setDraft] = useState(() => params.get('expr') ?? '')
  const [applied, setApplied] = useState(draft)
  const subjectText = screen === 'traces' ? '' : applied
  const aiOn = obs.ai === 'on'
  // the store of its registered name the address asks for, as the query box above reads it; none = the default
  const source = params.get('source')?.trim() ?? ''
  const standing = sourceStanding(obs, screen === 'metrics' ? 'prometheus' : screen === 'traces' ? 'tempo' : logStore === 'victorialogs' ? 'victorialogs' : 'loki', source)

  const body = !cluster || !ctx
    ? <p className="text-sm text-fg-neutral-muted" data-testid="drilldown-no-range">{t('dashboards.explore.noCluster')}</p>
    : standing === 'missing'
      ? <p className="text-sm text-fg-neutral-muted" data-testid="drilldown-source-missing">{t('dashboards.explore.sourceMissing', { source })}</p>
    : standing === 'wait'
      ? <p className="text-sm text-fg-neutral-muted" data-testid="drilldown-reading">{t('dashboards.signal.drilldown.reading')}</p>
    : screen === 'traces'
      ? (
        <>
          <RedTable ctx={ctx} params={params} source={source} on={obs.traces.metricsQuery} onRefresh={onRefresh} />
          {traceStore === 'tempo' && <TraceFunnel key={ctx.cluster} cluster={ctx.cluster} fromMs={ctx.fromMs} toMs={ctx.toMs} namespace={namespace || undefined} source={source || undefined} />}
        </>
      )
      : (
        <>
          <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); setApplied(draft) }}>
            <label className="flex min-w-64 flex-1 flex-col gap-1 text-xs font-semibold text-fg-neutral">
              {t(`dashboards.signal.drilldown.${screen}Subject`)}
              <TextField size="xsmall" value={draft} maxLength={500} onChange={(e) => setDraft(e.target.value)} className="w-full min-w-0" data-testid="drilldown-subject" />
            </label>
            <ActionButton size="xsmall" type="submit" className="h-8!" data-testid="drilldown-apply">{t('dashboards.signal.drilldown.apply')}</ActionButton>
          </form>
          {screen === 'metrics' && !source && <OutlierSortPanel cluster={ctx.cluster} atMs={ctx.toMs} onPick={(metric) => { setDraft(metric); setApplied(metric) }} />}
          {screen === 'metrics'
            ? <MetricsGrid ctx={ctx} text={subjectText} source={source} />
            : <LogsGrid ctx={ctx} text={subjectText} store={logStore === 'victorialogs' ? 'victorialogs' : 'loki'} namespace={namespace} source={source} />}
        </>
      )
  return (
    <div className="mt-3 flex flex-col gap-3" data-testid="drilldown-body">
      {body}
      {aiOn && (
        <div>
          <ActionButton size="xsmall" onClick={() => openFloatingChatWith(t(`dashboards.signal.drilldown.q.${screen}`, { subject: subjectText }))} data-testid="drilldown-ai">
            {t('dashboards.signal.drilldown.ask')}
          </ActionButton>
        </div>
      )}
    </div>
  )
}

function useNames<T>(key: unknown[], enabled: boolean, read: () => Promise<T>) {
  return useQuery({ queryKey: ['dashboards', 'drilldown', ...key], queryFn: () => dashboardQueries.run(read), enabled, staleTime: NAME_STALE_MS, retry: false })
}

function MetricsGrid({ ctx, text, source }: { ctx: PanelContext; text: string; source: string }) {
  const { t } = useTranslation()
  const shown = usePageVisible()
  const subject = metricSubject(text)
  const selector = subject ? `${subject.name}${subject.matchers}` : ''
  const range = useMemo(() => labelRange(ctx.fromMs, ctx.toMs), [ctx.fromMs, ctx.toMs])
  const labels = useNames(['labels', ctx.cluster, source, selector, Object.values(range).join('-')], !!subject && shown, () => queryApi.labels(ctx.cluster, { selector, ...range, ...(source ? { source } : {}) }))
  const word = subject?.name.split('_')[0] ?? ''
  const names = useNames(['metrics', ctx.cluster, source, word], !!subject && shown, () => queryApi.metrics(ctx.cluster, word, undefined, METRIC_NAMES_MAX, source || undefined))
  if (!subject) return <p className="text-sm text-fg-neutral-muted" data-testid="drilldown-no-subject">{t('dashboards.signal.drilldown.noMetric')}</p>
  if (labels.isError) return <p role="alert" className="text-sm text-fg-critical" data-testid="drilldown-failed">{t('dashboards.signal.drilldown.failed')}</p>
  if (!labels.data) return <p className="text-sm text-fg-neutral-muted" data-testid="drilldown-reading">{t('dashboards.signal.drilldown.reading')}</p>
  const metricNames = (names.data?.metrics ?? []).map((m) => (typeof m === 'string' ? m : m.name))
  const plan = planMetrics(subject, labels.data.names ?? [], metricNames)
  return <Grid ctx={ctx} plan={plan} source={source} />
}

function LogsGrid({ ctx, text, store, namespace, source }: { ctx: PanelContext; text: string; store: 'loki' | 'victorialogs'; namespace: string; source: string }) {
  const { t } = useTranslation()
  const shown = usePageVisible()
  const selector = streamSelector(text)
  const start = new Date(ctx.fromMs).toISOString()
  const end = new Date(ctx.toMs).toISOString()
  const labels = useNames(['logLabels', ctx.cluster, source, namespace, start, end], !!selector && shown, () => queryApi.logLabels(ctx.cluster, { start, end, ...(namespace ? { namespace } : {}), ...(source ? { source } : {}) }))
  if (!selector) return <p className="text-sm text-fg-neutral-muted" data-testid="drilldown-no-subject">{t('dashboards.signal.drilldown.noStream')}</p>
  if (labels.isError) return <p role="alert" className="text-sm text-fg-critical" data-testid="drilldown-failed">{t('dashboards.signal.drilldown.failed')}</p>
  if (!labels.data) return <p className="text-sm text-fg-neutral-muted" data-testid="drilldown-reading">{t('dashboards.signal.drilldown.reading')}</p>
  return <Grid ctx={ctx} plan={planLogs(store, selector, labels.data.values ?? [])} source={source} />
}

function drillPanel(p: DrillPanel, source: string) {
  const panel = panelOf({ store: p.store, expr: p.expr, kind: 'timeseries' }, p.title, 300)
  if (source) panel.queries = panel.queries?.map((q) => ({ ...q, source }))
  // as the templates do: a window of four minutes, wide enough for a store scraped every minute
  if (p.expr.includes('$__rate_interval')) panel.queries = panel.queries?.map((q) => ({ ...q, minStep: '1m' }))
  return p.topSeries ? { ...panel, ext: { ...panel.ext, topSeries: p.topSeries } } : panel
}

// The panels draw and read only while on screen (PanelFrame's own rule), so a long grid reads its first rows alone.
function Grid({ ctx, plan, source }: { ctx: PanelContext; plan: DrillPanel[]; source: string }) {
  const { t } = useTranslation()
  if (plan.length === 0) return <p className="text-sm text-fg-neutral-muted" data-testid="drilldown-empty">{t('dashboards.signal.drilldown.empty')}</p>
  const groups = (['breakdown', 'related'] as const).map((g) => ({ g, items: plan.filter((p) => p.group === g) })).filter((x) => x.items.length > 0)
  return (
    <>
      {groups.map(({ g, items }) => (
        <div key={g} className="flex flex-col gap-2" data-testid={`drilldown-${g}`}>
          <h2 className="text-subsection-title text-fg-neutral">{t(`dashboards.signal.drilldown.${g}`)}</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {items.map((p) => (
              <div key={p.id} className="h-[220px] min-w-0" data-testid="drilldown-panel">
                <PanelFrame name={`drilldown-${p.id}`} panel={drillPanel(p, source)} title={p.title} ctx={ctx} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </>
  )
}

const REDPANEL = panelOf({ store: 'tempo', expr: RED_QUERIES[0].expr, kind: 'timeseries' }, '')

function RedTable({ ctx, params, source, on, onRefresh }: { ctx: PanelContext; params: URLSearchParams; source: string; on: boolean; onRefresh: () => void }) {
  const { t } = useTranslation()
  const shown = usePageVisible()
  const requests = useMemo(() => (on ? panelRequests({ ...REDPANEL, queries: RED_QUERIES.map((q) => ({ refId: q.refId, store: 'tempo', expr: q.expr, ...(source ? { source } : {}) })) }, ctx) : []), [on, ctx, source])
  const read = usePanelResult(requests, on && shown, `red|${ctx.cluster}|${source}|${ctx.fromMs}|${ctx.toMs}`)
  const slow = useAfter(read.loading, 1000)
  const more = read.result?.moreSeries ?? 0
  const asked = requests[0]?.kind === 'traceMetric' ? Math.floor((requests[0].end - requests[0].start) / requests[0].step) : 0
  const rows = useMemo(() => (read.result ? redRows(read.result.frames, undefined, more > 0, asked) : []), [read.result, more, asked])
  const link = new URLSearchParams(params)
  link.set('cluster', ctx.cluster)
  // names only: the service and operation of the first rows in their order, never a number (the layer holds no values)
  const redLayer = redTableLayer({ on, cluster: ctx.cluster, rows: read.result ? rows : null, error: read.error, source })
  useAIContext(redLayer, [redLayer?.summary, JSON.stringify(redLayer?.data ?? null)])
  if (!on) return <p className="text-sm text-fg-neutral-muted" data-testid="drilldown-red-off">{t('dashboards.signal.drilldown.redOff')}</p>
  if (read.error && !read.result) return <p role="alert" className="text-sm text-fg-critical" data-testid="drilldown-failed">{t('dashboards.signal.drilldown.redFailed', { reason: failureText(read.error) })}</p>
  if (!read.result) return <p className="text-sm text-fg-neutral-muted" data-testid="drilldown-reading">{slow ? t('dashboards.signal.drilldown.slow') : t('dashboards.signal.drilldown.reading')}</p>
  if (rows.length === 0) return <p className="text-sm text-fg-neutral-muted" data-testid="drilldown-empty">{t('dashboards.signal.drilldown.redEmpty')}</p>
  return (
    <div className="flex flex-col gap-2" data-testid="drilldown-red">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-subsection-title text-fg-neutral">{t(more > 0 ? 'dashboards.signal.drilldown.redTitlePartial' : 'dashboards.signal.drilldown.redTitle')}</h2>
        <ActionButton size="xsmall" onClick={onRefresh} data-testid="drilldown-red-refresh">{t('dashboards.signal.drilldown.refresh')}</ActionButton>
      </div>
      <div className="overflow-x-auto">
        <Table className="text-left">
          <thead className="text-xs text-fg-neutral-muted">
            <tr>
              <th className="py-1 pr-3">{t('dashboards.signal.drilldown.colService')}</th>
              <th className="py-1 pr-3">{t('dashboards.signal.drilldown.colName')}</th>
              <th className="py-1 pr-3 text-right">{t('dashboards.signal.drilldown.colRate')}</th>
              <th className="py-1 pr-3 text-right">{t('dashboards.signal.drilldown.colErrors')}</th>
              <th className="py-1 text-right">{t('dashboards.signal.drilldown.colP95')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.service}\u0000${r.name}`} className="border-t border-stroke-neutral-subtle" data-testid="drilldown-red-row">
                <td className="py-1 pr-3 text-fg-neutral">{r.service}</td>
                <td className="py-1 pr-3">
                  <LinkButton to={redSearchHref(r, link)} data-testid="drilldown-red-link">{r.name}</LinkButton>
                </td>
                <td className="py-1 pr-3 text-right tabular-nums">{r.rate.toFixed(r.rate < 1 ? 3 : 1)}/s</td>
                <td className="py-1 pr-3 text-right tabular-nums">{r.errorKnown ? `${(r.errorRatio * 100).toFixed(1)}%` : '—'}</td>
                <td className="py-1 text-right tabular-nums">{r.p95Known ? `${(r.p95 * 1000).toFixed(0)} ms` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
      {more > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="drilldown-red-more">{t('dashboards.signal.drilldown.redMore', { count: more })}</p>}
    </div>
  )
}
