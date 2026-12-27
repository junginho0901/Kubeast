import { useCallback, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { errorText } from './variableState'

import { api } from '@/services/api'
import { retryUnlessTimedOut } from '@/services/queryDefaults'
import type { PrometheusRangeSeries, TimelineResult } from '@/services/api/types'
import { queryApi } from './api'
import { handAnnotationsApi, handMarksWithPanels, notesKey, notesRange } from './handAnnotations'
import { dashboardQueries } from './queries'
import { hoursFor, marksOf, queryMarksOf, readsTimeline, timelineUnread, ANNOTATION_LAYERS, panelMarksMemo, type AnnotationConfig, type AnnotationKind, type AnnotationMark, type PanelMarks } from './annotations'
import type { Ext } from './model'

const EMPTY: AnnotationMark[] = []
const NONE: string[] = []

/** The marks each time series panel draws, the same lists again while the marks, the panels and the layers switched off are the same. */
export function usePanelMarks(marks: AnnotationMark[], panels: Record<string, { kind?: string; ext?: Ext }>, off: ReadonlySet<AnnotationKind>): PanelMarks {
  const memo = useMemo(() => panelMarksMemo(), [])
  return memo(marks, panels, off)
}

/**
 * Which annotation layers the person has switched off. A layer starts as the dashboard set it (`enable: false`) until the person
 * switches it; the choice lasts while the page is open and is no part of the dashboard.
 */
export function useAnnotationLayers(hidden: readonly AnnotationKind[]): { off: ReadonlySet<AnnotationKind>; toggle: (k: AnnotationKind) => void } {
  const [chosen, setChosen] = useState<Partial<Record<AnnotationKind, boolean>>>({})
  const off = useMemo(() => new Set(ANNOTATION_LAYERS.filter((k) => chosen[k] ?? hidden.includes(k))), [chosen, hidden])
  const toggle = useCallback((k: AnnotationKind) => setChosen((c) => ({ ...c, [k]: !(c[k] ?? hidden.includes(k)) })), [hidden])
  return { off, toggle }
}

type QueryAnswer = { expr: string; available: boolean; results: PrometheusRangeSeries[] }

/** The step of an annotation query: the range in about 240 steps, at least 15 s. */
export function queryStepFor(fromMs: number, toMs: number): number {
  return Math.max(15, Math.ceil((toMs - fromMs) / 1000 / 240))
}

/**
 * The marks of a dashboard's time series panels: one timeline read for the whole dashboard, shared by its panels, asked
 * again every 60 s while the tab is shown, and, when the dashboard lists annotation queries, one read of them (all in one
 * call, as the person, on the same 60 s); without `live` (refresh off or paused, or a range that ended) none is asked again. It asks only when the dashboard asked for annotations, one of its panels
 * is a time series and the dashboard's cluster is the one the console reads; a read that fails or is refused shows no marks.
 */
export function useAnnotations(...args: Parameters<typeof useAnnotationRead>): AnnotationMark[] {
  return useAnnotationRead(...args).marks
}

/** useAnnotations, with what the timeline answer says it did not read (timelineUnread): those marks are missing, not absent. */
export function useAnnotationRead(cfg: AnnotationConfig | null, on: boolean, fromMs: number, toMs: number, nowMs: number, cluster = '', dashboardId = '', live = true, endedAt = 0): { marks: AnnotationMark[]; unread: string[] } {
  const every = live ? 60_000 : (false as const)
  // with no timer a read that failed once would stay failed, so it is asked once more
  const retry = live ? (false as const) : 1
  const hours = hoursFor(fromMs, nowMs)
  const type = cfg?.events === 'warning' && !cfg.rollouts ? 'Warning' : undefined
  const valid = on && fromMs > 0 && toMs > fromMs
  // the dashboard's hand-written notes: the same read (and key) as the notes bar's, so the two are one request; a dashboard
  // with no notes feature (404) or no read permission (403) gives none and draws nothing
  const range = notesRange(fromMs, toMs)
  const notes = useQuery({
    queryKey: notesKey(dashboardId, range.from, range.to),
    queryFn: ({ signal }) => handAnnotationsApi.list(dashboardId, range.from, range.to, signal),
    enabled: dashboardId !== '' && valid,
    staleTime: 30_000,
    refetchInterval: every,
    refetchIntervalInBackground: false,
    retry,
  })
  const read = useQuery<TimelineResult>({
    queryKey: ['dashboards', 'annotations', cfg?.namespace ?? '', hours, type ?? '', ...(endedAt ? [endedAt] : [])],
    queryFn: () => (cfg?.namespace ? api.getNamespaceTimeline(cfg.namespace, hours, 500, type, true) : api.getClusterTimeline(hours, 500, type, true)),
    enabled: !!cfg && readsTimeline(cfg) && valid,
    staleTime: 60_000,
    refetchInterval: every,
    refetchIntervalInBackground: false,
    retry: live ? false : retryUnlessTimedOut(1),
  })
  const queries = cfg?.queries ?? []
  const step = queryStepFor(fromMs, toMs)
  const asked = useQuery<QueryAnswer[]>({
    queryKey: ['dashboards', 'annotation-queries', cluster, queries, Math.floor(fromMs / 60_000), Math.floor(toMs / 60_000), step],
    queryFn: async () => Promise.all(queries.map(async (expr) => {
      // both ends on the step, so people who opened the same range at different seconds ask the same read and share its answer
      const onStep = (ms: number) => Math.floor(ms / 1000 / step) * step
      const a = await dashboardQueries.run(() => queryApi.range(cluster, expr, onStep(fromMs), onStep(toMs), step, undefined, 'dashboard/timeseries'))
      return { expr, available: a.available, results: a.results ?? [] }
    })),
    enabled: !!cfg && queries.length > 0 && !!cluster && valid,
    staleTime: 60_000,
    refetchInterval: every,
    refetchIntervalInBackground: false,
    retry,
  })
  const marks = useMemo(() => {
    if (!on) return EMPTY
    const all: AnnotationMark[] = [
      ...(cfg && read.data ? marksOf(read.data, cfg, fromMs, toMs) : []),
      ...(cfg && asked.data ? queryMarksOf(asked.data, fromMs, toMs) : []),
      ...handMarksWithPanels(notes.data?.annotations, fromMs, toMs),
    ]
    if (all.length === 0) return EMPTY
    // not cut together: each source is cut already and each panel cuts its own list (marksForPanel), so the layer switches see every layer
    all.sort((a, b) => a.t - b.t)
    return all
  }, [cfg, on, read.data, asked.data, notes.data, fromMs, toMs])
  // a timeline read that failed with nothing held draws no marks: that is said too, not left looking like a quiet range
  const unread = useMemo(() => {
    if (!on || !cfg) return NONE
    if (read.data) return timelineUnread(read.data, cfg)
    return read.error && readsTimeline(cfg) ? [`timeline ${errorText(read.error)}`] : NONE
  }, [cfg, on, read.data, read.error])
  return { marks, unread }
}
