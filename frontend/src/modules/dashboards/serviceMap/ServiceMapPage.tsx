import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { PageHead } from '@/components/ui/PageHead'
import { ResultSection } from '@/components/ui/ResultSection'
import { ActionButton } from '@/components/ui/ActionButton'
import { Network, RefreshCw } from '@/components/ui/icons'

import { api, isForbiddenError } from '@/services/api'
import { GRAPH_TIMEOUT_MS } from '@/services/api/topology'
import { useCluster } from '@/contexts/ClusterContext'
import Select from '@/components/ui/Select'
import { useAIContext } from '@/hooks/useAIContext'
import '../strings'
import { GraphDrawing } from '../panels/NodeGraphPanel'
import { readCalls, type CallsAnswer } from '../panels/consoleReads'
import { GRAPH_EVERY_MS } from '../panels/listKinds'
import { graphShown, layoutOf } from '../panels/nodeGraph'
import { NoCalls } from '../panels/graphNotes'
import { SelfNote } from '../panels/selfRead'
import type { PanelViewer } from '../panelState'
import { errorText } from '../variableState'
import { failureFields } from '@/utils/aiContext/readFailure'
import { SERVICE_MAP_RANGES, defaultGraphOptions, rangeOf } from './serviceMap'
import { useHeldWindow } from './heldWindow'

