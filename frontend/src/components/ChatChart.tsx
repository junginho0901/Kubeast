import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Maximize2 } from '@/components/ui/icons'
import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { Box } from '@/components/ui/Box'
import { Dialog } from '@/components/ui/Dialog'
import HoverCard from '@/components/ui/HoverCard'
import { Table } from '@/components/ui/Table'
import { useHoverTip } from '@/hooks/useHoverTip'
import { useChatChartActions } from '@/contexts/ChatChartActionsContext'
import type { ChatCaptured } from '@/modules/contract'
import { capturedTime, storedValuesOf, type StoredValues } from '@/utils/chatCall'
import { usePermission } from '@/hooks/usePermission'
import { useModulesOn } from '@/modules/useModulesOn'
import { exploreLinksOf, exploreLinksShown, holdsMaskPlaceholder } from '@/utils/exploreLinks'
import { useChatSessionCluster } from '@/contexts/ChatSessionClusterContext'
import {
  chartCallsOf, chartQueryOf, colourNameOf, extent, formatTimeTick, formatValue, nearest, niceTicks, seriesColorsByName, type ChatChartData,
  type ChatChartQuery, callQueryOf,
} from '@/utils/chatChart'

// The graphs the AI asked to show under its answer (AI Chat and the floating chat draw the same thing). Size follows
// the box the answer sits in: a narrow one (the floating chat) gets a low graph and a short legend, and every graph
// opens larger in a window. A graph whose query is known (chartQueryOf) carries the actions of the modules on after
// its own button; any other graph carries none.

const NARROW = 520

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(el.clientWidth)
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return { ref, width }
}

interface PlotProps {
  chart: ChatChartData
  width: number
  height: number
}

// The values box shows where the pointer is over the graph, and the newest values while the graph has the keyboard
// focus (WCAG 2.2 1.4.13, useHoverTip): Escape hides it, and the pointer moved onto it keeps it where it is.
export function Plot({ chart, width, height }: PlotProps) {
  const [hoverT, setHoverT] = useState<number | null>(null)
  const tip = useHoverTip<'pointer' | 'focus'>()
  const narrow = width < NARROW
  const m = { top: 6, right: 8, bottom: 18, left: narrow ? 44 : 60 }
  const w = Math.max(10, width - m.left - m.right)
  const h = Math.max(10, height - m.top - m.bottom)
  const { t0, t1, v0, v1 } = useMemo(() => extent(chart.series), [chart.series])
  const colors = useMemo(() => seriesColorsByName(chart.series.map(colourNameOf)), [chart.series])
  const x = (t: number) => m.left + ((t - t0) / (t1 - t0)) * w
  const y = (v: number) => m.top + h - ((v - v0) / (v1 - v0)) * h
  const vTicks = niceTicks(v0, v1, narrow ? 3 : 4)
  const tTicks = niceTicks(t0, t1, Math.max(2, Math.floor(w / 90)))
  const at = tip.shown === 'pointer' ? hoverT : tip.shown === 'focus' ? hoverT ?? t1 : null
  const hover = at === null ? null : chart.series
    .map((s, i) => ({ label: s.label, color: colors[i], p: nearest(s.points, at) }))
    .filter((s) => s.p !== null)
    .sort((a, b) => (b.p![1] - a.p![1]))
  const hoverX = hover && hover[0] ? x(hover[0].p![0]) : 0

  return (
    <div className="relative" onMouseEnter={() => tip.enter('pointer')} onMouseLeave={() => { tip.leave(); setHoverT(null) }}>
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={chart.title}
        data-testid="chat-chart-plot"
        tabIndex={0}
        onFocus={() => tip.focus('focus')}
        onBlur={tip.blur}
        className="block select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stroke-focus-ring"
        onMouseMove={(e) => {
          // a graph drawn under a resting pointer has had no mouseenter
          tip.enter('pointer')
          const rect = e.currentTarget.getBoundingClientRect()
          const px = e.clientX - rect.left
          setHoverT(px < m.left || px > m.left + w ? null : t0 + ((px - m.left) / w) * (t1 - t0))
        }}
      >
        {vTicks.map((v) => (
          <g key={`v${v}`}>
            <line x1={m.left} x2={m.left + w} y1={y(v)} y2={y(v)} stroke="currentColor" className="text-fg-neutral-faint/50" data-chart-grid="" />
            <text x={m.left - 6} y={y(v) + 3} textAnchor="end" className="fill-fg-neutral-muted text-t1">{formatValue(v, chart.unit)}</text>
          </g>
        ))}
        {tTicks.map((t) => (
          <text key={`t${t}`} x={x(t)} y={height - 4} textAnchor="middle" className="fill-fg-neutral-muted text-t1">
            {formatTimeTick(t, t1 - t0)}
          </text>
        ))}
        {chart.series.map((s, i) => (
          <polyline
            key={s.label + i}
            fill="none"
            stroke={colors[i]}
            strokeWidth={1.5}
            strokeLinejoin="round"
            points={s.points.filter(([t, v]) => Number.isFinite(t) && Number.isFinite(v)).map(([t, v]) => `${x(t)},${y(v)}`).join(' ')}
          />
        ))}
        {hover && hover.length > 0 && <line x1={hoverX} x2={hoverX} y1={m.top} y2={m.top + h} stroke="currentColor" className="text-fg-neutral-muted" />}
      </svg>
      {hover && hover.length > 0 && (
        <HoverCard
          interactive
          y={4}
          className="max-w-[70%] text-t1"
          style={hoverX > width / 2 ? { right: width - hoverX + 8 } : { left: hoverX + 8 }}
          data-testid="chat-chart-tooltip"
        >
          <div className="mb-1 text-fg-neutral-muted">{formatTimeTick(hover[0].p![0], 86401)}</div>
          {hover.slice(0, narrow ? 4 : 10).map((s) => (
            <div key={s.label} className="flex items-center gap-1.5 whitespace-nowrap">
              <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: s.color }} />
              <span className="truncate">{s.label}</span>
              <span className="ml-auto pl-2 font-mono">{formatValue(s.p![1], chart.unit)}</span>
            </div>
          ))}
        </HoverCard>
      )}
    </div>
  )
}

