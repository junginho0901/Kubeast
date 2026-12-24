import { useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Waypoints } from 'lucide-react'

import { useCluster } from '@/contexts/ClusterContext'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import { useAIContext } from '@/hooks/useAIContext'
import '../strings'
import { queryApi } from '../api'
import { dashboardQueries, traceKey } from '../queries'
import { statusOf } from '../panelState'
import { errorText } from '../variableState'
import SpanLinks from '../links/SpanLinks'
import ValueLinks from '../links/ValueLinks'
import TraceWaterfall from './TraceWaterfall'
import ProfileLink from './ProfileLink'
import { traceLayer, type SpanLinksState, type TraceViewState } from './traceLayer'
import { TRACE_SPANS_ASKED } from './waterfallWindow'
import type { PathState } from './criticalPath'
import { traceClusterOf, traceIdOf, withoutTrace } from './traceParam'
import { traceReadView } from './traceReadView'
import { formatTime } from '@/utils/time'
import { addressNamespace } from '../explore/exploreAddress'

/**
 * One trace read on a cluster and drawn as a waterfall, or why it is not: the trace drawer's body. It reads through the
 * query routes as the person (the same namespaces as a traces panel), once, while it is drawn.
 */
export function TraceView({ cluster, traceId, namespace }: { cluster: string; traceId: string; namespace?: string }) {
  const { t } = useTranslation()
  // a span's links lead to the console's screens (logs, metrics, a pod's drawer), which read the cluster selected in it: none for a trace of another
  const { currentCluster } = useCluster()
  const elsewhere = !!currentCluster && !!cluster && cluster !== currentCluster
  const read = useQuery({
    queryKey: traceKey(cluster, traceId, undefined, namespace),
    queryFn: ({ signal }) => dashboardQueries.run(() => queryApi.trace(cluster, traceId, signal, undefined, namespace)),
    enabled: !!cluster,
    retry: false,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  })
  // "Read the rest" asks the same route once more for up to 2000 spans; it is made on the press only and ends with the drawer
  const [rest, setRest] = useState(false)
  const readRest = useQuery({
    queryKey: [...traceKey(cluster, traceId, undefined, namespace), 'spans', TRACE_SPANS_ASKED],
    queryFn: ({ signal }) => dashboardQueries.run(() => queryApi.trace(cluster, traceId, signal, undefined, namespace, undefined, undefined, TRACE_SPANS_ASKED)),
    enabled: !!cluster && rest,
    retry: false,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  })
  // what the floating chat is told: the read's state and, while a span's panel is open, that span and its links' state
  const [open, setOpen] = useState<SpanLinksState | null>(null)
  const [valueLinks, setValueLinks] = useState(0)
  const [path, setPath] = useState<PathState | null>(null)
  const view = traceReadView({ cluster, hasData: !!read.data, failed: !!read.error, notFound: !!read.error && statusOf(read.error) === 404 })
  const state: TraceViewState = view === 'stale' ? 'shown' : view
  const reason = state === 'failed' ? errorText(read.error) : undefined
  // the longer read replaces the first once it is in; until then (and if it fails) the first stays on screen
  const trace = rest && readRest.data ? readRest.data : read.data
  const restCount = read.data && read.data.truncated && read.data.source !== 'file' ? Math.min(TRACE_SPANS_ASKED, read.data.total - read.data.hidden) - read.data.spans.length : 0
  const layer = useMemo(
    () => traceLayer({ cluster, traceId, state, reason, trace, open, valueLinks, criticalPath: path, rest: rest ? (readRest.isFetching ? 'reading' : readRest.isError ? 'failed' : 'read') : undefined }),
    [cluster, traceId, state, reason, trace, open, valueLinks, path, rest, readRest.isFetching, readRest.isError],
  )
  useAIContext(layer, [layer])
  if (!cluster) return <p className="text-sm text-slate-400" data-testid="trace-view-no-cluster">{t('dashboards.traces.noCluster')}</p>
  if (view === 'not_found') return <p className="text-sm text-slate-400" data-testid="trace-view-not-found">{t('dashboards.traces.notFound')}</p>
  if (view === 'failed') return <p className="text-sm text-notice-text-failed" role="alert" data-testid="trace-view-error">{t('dashboards.traces.failed', { reason: errorText(read.error) })}</p>
  if (!read.data) return <p className="text-sm text-slate-400" data-testid="trace-view-loading">{t('dashboards.traces.loading')}</p>
  return (
    <div className="flex h-[60vh] min-h-0 flex-col gap-1">
      <div className="flex items-center gap-2 text-xs text-slate-400">
        <button type="button" className="h-8 rounded-md border border-hairline px-2 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-primary-400" data-testid="trace-view-reload" onClick={() => { void read.refetch(); if (rest) void readRest.refetch() }}>{t('dashboards.traces.readAgain')}</button>
        {restCount > 0 && !(rest && readRest.data) && (
          <button type="button" className="h-8 rounded-md border border-hairline px-2 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-primary-400" data-testid="trace-view-read-rest" disabled={rest && readRest.isFetching} aria-busy={rest && readRest.isFetching} onClick={() => { if (rest) void readRest.refetch(); else setRest(true) }}>
            {rest && readRest.isFetching ? t('dashboards.traces.loading') : t('dashboards.traces.readRest', { count: restCount })}
          </button>
        )}
        {rest && readRest.isError && <span role="alert" className="text-notice-text-failed" data-testid="trace-view-rest-failed">{t('dashboards.traces.failed', { reason: errorText(readRest.error) })}</span>}
        {view === 'stale' && <span role="alert" className="text-notice-text-failed" data-testid="trace-view-stale">{t('dashboards.traces.readAgainFailed', { reason: errorText(read.error), time: formatTime(new Date(read.dataUpdatedAt).toISOString()) })}</span>}
      </div>
      <div className="min-h-0 flex-1">
      <TraceWaterfall
        trace={trace ?? read.data}
        maxSpans={TRACE_SPANS_ASKED}
        onPath={setPath}
        cluster={cluster}
        store={namespace ? { namespace } : undefined}
        renderSpanActions={elsewhere ? undefined : (span) => (
          <>
            <SpanLinks key={span.spanId} span={span} traceId={read.data.traceId} cluster={cluster} onState={setOpen} />
            <ValueLinks key={`${span.spanId}-values`} span={span} cluster={cluster} onCount={setValueLinks} />
            <ProfileLink key={`${span.spanId}-profiles`} span={span} cluster={cluster} />
          </>
        )}
      />
      </div>
    </div>
  )
}