// /service-map: who calls whom in one namespace, drawn by the node graph panel's own drawing from the same read (the
// Resource Graph route with include=calls: the traces' service graph metrics and Hubble's, from the cluster's Prometheus,
// as the signed-in person). Nothing is read until a namespace is chosen; the choice and the window are in the address.
export default function ServiceMapPage() {
  const { t } = useTranslation()
  const { currentCluster: cluster } = useCluster()
  const [params, setParams] = useSearchParams()
  const namespace = params.get('namespace') ?? ''
  const range = rangeOf(params.get('range'))
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    if (value === '') next.delete(key)
    else next.set(key, value)
    setParams(next, { replace: true })
  }
  const namespaces = useQuery({ queryKey: ['dashboards', 'servicemap', 'namespaces', cluster], queryFn: () => api.getNamespaces(), enabled: !!cluster, retry: false, staleTime: 60_000 })
  const names = useMemo(() => (namespaces.data ?? []).map((n) => n.name).sort(), [namespaces.data])
  // the window is cut to whole minutes: the key changes once a minute at most, and only a press of "Read again" asks sooner
  const { window, renew } = useHeldWindow(range)
  const askable = namespace !== '' && !!cluster
  const read = useQuery<CallsAnswer | null>({
    queryKey: ['dashboards', 'servicemap', cluster, namespace, range, window.start, window.end],
    queryFn: ({ signal }) => readCalls(cluster, namespace, window, signal, GRAPH_TIMEOUT_MS),
    enabled: askable,
    retry: false,
    staleTime: GRAPH_EVERY_MS,
    refetchOnWindowFocus: false,
  })
  const reread = () => { if (!renew()) void read.refetch() }
  const opts = useMemo(defaultGraphOptions, [])
  // what the person picked or switched on in the drawing (a name and a flag, no numbers), told to the floating chat
  const [viewer, setViewer] = useState<PanelViewer | undefined>(undefined)
  const calls = read.data === undefined ? undefined : read.data ?? OFF
  const layout = calls && calls.available ? layoutOf(calls, opts) : undefined
  const shown = graphShown({ askable, namespace, calls, layout, active: true, loading: read.isLoading, error: read.error })
  // the floating chat is told the namespace, the window and what is drawn: counts only, never a call's name
  // the call read's failure says why (refused, past the limit, failed) as the note beside the map does; the namespace list's failure, shown above the body, is told with it
  const readFailed = read.error && shown.reason ? { state: shown.state, reason: shown.reason } : null
  // a source that was not read is told with its reason: 0 calls without one is not "no calls"
  const unread = shown.graph_unread ?? []
  const nothingRead = unread.length > 0 && !calls?.sources.some((s) => s.read)
  const unreadNote = unread.length > 0 ? `; not read: ${unread.join('; ')}` : ''
  const state = !askable ? 'no_namespace' : readFailed ? readFailed.state : read.error ? 'failed' : !calls ? 'loading' : !calls.available ? `off: ${calls.reason || 'off'}` : nothingRead ? 'calls not read' : `${layout?.nodes.length ?? 0} services, ${layout?.edges.length ?? 0} calls`
  const merged = shown.graph_merged_by_name ? '; calls of same-named services of other namespaces are counted together' : ''
  const doubts = `${shown.graph_cut ? '; the calls were cut at the limit, there may be more' : ''}${shown.graph_lines_unread ? `; failed calls of ${shown.graph_lines_unread} lines not read` : ''}`
  const namespacesFailed = namespaces.isError ? failureFields('namespaces', namespaces.error) : null
  const failedNote = [readFailed ? `${readFailed.state}: ${readFailed.reason}` : '', namespacesFailed ? `namespaces: ${errorText(namespaces.error)}` : ''].filter(Boolean).join('; ')
  useAIContext({
    source: 'base',
    summary: `Service map of cluster ${cluster}: ${state}${unreadNote}${merged}${doubts}${failedNote ? ` (${failedNote})` : ''}`,
    data: { screen: 'service-map', cluster, namespace, range, state, ...(unread.length > 0 ? { unread } : {}), ...(merged ? { merged_by_name: true } : {}), ...(shown.graph_cut ? { calls_cut: true } : {}), ...(shown.graph_lines_unread ? { lines_failures_not_read: shown.graph_lines_unread } : {}), ...(readFailed ? { reason: readFailed.reason } : {}), ...namespacesFailed, ...(viewer ? { viewer } : {}) },
  }, [cluster, namespace, range, state, unreadNote, merged, doubts, failedNote, viewer])
  return (
    <div className="flex flex-col gap-4" data-testid="service-map-page">
      <PageHead
        className="items-center"
        title={<span className="flex items-center gap-3"><Network aria-hidden className="h-7 w-7 text-fg-neutral-muted" />{t('dashboards.serviceMap.title')}</span>}
        description={t('dashboards.serviceMap.about')}
        actions={askable && (
          <ActionButton hcPrimary onClick={reread} loading={read.isFetching} disabled={read.isFetching} prefixIcon={<RefreshCw size={14} aria-hidden />} data-testid="service-map-refresh">{t('dashboards.serviceMap.refresh')}</ActionButton>
        )}
      />
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <div className="flex items-center gap-2">
          <span>{t('dashboards.serviceMap.namespace')}</span>
          <Select
            size="xsmall"
            className="w-48"
            value={namespace}
            onChange={(v) => set('namespace', v)}
            options={[
              { value: '', label: t('dashboards.serviceMap.choose'), testId: 'service-map-namespace-choose' },
              ...(namespace !== '' && !names.includes(namespace) ? [{ value: namespace, label: namespace, testId: 'service-map-namespace-option' }] : []),
              ...names.map((n) => ({ value: n, label: n, testId: 'service-map-namespace-option' })),
            ]}
            ariaLabel={t('dashboards.serviceMap.namespace')}
            testId="service-map-namespace"
          />
        </div>
        <div className="flex items-center gap-2">
          <span>{t('dashboards.serviceMap.range')}</span>
          <Select
            size="xsmall"
            className="w-[9rem]"
            value={range}
            onChange={(v) => set('range', v === '1h' ? '' : v)}
            options={SERVICE_MAP_RANGES.map((r) => ({ value: r, label: t(`dashboards.serviceMap.ranges.${r}`) }))}
            ariaLabel={t('dashboards.serviceMap.range')}
            testId="service-map-range"
          />
        </div>
      </div>
      {namespaces.isError && (isForbiddenError(namespaces.error)
        ? <p className="text-xs text-fg-critical" data-testid="service-map-namespaces-refused">{t('dashboards.serviceMap.namespacesRefused', { reason: errorText(namespaces.error) })}</p>
        : <p className="text-xs text-fg-critical" data-testid="service-map-namespaces-failed">{t('dashboards.serviceMap.namespacesFailed', { reason: errorText(namespaces.error) })}</p>)}
      <div className="min-h-[24rem] flex-1" data-testid="service-map-body">
        {!askable ? (
          <ResultSection size="small" className="items-start px-0 text-left" title={t('dashboards.serviceMap.pick')} data-testid="service-map-pick" />
        ) : read.error ? (
          <SelfNote tone={shown.state === 'limited' ? 'quiet' : 'failed'} text={shown.state === 'refused' ? t('dashboards.lists.refused', { reason: shown.reason }) : t('dashboards.lists.failed', { reason: shown.reason })} testId="service-map-error">
            {shown.state !== 'refused' && <ActionButton size="xsmall" onClick={reread} data-testid="service-map-retry">{t('dashboards.issue.retry')}</ActionButton>}
          </SelfNote>
        ) : !calls ? (
          <LoadingSection label={t('dashboards.panel.loading')} testId="service-map-loading" />
        ) : !calls.available ? (
          <SelfNote tone="quiet" text={t(`dashboards.lists.graph.reason.${calls.reason || 'off'}`, { defaultValue: t('dashboards.lists.graph.reason.failed') })} testId="service-map-unavailable" />
        ) : !layout || layout.nodes.length === 0 ? (
          <NoCalls calls={calls} testId="service-map-none" />
        ) : (
          <div className="h-[32rem]"><GraphDrawing layout={layout} calls={calls} onViewer={setViewer} /></div>
        )}
      </div>
    </div>
  )
}

const OFF: CallsAnswer = { available: false, reason: 'off', sources: [], paths: [], suspects: [], edges: [], edges_total: 0 }