// One line needs no legend: the title names it.
function Legend({ chart, max }: { chart: ChatChartData; max: number }) {
  const { t } = useTranslation()
  const shown = chart.series.slice(0, max)
  const colors = seriesColorsByName(chart.series.map(colourNameOf))
  const more = chart.series.length - shown.length + (chart.hidden_series ?? 0)
  if (chart.series.length === 1 && more === 0) return null
  return (
    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-t1 text-fg-neutral" data-testid="chat-chart-legend">
      {shown.map((s, i) => (
        <span key={s.label + i} className="flex min-w-0 max-w-full items-center gap-1" title={s.label}>
          <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: colors[i] }} />
          <span className="truncate">{s.label}</span>
        </span>
      ))}
      {more > 0 && <span className="text-fg-neutral-muted">{t('aiChat.chart.moreSeries', { count: more })}</span>}
    </div>
  )
}

// The modules' actions for a graph of a known query, each loaded on its first use; nothing while no module on has one.
// Each gets the cluster the chat's conversation was started on, which the chat gives (null while not known).
function ChartActions({ query, captured }: { query: ChatChartQuery; captured?: ChatCaptured }) {
  const actions = useChatChartActions()
  const sessionCluster = useChatSessionCluster()
  // an action would run or keep the query: not one that holds a placeholder for a masked value
  if (holdsMaskPlaceholder(query.expr)) return null
  return (
    <>
      {actions.map(({ id, action: Action }) => (
        <Suspense key={id} fallback={null}>
          <Action query={query} sessionCluster={sessionCluster} captured={captured} />
        </Suspense>
      ))}
    </>
  )
}

// "captured <time> · stored value" under a saved answer's values: they are what the tool answered when the question was
// asked, not what the store holds now. Drawn only while a module has actions (the module is on) and for a saved message.
function CapturedMark({ at }: { at?: string }) {
  const { t } = useTranslation()
  const actions = useChatChartActions()
  const time = capturedTime(at)
  if (actions.length === 0 || !time) return null
  return <p className="mt-1 text-t1 text-fg-neutral-muted" data-testid="chat-captured">{t('aiChat.chart.captured', { time })}</p>
}

export function ChatChart({ chart, query = null, capturedAt }: { chart: ChatChartData; query?: ChatChartQuery | null; capturedAt?: string }) {
  const { t } = useTranslation()
  const { ref, width } = useWidth<HTMLDivElement>()
  const [large, setLarge] = useState(false)
  const narrow = width > 0 && width < NARROW
  const common = Object.entries(chart.common_labels ?? {}).map(([k, v]) => `${k}=${v}`).join(', ')
  return (
    <div ref={ref} className="not-prose mt-3">
      <Box
        padding="sm"
        data-testid="chat-chart"
        data-narrow={narrow ? 'true' : 'false'}
        data-series={chart.series.length}
      >
        <div className="mb-1 flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-[1_1_10rem] truncate text-xs font-semibold text-fg-neutral" title={chart.promql}>{chart.title}</span>
          <ActionButton
            size="tiny"
            onClick={() => setLarge(true)}
            className="ml-auto shrink-0"
            data-testid="chat-chart-enlarge"
            prefixIcon={<Maximize2 className="h-3 w-3" />}
          >
            {t('aiChat.chart.viewLarger')}
          </ActionButton>
          {query && <ChartActions query={query} captured={capturedAt ? { at: capturedAt } : undefined} />}
        </div>
        {width > 0 && <Plot chart={chart} width={width - 26} height={narrow ? 140 : 220} />}
        <Legend chart={chart} max={narrow ? 3 : 10} />
        <CapturedMark at={capturedAt} />
        {large && (
          <Dialog
            title={chart.title}
            subtitle={<span className="font-mono text-t1">{chart.promql}</span>}
            size="lg"
            zIndex={1400}
            onClose={() => setLarge(false)}
            testId="chat-chart-large"
            footer={<ActionButton size="small" className="hit-area-40" onClick={() => setLarge(false)}>{t('common.close')}</ActionButton>}
          >
            <LargePlot chart={chart} />
            {common && <p className="mt-2 text-t1 text-fg-neutral-muted">{common}</p>}
          </Dialog>
        )}
      </Box>
    </div>
  )
}