// The trace view over any screen while the dashboards module is on: ?trace=<trace ID> (traceParam.ts) opens it on the
// cluster selected in the console, as ?detail= opens the resource drawer; closing it takes the parameter out.
export default function TraceDrawer() {
  const { t } = useTranslation()
  const location = useLocation()
  const navigate = useNavigate()
  const { currentCluster } = useCluster()
  const clusters = useClusterList()
  const id = traceIdOf(location.search)
  const cluster = traceClusterOf(location.search) || currentCluster
  if (!id) return null
  // opened over Explore on a link of one namespace: the trace is read through that namespace's route, as the page's reads are
  const namespace = location.pathname === '/explore' ? addressNamespace(new URLSearchParams(location.search), 'tempo').namespace : ''
  const close = () => navigate({ pathname: location.pathname, search: withoutTrace(location.search), hash: location.hash })
  const clusterName = clusters.data?.find((c) => c.id === cluster)?.display_name || cluster
  return (
    <ModalFrame
      title={t('dashboards.traces.drawer', { id })}
      subtitle={cluster ? t('dashboards.traces.drawerCluster', { cluster: clusterName }) : undefined}
      icon={<Waypoints aria-hidden className="h-5 w-5" />}
      size="lg"
      body="scroll"
      onClose={close}
      footer={<button type="button" className={modalButton.primary} onClick={close} data-testid="trace-drawer-close">{t('dashboards.traces.close')}</button>}
      testId="trace-drawer"
    >
      <TraceView key={`${cluster}/${id}/${namespace}`} cluster={cluster} traceId={id} namespace={namespace || undefined} />
    </ModalFrame>
  )
}
