import { useCallback, useMemo, useState } from 'react'
import type { EditFacts } from '../../access'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, type ClusterFeatures } from '@/services/api'
import { useCluster } from '@/contexts/ClusterContext'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import { retryUnlessTimedOut } from '@/services/queryDefaults'
import type { Variable } from '../../model'
import { makeVariableFetcher, type PanelContext } from '../../queries'
import { resolveSpecRange, type SpecTime } from '../../timeRange'
import { clusterOf, resolveVariables, toScope } from '../../variableState'
import { utcOffsetSec } from '../../layout'

// What the panel editor's preview reads against: the dashboard's cluster, its variables with the values they start on
// and its time range, worked out as the dashboard view works them out (the same kept variable reads, so a list the
// view has just read is not read again). The moment of "now" is fixed when the editor opens and moves only when the
// person presses Run, so a range such as the last hour does not slide under a query nobody changed.

export interface PreviewContext {
  variables: Variable[]
  time: { from: string; to: string }
  timezone?: string
  // the dashboard's week start, fiscal year and now delay, which the range reads as the view does
  timeSpec?: SpecTime
  // what the person had chosen in the view the editor was opened from (var-*); none from the editor page
  selections?: Record<string, string[]>
  // the cluster the dashboard is set to ("*": the one the viewer picks)
  scopeCluster: string
  dashboardId?: string
  // what the service says of who may change it; none for a new one or one moving to another cluster
  savedDashboard?: EditFacts
  title: string
}

export type PreviewCtx = Omit<PanelContext, 'widthPx'>

export interface Preview {
  // none until the range and the variables are worked out: nothing is read before
  ctx: PreviewCtx | null
  cluster: string
  // moves "now" and reads again
  refresh: () => void
}

export function usePreview(c: PreviewContext): Preview {
  const queryClient = useQueryClient()
  const { currentCluster } = useCluster()
  const clusters = useClusterList()
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  const [nowMs, setNowMs] = useState(() => Date.now())
  const timezone = c.timezone ?? ''
  const resolved = useMemo(() => resolveSpecRange(c.time, nowMs, timezone, c.timeSpec), [c.time.from, c.time.to, nowMs, timezone, c.timeSpec?.weekStart, c.timeSpec?.fiscalYearStartMonth, c.timeSpec?.nowDelay]) // eslint-disable-line react-hooks/exhaustive-deps
  const rows = useMemo(() => (clusters.data ?? []).map((x) => ({ id: x.id, name: x.display_name || x.id })), [clusters.data])
  const builtIns = useMemo(() => ({ __dashboard: c.title, __user: me.data?.email || me.data?.name || '' }), [c.title, me.data])
  const fetcher = useMemo(() => makeVariableFetcher((key, read) => queryClient.fetchQuery({ queryKey: key, queryFn: read, staleTime: 60_000, retry: retryUnlessTimedOut(1) })), [queryClient])
  const variablesKey = JSON.stringify(c.variables)
  const byTime = c.variables.some((v) => v.refresh === 'timeRange')
  const varRange = resolved && byTime ? [Math.floor(resolved.fromMs / 60_000), Math.floor(resolved.toMs / 60_000)] : [c.time.from, c.time.to]
  const vars = useQuery({
    queryKey: ['dashboards', 'variables', 'editor', c.dashboardId ?? '', variablesKey, JSON.stringify(c.selections ?? {}), varRange, rows, currentCluster, builtIns],
    queryFn: () => resolveVariables(c.variables, {
      fromMs: resolved?.fromMs ?? nowMs - 3_600_000, toMs: resolved?.toMs ?? nowMs, clusters: rows,
      scopeCluster: c.scopeCluster, selectedCluster: currentCluster, selections: c.selections ?? {}, builtIns,
    }, fetcher),
    enabled: !!resolved && (clusters.isFetched || c.scopeCluster !== '*'),
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: Infinity,
  })
  const resolvedVars = useMemo(() => vars.data ?? [], [vars.data])
  const cluster = clusterOf(resolvedVars, { scopeCluster: c.scopeCluster, selectedCluster: currentCluster })
  const scope = useMemo(() => ({ variables: toScope(resolvedVars, true), fromMs: resolved?.fromMs ?? 0, toMs: resolved?.toMs ?? 0, builtIns }), [resolvedVars, resolved?.fromMs, resolved?.toMs, builtIns])
  // the features answer the screens hold (its key, so no read of its own), asked by the cluster's name
  const features = useQuery({ queryKey: ['cluster-features', cluster], queryFn: () => api.getClusterFeatures(cluster), enabled: !!cluster, staleTime: 5 * 60 * 1000, retry: false })
  const scrapeIntervals = (features.data as ClusterFeatures | undefined)?.prometheus?.scrapeIntervals
  const ctx = useMemo<PreviewCtx | null>(() => (!resolved || !vars.data ? null : {
    cluster, range: `${c.time.from}|${c.time.to}`, fromMs: resolved.fromMs, toMs: resolved.toMs, scope,
    utcOffsetSec: utcOffsetSec(timezone, resolved.toMs), dashboard: c.dashboardId, scrapeIntervals,
  }), [resolved, vars.data, cluster, c.time.from, c.time.to, scope, timezone, c.dashboardId, scrapeIntervals])
  const refresh = useCallback(() => setNowMs(Date.now()), [])
  return { ctx, cluster, refresh }
}
