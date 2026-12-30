import { useCallback, useMemo, useRef, useState } from 'react'
import { useQueries } from '@tanstack/react-query'

import { useObsSources } from '@/hooks/useObsSources'
import type { LogSearchResult } from '@/services/api/types'
import type { AnnotationMark } from './annotations'
import { queryApi } from './api'
import { GRAFANA_MARKS_MAX, grafanaAnnotationsOf, logMarksOf, panelTakes, planGrafanaReads, seriesMarksOf, type AnnotationContext, type AnnotationMarks, type AnnotationRead, type GrafanaAnnotation, type ReadPlan } from './grafanaAnnotations'
import type { Dashboard } from './model'
import { dashboardQueries, panelView, runRequest, type RequestResult } from './queries'
import { useLogStore } from './useLogStore'

const EMPTY: AnnotationMark[] = []
const NO_PLAN: ReadPlan = { reads: [], over: [], skipped: [] }

type Answer = RequestResult | LogSearchResult

/**
 * The query of one annotation. Its key is the query as written with the variables' values (the time's own variables left
 * out), the range cut to the minute (the start counted from the end's minute, so both move at the same refresh) and the
 * step. It is read again only when that key changes (the range moved by the dashboard's refresh or by hand) or on
 * Refresh, as a panel's read is: nothing asks on a timer of its own. Its reads
 * wait behind the panels' and hold few places at once. `asking` is off while the tab is hidden.
 */
export function grafanaReadOptions(read: AnnotationRead, ctx: AnnotationContext, { asking }: { asking: boolean }) {
  const { annotation: a, request: r, panel } = read
  const view = panelView(panel, ctx)
  const step = r.kind === 'prometheus' ? r.step : 0
  const held = r.kind === 'prometheus' ? r.namespaces?.join(',') ?? '' : ''
  const queryKey = ['dashboards', 'annotation-queries', 'grafana', ctx.dashboard ?? '', a.index, a.store, held, view, Math.ceil((ctx.fromMs - (ctx.toMs % 60_000)) / 60_000), Math.floor(ctx.toMs / 60_000), step]
  return {
    queryKey,
    queryFn: ({ signal }: { signal?: AbortSignal }): Promise<Answer> => (r.kind === 'prometheus'
      ? runRequest(r, signal, true)
      // one read of the newest lines, not a panel's walk through the range in windows
      : dashboardQueries.run(() => queryApi.logql(r.cluster, r.expr, r.start, r.end, GRAFANA_MARKS_MAX, signal, r.dashboard, r.namespace, r.origin, r.source), false, undefined, true)),
    enabled: asking,
    staleTime: Infinity,
    refetchInterval: false as const,
    retry: false as const,
  }
}

/** The part of a key that says what is asked, without the minute: the same view while only the range moves. */
export const viewOf = (queryKey: readonly unknown[]): string => JSON.stringify(queryKey.slice(0, 8))

/**
 * The lines of each annotation: those of its answer, or, while the next minute of the same view is being read, the ones
 * drawn before (useQueries hands a new key no earlier data). A read that failed, and another view, keep none.
 */
export function linesOfReads(reads: AnnotationRead[], results: { data?: Answer; isError?: boolean }[], views: string[], before: ReadonlyMap<string, AnnotationMarks>, fromMs: number, toMs: number): Map<string, AnnotationMarks> {
  const out = new Map<string, AnnotationMarks>()
  reads.forEach((read, i) => {
    const answer = results[i]?.data
    const own = answer ? marksOfAnswer(read, answer, fromMs, toMs) : results[i]?.isError ? undefined : before.get(views[i])
    if (own) out.set(views[i], own)
  })
  return out
}

export function marksOfAnswer(read: AnnotationRead, answer: Answer, fromMs: number, toMs: number): AnnotationMarks {
  const { annotation: a, request: r } = read
  if (r.kind === 'prometheus') {
    const series = answer as RequestResult
    const out = seriesMarksOf(a, series.frames ?? [], r.step, fromMs, toMs)
    // series the answer left out, and metrics the reader's namespaces have nothing of, are said beside the switch
    return { ...out, cut: out.cut || series.moreSeries > 0, ...(series.outOfScope ? { outOfScope: series.outOfScope } : {}) }
  }
  const logs = answer as LogSearchResult
  return logMarksOf(a, logs.lines ?? [], !!logs.truncated, fromMs, toMs)
}

