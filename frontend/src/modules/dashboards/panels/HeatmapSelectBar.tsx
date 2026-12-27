import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Box } from '@/components/ui/Box'
import { ActionButton, LinkActionButton } from '@/components/ui/ActionButton'
import { useObsSources } from '@/hooks/useObsSources'
import { traceApi } from '../api'
import { useAnalysisAccess } from '../ai/analysis/useAnalysis'
import type { Frame } from '../queries'
import type { Panel } from '../model'
import type { HeatGrid } from './distribution'
import { SEARCH_LIMIT, SEARCH_SPANS, presetsOf, summarizeTraces, summaryPlan, windowOf, type HeatSelection, type PresetInput, type TraceSummary } from './heatmapSelect'

interface Props {
  panel: Panel
  cluster: string
  grid: HeatGrid
  frames: readonly Frame[]
  unit: string | undefined
  selection: HeatSelection
  fromMs: number
  toMs: number
  openTrace?: (traceId: string) => void
  // makes the area's time the dashboard's range (Shift + drag does the same)
  onZoom?: (fromMs: number, toMs: number) => void
  onClose: () => void
}

type Summary = { state: 'idle' } | { state: 'working' } | { state: 'failed' } | { state: 'none'; hidden?: number } | { state: 'done'; value: TraceSummary; hidden?: number }

// Where a dragged area of a heatmap can go. It is drawn only after an area is chosen, so a heatmap nobody drags asks
// nothing; the one read here, a trace search of SEARCH_LIMIT traces, is made when the person presses its button.
export default function HeatmapSelectBar({ panel, cluster, grid, frames, unit, selection, fromMs, toMs, openTrace, onZoom, onClose }: Props) {
  const { t } = useTranslation()
  const sources = useObsSources(cluster)
  const analysis = useAnalysisAccess(cluster)
  const [summary, setSummary] = useState<Summary>({ state: 'idle' })
  const abort = useRef<AbortController | null>(null)
  const input: PresetInput = { panel, cluster, sources, grid, frames, unit, selection, fromMs, toMs }
  const presets = presetsOf(input)
  const zoomSpan = windowOf(grid.times, selection, fromMs, toMs)
  const plan = analysis ? summaryPlan(input) : null
  const narrowed = plan ? [plan.scope.service && `${t('dashboards.heatSelect.scopeService')} ${plan.scope.service}`, plan.scope.namespace && `${t('dashboards.heatSelect.scopeNamespace')} ${plan.scope.namespace}`].filter(Boolean).join(', ') : ''
  useEffect(() => () => abort.current?.abort(), [])
  // a new area clears the last summary
  useEffect(() => { abort.current?.abort(); setSummary({ state: 'idle' }) }, [selection.c0, selection.c1, selection.r0, selection.r1])
  if (presets.length === 0 && !plan && !(onZoom && zoomSpan)) return null

  const run = async () => {
    if (!plan) return
    abort.current?.abort()
    const ctl = new AbortController()
    abort.current = ctl
    setSummary({ state: 'working' })
    try {
      const a = await traceApi.search(cluster, plan.q, { start: new Date(plan.fromMs).toISOString(), end: new Date(plan.toMs).toISOString(), limit: SEARCH_LIMIT, spss: SEARCH_SPANS }, ctl.signal)
      if (ctl.signal.aborted) return
      const value = summarizeTraces(a.traces ?? [])
      setSummary(value ? { state: 'done', value, hidden: a.hidden } : { state: 'none', hidden: a.hidden })
    } catch {
      if (!ctl.signal.aborted) setSummary({ state: 'failed' })
    }
  }
  const ms = (n: number) => `${Math.round(n * 100) / 100} ms`
  const s = summary.state === 'done' ? summary.value : null
  const hidden = summary.state === 'done' || summary.state === 'none' ? summary.hidden : undefined
  return (
    <Box padding="none" className="flex flex-col gap-1 p-2 text-xs" data-testid="heatmap-select">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-fg-neutral-muted">{t('dashboards.heatSelect.goTo')}</span>
        {presets.map((p) => (
          <LinkActionButton key={p.id} size="xsmall" to={p.href} data-testid={`heatmap-go-${p.id}`}>{t(`dashboards.heatSelect.${p.id}`)}</LinkActionButton>
        ))}
        {plan && (
          <ActionButton size="xsmall" disabled={summary.state === 'working'} onClick={run} data-testid="heatmap-summarize">{t(narrowed ? 'dashboards.heatSelect.summarize' : 'dashboards.heatSelect.summarizeCluster', { limit: SEARCH_LIMIT })}</ActionButton>
        )}
        {onZoom && zoomSpan && (
          <ActionButton size="xsmall" onClick={() => { onZoom(zoomSpan.fromMs, zoomSpan.toMs); onClose() }} data-testid="heatmap-zoom">{t('dashboards.heatSelect.zoom')}</ActionButton>
        )}
        <ActionButton size="xsmall" className="ml-auto" onClick={onClose} data-testid="heatmap-select-close">{t('dashboards.heatSelect.close')}</ActionButton>
      </div>
      {summary.state !== 'idle' && plan && <p className="text-fg-neutral-muted" data-testid="heatmap-summary-scope">{narrowed ? t('dashboards.heatSelect.scopeNarrowed', { scope: narrowed }) : t('dashboards.heatSelect.scopeCluster')}</p>}
      {summary.state === 'working' && <p>{t('dashboards.heatSelect.working')}</p>}
      {summary.state === 'failed' && <p>{t('dashboards.heatSelect.failed')}</p>}
      {summary.state === 'none' && !hidden && <p>{t('dashboards.heatSelect.none')}</p>}
      {!!hidden && <p data-testid="heatmap-summary-hidden">{t('dashboards.traces.hiddenSpans', { count: hidden })}</p>}
      {s && (
        <div data-testid="heatmap-summary-traces">
          <p>{t(s.atLimit ? 'dashboards.heatSelect.countMore' : 'dashboards.heatSelect.count', { traces: s.traces, spans: s.spans })} {t('dashboards.heatSelect.durations', { min: ms(s.minMs), p50: ms(s.p50Ms), max: ms(s.maxMs) })}</p>
          {s.names.length > 0 && <p>{t('dashboards.heatSelect.names', { list: s.names.map((n) => `${n.name} (${n.count})`).join(', ') })}</p>}
          {s.services.length > 0 && <p>{t('dashboards.heatSelect.services', { list: s.services.map((n) => `${n.name} (${n.count})`).join(', ') })}</p>}
          {s.slowestTraceId && openTrace && (
            <ActionButton size="xsmall" onClick={() => openTrace(s.slowestTraceId as string)} data-testid="heatmap-open-slowest">{t('dashboards.heatSelect.openSlowest')}</ActionButton>
          )}
        </div>
      )}
    </Box>
  )
}