function LargePlot({ chart }: { chart: ChatChartData }) {
  const { ref, width } = useWidth<HTMLDivElement>()
  return (
    <div ref={ref}>
      {width > 0 && <Plot chart={chart} width={width} height={360} />}
      <Legend chart={chart} max={chart.series.length} />
    </div>
  )
}

// Every graph of a message's tool calls, in call order, each with its query when the call ran a known one.
export function ChatCharts({ toolCalls, capturedAt }: { toolCalls?: unknown[]; capturedAt?: string }) {
  const charts = chartCallsOf(toolCalls)
  if (charts.length === 0) return null
  return (
    <div data-testid="chat-charts">
      {charts.map(({ chart, call }, i) => <ChatChart key={`${chart.promql}-${i}`} chart={chart} query={chartQueryOf(call)} capturedAt={capturedAt} />)}
    </div>
  )
}

export function StoredTable({ values }: { values: StoredValues }) {
  const { t } = useTranslation()
  return (
    <div className="mt-1 max-h-60 overflow-auto text-t1 text-fg-neutral" data-testid="chat-call-values" data-kind={values.kind}>
      {values.kind === 'table' && (
        <Table size="dense" className="text-t1!">
          <thead><tr>{values.head.map((h) => <th key={h} className="px-1 text-left text-fg-neutral-muted">{t(`aiChat.call.head.${h}`, h)}</th>)}</tr></thead>
          <tbody>{values.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className="px-1 font-mono break-all">{c}</td>)}</tr>)}</tbody>
        </Table>
      )}
      {values.kind === 'logs' && values.lines.map((l, i) => <div key={i} className="font-mono break-all"><span className="text-fg-neutral-muted">{l.time} </span>{l.line}</div>)}
      {values.kind === 'traces' && (
        <Table size="dense" className="text-t1!">
          <thead><tr><th className="px-1 text-left text-fg-neutral-muted">{t('aiChat.call.head.trace')}</th><th className="px-1 text-left text-fg-neutral-muted">{t('aiChat.call.head.spans')}</th><th className="px-1 text-left text-fg-neutral-muted">ms</th></tr></thead>
          <tbody>{values.traces.map((r) => <tr key={r.id}><td className="px-1 font-mono">{r.id}</td><td className="px-1">{r.spans}</td><td className="px-1">{r.ms}</td></tr>)}</tbody>
        </Table>
      )}
      {values.more > 0 && <p className="text-fg-neutral-muted">{t('aiChat.call.more', { count: values.more })}</p>}
    </div>
  )
}

function CallCard({ call, query, capturedAt }: { call: unknown; query: ChatChartQuery; capturedAt?: string }) {
  const { t } = useTranslation()
  const modules = useModulesOn()
  const { has, namespacesOn } = usePermission()
  // the call's own Explore link must still be one this person may open here, as ChatExploreLinks asks
  if (exploreLinksShown(exploreLinksOf(call), modules, has, namespacesOn).length === 0) return null
  const values = storedValuesOf(call, query)
  if (!values) return null
  const title = query.title || query.expr
  return (
    <Box padding="sm" className="not-prose mt-3" data-testid="chat-call">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-[1_1_10rem] truncate text-xs font-semibold text-fg-neutral" title={query.expr}>{title}</span>
        <ChartActions query={query} captured={capturedAt ? { at: capturedAt } : undefined} />
      </div>
      <StoredTable values={values} />
      <CapturedMark at={capturedAt} />
      <span className="sr-only">{t('aiChat.call.storedValue')}</span>
    </Box>
  )
}

// Every read of an answer that is no graph (a table of values, log lines, a trace search), drawn from its saved result,
// each with the module actions. Nothing while no module on has an action: the answer is drawn as it was before them.
export function ChatCalls({ toolCalls, capturedAt }: { toolCalls?: unknown[]; capturedAt?: string }) {
  const actions = useChatChartActions()
  if (actions.length === 0 || !toolCalls?.length) return null
  const cards = toolCalls
    .filter((c) => !(c as { chart?: unknown } | null)?.chart)
    .map((call) => ({ call, query: callQueryOf(call) }))
    .filter((c): c is { call: unknown; query: ChatChartQuery } => c.query !== null && c.query.kind !== 'timeseries' && c.query.kind !== 'traces')
  if (cards.length === 0) return null
  return (
    <div data-testid="chat-calls">
      {cards.map(({ call, query }, i) => <CallCard key={`${query.expr}-${i}`} call={call} query={query} capturedAt={capturedAt} />)}
    </div>
  )
}