export interface GrafanaAnnotationsState {
  marks: AnnotationMark[]
  // the annotations of the dashboard that are read from a store, and whether each is switched on
  annotations: GrafanaAnnotation[]
  isOn: (a: GrafanaAnnotation) => boolean
  toggle: (a: GrafanaAnnotation) => void
  over: GrafanaAnnotation[]
  skipped: ReadPlan['skipped']
  failed: { annotation: GrafanaAnnotation; error?: unknown }[]
  // by the annotation's index
  cut: ReadonlySet<number>
  wholeRange: ReadonlySet<number>
  outOfScope: ReadonlyMap<number, string[]>
  // no time series panel of the dashboard draws it
  undrawable: ReadonlySet<number>
}

/**
 * The Grafana annotations of the dashboard on screen. Each is asked by itself, so one that is refused or fails takes no
 * other line with it. `ctx` is null when the dashboard draws no marks (editing, embedded, not resolved yet).
 */
export function useGrafanaAnnotations(spec: Dashboard['spec'], ctx: Omit<AnnotationContext, 'logStore' | 'storesOff'> | null, cluster: string, { asking }: { asking: boolean }): GrafanaAnnotationsState {
  const annotations = useMemo(() => grafanaAnnotationsOf(spec), [spec])
  const [chosen, setChosen] = useState<Record<string, boolean>>({})
  const dashboard = ctx?.dashboard ?? ''
  const isOn = useCallback((a: GrafanaAnnotation) => chosen[`${dashboard}/${a.index}`] ?? a.enable, [chosen, dashboard])
  const toggle = useCallback((a: GrafanaAnnotation) => setChosen((c) => ({ ...c, [`${dashboard}/${a.index}`]: !(c[`${dashboard}/${a.index}`] ?? a.enable) })), [dashboard])
  const logStore = useLogStore(cluster)
  const sources = useObsSources(cluster, { metrics: false })
  const full: AnnotationContext | null = ctx && { ...ctx, logStore, logNames: sources.logs.names, scrapeIntervals: sources.scrapeIntervals, storesOff: { logs: sources.logs.state === 'off', traces: sources.traces.state === 'off' } }
  const plan = full && full.fromMs > 0 && full.toMs > full.fromMs && full.cluster ? planGrafanaReads(annotations, isOn, spec.panels ?? {}, full) : NO_PLAN
  const options = plan.reads.map((r) => grafanaReadOptions(r, full as AnnotationContext, { asking }))
  const results = useQueries({ queries: options })

  // the same lists again while the answers are the same ones, so a panel does not draw again for nothing
  const views = options.map((o) => viewOf(o.queryKey))
  const signature = JSON.stringify([full?.fromMs, full?.toMs, options.map((o, i) => [o.queryKey, results[i]?.dataUpdatedAt, results[i]?.isError])])
  const held = useRef<{ signature: string; annotations: GrafanaAnnotation[]; lines: Map<string, AnnotationMarks>; marks: AnnotationMark[]; cut: Set<number>; wholeRange: Set<number>; outOfScope: Map<number, string[]> } | null>(null)
  if (!held.current || held.current.signature !== signature || held.current.annotations !== annotations) {
    const lines = full ? linesOfReads(plan.reads, results, views, held.current?.lines ?? new Map(), full.fromMs, full.toMs) : new Map<string, AnnotationMarks>()
    const marks: AnnotationMark[] = []
    const cut = new Set<number>()
    const wholeRange = new Set<number>()
    const outOfScope = new Map<number, string[]>()
    plan.reads.forEach((read, i) => {
      const own = lines.get(views[i])
      if (!own) return
      marks.push(...own.marks)
      if (own.cut) cut.add(read.annotation.index)
      if (own.wholeRange) wholeRange.add(read.annotation.index)
      if (own.outOfScope) outOfScope.set(read.annotation.index, own.outOfScope)
    })
    marks.sort((a, b) => a.t - b.t)
    held.current = { signature, annotations, lines, marks: marks.length > 0 ? marks : EMPTY, cut, wholeRange, outOfScope }
  }
  const failed = plan.reads.flatMap((read, i) => {
    const result = results[i]
    if (result?.isError) return [{ annotation: read.annotation, error: result.error }]
    const unavailable = read.request.kind === 'prometheus' && !!(result?.data as RequestResult | undefined)?.unavailable
    return unavailable ? [{ annotation: read.annotation }] : []
  })
  const undrawable = useMemo(() => new Set(annotations.filter((a) => !Object.entries(spec.panels ?? {}).some(([name, p]) => panelTakes(name, p, a))).map((a) => a.index)), [annotations, spec.panels])
  return { marks: held.current.marks, annotations, isOn, toggle, over: plan.over, skipped: plan.skipped, failed, cut: held.current.cut, wholeRange: held.current.wholeRange, outOfScope: held.current.outOfScope, undrawable }
}
