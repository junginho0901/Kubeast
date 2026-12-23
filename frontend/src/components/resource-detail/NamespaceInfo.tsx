import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, isForbiddenError } from '@/services/api'
import { Search } from 'lucide-react'
import { InfoSection, InfoRow, KeyValueTags, ConditionsTable, EventsSection, SummaryBadge, Th, NoneText, Tx, ObjectUnreadable } from './DetailCommon'
import { eventsNewestFirst, fmtRel, fmtTs } from './detailFormat'
import { useDetailLabel } from './useDetailLabel'
import { useDrawerFollowsEvents } from './useDrawerFollowsEvents'
import { useDrawerFollowsObject } from './useDrawerFollowsObject'
import { usePermission } from '@/hooks/usePermission'
import { namespacePodBadge, namespacePodsLayer } from './namespacePods'
import { ResourceLink } from './ResourceLink'
import { PodsReadNote } from './PodsReadNote'
import { usePrometheusQueries } from '@/hooks/usePrometheusQuery'
import { PrometheusSection, MetricCard } from './PrometheusMetrics'
import { useAIContext } from '@/hooks/useAIContext'
import { buildResourceLink } from '@/utils/resourceLink'
import { DescribeFailure, ListReadFailure } from './DescribeFailure'
import { failureText } from '@/utils/failureText'
import { promString } from '@/utils/promString'

interface Props { name: string }

export default function NamespaceInfo({ name }: Props) {
  const { t } = useTranslation()
  const tr = (k: string, fb: string, o?: Record<string, any>) => t(k, { defaultValue: fb, ...o })
  const dl = useDetailLabel()

  const [podFilter, setPodFilter] = useState('')
  const [podPage, setPodPage] = useState(1)

  const { data: nsDescribe, isLoading, isError, error } = useQuery({
    queryKey: ['namespace-describe', name],
    queryFn: () => api.describeNamespace(name),
    enabled: !!name,
  })
  // the answer reads a Namespace's events in that namespace (k8s-service DescribeNamespace)
  useDrawerFollowsEvents({ describeKey: ['namespace-describe', name], answer: nsDescribe, kind: 'Namespace', namespace: name, name })
  // The Namespaces page's watch when it is open, else one of this namespace. A grant limited to namespaces is refused a
  // watch of them (k8s-service leftToTheClustersRBAC): its drawer keeps the answer it opened with.
  const { clusterNamespaces } = usePermission()
  useDrawerFollowsObject({
    enabled: !!nsDescribe && !clusterNamespaces?.length,
    describeKey: ['namespace-describe', name],
    path: '/api/v1/namespaces',
    name,
  })

  const { data: resourceQuotas, error: quotasError } = useQuery({
    queryKey: ['namespace-rq', name],
    queryFn: () => api.getNamespaceResourceQuotas(name),
    enabled: !!name,
  })

  const { data: limitRanges, error: limitRangesError } = useQuery({
    queryKey: ['namespace-lr', name],
    queryFn: () => api.getNamespaceLimitRanges(name),
    enabled: !!name,
  })

  const { data: nsPods, error: podsError } = useQuery({
    queryKey: ['namespace-pods', name],
    queryFn: () => api.getNamespacePods(name),
    enabled: !!name,
  })

  // 플로팅 AI 위젯용 overlay — Namespace 상세 + ResourceQuotas/LimitRanges + Pods
  const aiSnapshot = useMemo(() => {
    if (!name) return null
    const desc = nsDescribe as
      | { status?: string; events?: Array<{ type?: string; reason?: string; message?: string; last_timestamp?: string }>; conditions?: Array<{ type?: string; status?: string }> }
      | undefined
    const podsArr = Array.isArray(nsPods) ? nsPods : []
    const rqArr = Array.isArray(resourceQuotas) ? resourceQuotas : []
    const lrArr = Array.isArray(limitRanges) ? limitRanges : []
    const { notRunning, byPhase, byStatus, items: podItems } = namespacePodsLayer(podsArr, name)
    const events = desc?.events ?? []
    const prefix = notRunning > 0 || (desc?.status && !/active/i.test(desc.status)) ? '⚠️ ' : ''
    const summary = `${prefix}Namespace ${name} — Pod: ${Array.isArray(nsPods) ? podsArr.length : '?'}${notRunning ? ` (NotRunning ${notRunning})` : ''}, RQ ${Array.isArray(resourceQuotas) ? rqArr.length : '?'}, LR ${Array.isArray(limitRanges) ? lrArr.length : '?'}, events ${events.length}`

    return {
      source: 'NamespaceInfo' as const,
      summary,
      data: {
        kind: 'Namespace',
        name,
        _link: buildResourceLink('Namespace', undefined, name),
        status: desc?.status,
        conditions: desc?.conditions?.slice(0, 6),
        // a list not read (on its way or failed) is no "0"
        pods_total: Array.isArray(nsPods) ? podsArr.length : null,
        pods_not_running: Array.isArray(nsPods) ? notRunning : null,
        pods_by_phase: byPhase,
        pods_by_status: byStatus,
        pods: podItems,
        resource_quotas: (rqArr as Array<{ name: string; hard?: Record<string, string>; used?: Record<string, string> }>)
          .slice(0, 5)
          .map((rq) => ({ name: rq.name, hard: rq.hard, used: rq.used })),
        limit_ranges: (lrArr as Array<{ name: string }>).slice(0, 5).map((l) => ({ name: l.name })),
        // a list that could not be read is not an empty one
        ...(podsError ? { pods_error: failureText(podsError) } : {}),
        ...(quotasError ? { resource_quotas_error: failureText(quotasError) } : {}),
        ...(limitRangesError ? { limit_ranges_error: failureText(limitRangesError) } : {}),
        recent_events: events.slice(0, 10),
      },
    }
  }, [name, nsDescribe, nsPods, resourceQuotas, limitRanges, podsError, quotasError, limitRangesError])

  useAIContext(aiSnapshot, [aiSnapshot])

  const sortedEvents = useMemo(() => eventsNewestFirst(nsDescribe?.events), [nsDescribe?.events])

  // Prometheus namespace-level metrics
  const promNsMetrics = usePrometheusQueries(
    ['namespace-detail', name],
    [
      { name: 'cpu', promql: `sum(rate(container_cpu_usage_seconds_total{namespace=${promString(name)},container!="",container!="POD"}[5m])) * 1000` },
      { name: 'memory', promql: `sum(container_memory_working_set_bytes{namespace=${promString(name)},container!="",container!="POD"})` },
      { name: 'pod_count', promql: `count(kube_pod_info{namespace=${promString(name)}})` },
      { name: 'restart_total', promql: `sum(kube_pod_container_status_restarts_total{namespace=${promString(name)}})` },
    ],
    { enabled: !!name },
  )

  const getNsMetricValue = (metricName: string): number | null => {
    const resp = promNsMetrics.data[metricName]
    if (!resp?.available || !resp.results?.length) return null
    return resp.results[0].value
  }

  const filteredPods = useMemo(() => {
    if (!Array.isArray(nsPods)) return []
    if (!podFilter.trim()) return nsPods
    const q = podFilter.toLowerCase()
    return nsPods.filter((p: any) => p.name.toLowerCase().includes(q) || (p.status || '').toLowerCase().includes(q) || (p.node || '').toLowerCase().includes(q))
  }, [nsPods, podFilter])

  const podPageSize = 10
  const podTotalPages = Math.max(1, Math.ceil(filteredPods.length / podPageSize))
  const pagedPods = filteredPods.slice((podPage - 1) * podPageSize, podPage * podPageSize)

  useEffect(() => {
    if (podPage > podTotalPages) {
      setPodPage(podTotalPages)
    }
  }, [podPage, podTotalPages])

  useEffect(() => {
    setPodPage(1)
  }, [podFilter, name])

  // CPU (millicores) and memory (bytes) requests and limits of the pods not finished, as the namespace's ResourceQuota
  // counts them used, and every pod per phase: the server sums them from its pages (pod_summary). The pod rows carry
  // no container resources, so the sum taken from them here read 0 before.
  const resourceSummary = useMemo(() => {
    const sum = nsDescribe?.pod_summary
    if (!sum) return null
    const fmtCpu = (m: number) => m >= 1000 ? `${(m / 1000).toFixed(2)} cores` : `${Math.round(m)}m`
    const fmtMem = (b: number) => b >= 1024 ** 3
      ? `${(b / 1024 ** 3).toFixed(2)} GiB`
      : `${(b / 1024 ** 2).toFixed(0)} MiB`
    return {
      cpuReq: fmtCpu(sum.cpu_requests_millicores),
      cpuLim: fmtCpu(sum.cpu_limits_millicores),
      memReq: fmtMem(sum.memory_requests_bytes),
      memLim: fmtMem(sum.memory_limits_bytes),
      podCount: sum.total,
      summedPods: sum.summed_pods ?? sum.total,
      phaseCounts: sum.phases ?? {},
    }
  }, [nsDescribe?.pod_summary])

  if (isLoading) return <p className="text-slate-400">{tr('namespaces.detail.loading', 'Loading...')}</p>
  if (isForbiddenError(error)) return <ObjectUnreadable kind="Namespace" name={name} />
  if (isError) return <DescribeFailure error={error} />
  if (!nsDescribe) return <p className="text-slate-400">{tr('namespaces.detail.notFound', 'Not found.')}</p>

  return (
    <>
      {/* Summary Badges */}
      <div className="flex flex-wrap items-center gap-2">
        <SummaryBadge label="Status" value={nsDescribe.status || '-'} color={nsDescribe.status === 'Active' ? 'green' : 'amber'} />
        <SummaryBadge label="Labels" value={Object.keys(nsDescribe.labels || {}).length} />
        <SummaryBadge label="Annotations" value={Object.keys(nsDescribe.annotations || {}).length} />
        <SummaryBadge label="Quotas" value={Array.isArray(resourceQuotas) ? resourceQuotas.length : '—'} />
        <SummaryBadge label="LimitRanges" value={Array.isArray(limitRanges) ? limitRanges.length : '—'} />
        <SummaryBadge label="Pods" value={Array.isArray(nsPods) ? nsPods.length : '—'} />
      </div>

      {/* Basic Info */}
      <InfoSection title={tr('namespaces.detail.basicInfo', 'Basic information')}>
        <div className="space-y-2">
          <InfoRow label="Name" value={nsDescribe.name} />
          <InfoRow label="Status" value={nsDescribe.status || '-'} />
          <InfoRow
            label="Created"
            value={nsDescribe.created_at ? `${fmtTs(nsDescribe.created_at)} (${fmtRel(nsDescribe.created_at)})` : '-'}
          />
          {nsDescribe.uid && <InfoRow label="UID" value={<span className="font-mono text-xs">{nsDescribe.uid}</span>} />}
          {nsDescribe.resource_version && <InfoRow label="Resource version" value={<span className="font-mono text-xs">{nsDescribe.resource_version}</span>} />}
          {nsDescribe.deletion_timestamp && <InfoRow label="Deletion timestamp" value={`${fmtTs(nsDescribe.deletion_timestamp)} (${fmtRel(nsDescribe.deletion_timestamp)})`} />}
        </div>
      </InfoSection>

      {/* Conditions */}
      <InfoSection title={tr('namespaces.detail.conditions', 'Conditions')}>
        <ConditionsTable conditions={nsDescribe.conditions || []} />
      </InfoSection>

      {(Array.isArray(nsDescribe.finalizers) && nsDescribe.finalizers.length > 0) ||
      (Array.isArray(nsDescribe.owner_references) && nsDescribe.owner_references.length > 0) ? (
        <InfoSection title="Lifecycle">
          <div className="space-y-2">
            {Array.isArray(nsDescribe.finalizers) && nsDescribe.finalizers.length > 0 && (
              <InfoRow label="Finalizers" value={<span className="font-mono text-xs break-all">{nsDescribe.finalizers.join(', ')}</span>} />
            )}
            {Array.isArray(nsDescribe.owner_references) && nsDescribe.owner_references.length > 0 && (
              <InfoRow
                label="Owner references"
                value={
                  <div className="text-xs text-slate-200 space-y-1">
                    {nsDescribe.owner_references.map((ref: any, idx: number) => (
                      <div key={`${ref.kind || 'Owner'}-${ref.name || idx}`}>
                        <span className="font-medium">{ref.kind || '-'}</span>/{ref.name || '-'}
                        {ref.controller ? ` ${dl('(controller)')}` : ''}
                      </div>
                    ))}
                  </div>
                }
              />
            )}
          </div>
        </InfoSection>
      ) : null}

      {/* Labels & Annotations */}
      <InfoSection title={tr('namespaces.detail.labels', 'Labels')}>
        <KeyValueTags data={nsDescribe.labels ?? undefined} />
      </InfoSection>
      <InfoSection title={tr('namespaces.detail.annotations', 'Annotations')}>
        <KeyValueTags data={nsDescribe.annotations ?? undefined} />
      </InfoSection>

      {resourceSummary && resourceSummary.podCount > 0 && (
        <InfoSection title="Resource summary (sum across {{n}} pods)" titleValues={{ n: resourceSummary.summedPods }}>
          {/* Phase 별 Pod count 배지 — Running 초록, Pending/Failed 등 amber/red */}
          <div className="flex flex-wrap gap-1.5 mb-2">
            {Object.entries(resourceSummary.phaseCounts).map(([phase, count]) => {
              const color = phase === 'Running' || phase === 'Succeeded'
                ? 'border-emerald-700 bg-emerald-900/20 text-emerald-300'
                : phase === 'Pending'
                ? 'border-amber-700 bg-amber-900/20 text-amber-300'
                : 'border-red-700 bg-red-900/20 text-red-300'
              return (
                <span key={phase} data-detail-chip="" className={`rounded-sm border px-2 py-0.5 text-xs ${color}`}>
                  {phase}: <span className="font-mono">{String(count)}</span>
                </span>
              )
            })}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-slate-400">
                <tr>
                  <Th className="text-left py-1">Resource</Th>
                  <Th className="text-left py-1">Requests</Th>
                  <Th className="text-left py-1">Limits</Th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                <tr className="text-slate-200"><td className="py-1 pr-2 font-mono"><Tx>CPU</Tx></td><td className="py-1 pr-2 font-mono">{resourceSummary.cpuReq}</td><td className="py-1 pr-2 font-mono">{resourceSummary.cpuLim}</td></tr>
                <tr className="text-slate-200"><td className="py-1 pr-2 font-mono"><Tx>Memory</Tx></td><td className="py-1 pr-2 font-mono">{resourceSummary.memReq}</td><td className="py-1 pr-2 font-mono">{resourceSummary.memLim}</td></tr>
              </tbody>
            </table>
          </div>
        </InfoSection>
      )}

      {/* Prometheus Real-time Namespace Metrics */}
      <PrometheusSection available={promNsMetrics.available} failure={promNsMetrics.failure} title="Real-time resource usage">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {getNsMetricValue('cpu') !== null && (
            <MetricCard label="CPU usage" value={getNsMetricValue('cpu')!} unit="m" thresholds={{ warn: 2000, danger: 4000 }} />
          )}
          {getNsMetricValue('memory') !== null && (
            <MetricCard
              label="Memory usage"
              value={getNsMetricValue('memory')! / (1024 * 1024 * 1024)}
              unit=" GiB"
              thresholds={{ warn: 8, danger: 16 }}
            />
          )}
          {getNsMetricValue('pod_count') !== null && (
            <MetricCard label="Pods" value={getNsMetricValue('pod_count')!} unit="" whole thresholds={null} />
          )}
          {getNsMetricValue('restart_total') !== null && (
            <MetricCard label="Total restarts" value={getNsMetricValue('restart_total')!} unit="" whole thresholds={{ warn: 10, danger: 50 }} />
          )}
        </div>
      </PrometheusSection>

      {/* Resource Quotas */}
      <InfoSection title={tr('namespaces.detail.resourceQuotas', 'ResourceQuotas')}>
        {Array.isArray(resourceQuotas) && resourceQuotas.length > 0 ? (
          <div className="space-y-3">
            {resourceQuotas.map(rq => (
              <div key={rq.name} data-detail-card="" className="border-t border-hairline pt-3">
                <p className="text-xs text-ink font-medium mb-2">{rq.name}</p>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs table-fixed min-w-[360px]">
                    <thead className="text-slate-400"><tr><Th className="text-left py-1 w-[40%]">Resource</Th><Th className="text-left py-1 w-[30%]">Used</Th><Th className="text-left py-1 w-[30%]">Hard</Th></tr></thead>
                    <tbody className="divide-y divide-slate-800">
                      {Object.keys(rq.hard ?? {}).sort().map(res => (
                        <tr key={res} className="text-slate-200">
                          <td className="py-1 pr-2 font-mono">{res}</td>
                          <td className="py-1 pr-2">{rq.used?.[res] || '-'}</td>
                          <td className="py-1 pr-2">{rq.hard[res]}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        ) : Array.isArray(resourceQuotas) ? <NoneText /> : <PodsReadNote pods={{ unread: true, error: quotasError }} list="ResourceQuotas" />}
        {Array.isArray(resourceQuotas) && quotasError ? <ListReadFailure error={quotasError} list="ResourceQuotas" /> : null}
      </InfoSection>

      {/* Limit Ranges */}
      <InfoSection title={tr('namespaces.detail.limitRanges', 'LimitRanges')}>
        {Array.isArray(limitRanges) && limitRanges.length > 0 ? (
          <div className="space-y-3">
            {limitRanges.map((lr: any) => (
              <div key={lr.name} data-detail-card="" className="border-t border-hairline pt-3">
                <p className="text-xs text-ink font-medium mb-2">{lr.name}</p>
                {lr.limits?.map((lim: any, li: number) => (
                  <div key={li} className="overflow-x-auto mb-2">
                    <p className="text-xs text-slate-400 mb-1"><Tx>Type</Tx>: {lim.type || '-'}</p>
                    <table className="w-full text-xs table-fixed min-w-[480px]">
                      <thead className="text-slate-400"><tr><Th className="text-left py-1 w-[20%]">Resource</Th><Th className="text-left py-1 w-[20%]">Min</Th><Th className="text-left py-1 w-[20%]">Max</Th><Th className="text-left py-1 w-[20%]">Default</Th><Th className="text-left py-1 w-[20%]">Default req</Th></tr></thead>
                      <tbody className="divide-y divide-slate-800">
                        {Object.keys({ ...lim.min, ...lim.max, ...lim.default, ...lim.default_request }).map(res => (
                          <tr key={res} className="text-slate-200">
                            <td className="py-1 pr-2 font-mono">{res}</td>
                            <td className="py-1 pr-2">{lim.min?.[res] || '-'}</td>
                            <td className="py-1 pr-2">{lim.max?.[res] || '-'}</td>
                            <td className="py-1 pr-2">{lim.default?.[res] || '-'}</td>
                            <td className="py-1 pr-2">{lim.default_request?.[res] || '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>
            ))}
          </div>
        ) : Array.isArray(limitRanges) ? <NoneText /> : <PodsReadNote pods={{ unread: true, error: limitRangesError }} list="LimitRanges" />}
        {Array.isArray(limitRanges) && limitRangesError ? <ListReadFailure error={limitRangesError} list="LimitRanges" /> : null}
      </InfoSection>

      {/* Pods */}
      <InfoSection
        title={Array.isArray(nsPods) ? 'Pods ({{n}})' : 'Pods'}
        titleValues={{ n: Array.isArray(nsPods) ? nsPods.length : 0 }}
        actions={
          <div className="relative">
            <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3 h-3 text-slate-500" />
            <input
              type="text"
              value={podFilter}
              onChange={e => setPodFilter(e.target.value)}
              placeholder={dl('Filter...')}
              className="h-8 pl-6 pr-2 text-xs bg-slate-800 border border-control rounded-lg text-ink placeholder-slate-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 w-36"
            />
          </div>
        }
      >
        {Array.isArray(nsPods) && nsPods.length > 0 ? (
          <div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs table-fixed min-w-[620px]">
                <thead className="text-slate-400"><tr><Th className="text-left py-2 w-[30%]">Name</Th><Th className="text-left py-2 w-[12%]">Status</Th><Th className="text-left py-2 w-[10%]">Ready</Th><Th className="text-left py-2 w-[10%]">Restarts</Th><Th className="text-left py-2 w-[23%]">Node</Th><Th className="text-left py-2 w-[15%]">Age</Th></tr></thead>
                <tbody className="divide-y divide-slate-800">
                  {pagedPods.map((pod: any) => {
                    const status = namespacePodBadge(pod, tr)
                    return (
                      <tr key={pod.name} className="text-slate-200">
                        <td className="py-2 pr-2"><span className="block truncate font-mono" title={pod.name}><ResourceLink kind="Pod" name={pod.name} namespace={name} /></span></td>
                        <td className="py-2 pr-2"><span className={`badge ${status.badge}`} title={status.title} data-testid="namespace-pod-status">{status.text}</span></td>
                        <td className="py-2 pr-2">{pod.ready}</td>
                        <td className="py-2 pr-2">{pod.restarts}</td>
                        <td className="py-2 pr-2"><span className="block truncate">{pod.node || '-'}</span></td>
                        <td className="py-2 pr-2">{fmtRel(pod.created_at)}</td>
                      </tr>
                    )
                  })}
                  {pagedPods.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-3 text-slate-400">{podFilter.trim() ? tr('common.noSearchResults', 'No results found.') : <NoneText className="" />}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-between text-xs text-slate-400 pt-1 border-t border-slate-800 mt-2">
              <span>
                {filteredPods.length === 0
                  ? tr('common.none', 'None')
                  : `${(podPage - 1) * podPageSize + 1}-${Math.min(podPage * podPageSize, filteredPods.length)} / ${filteredPods.length}`}
              </span>
              <div className="flex gap-2">
                <button
                  onClick={() => setPodPage((p) => Math.max(1, p - 1))}
                  disabled={podPage <= 1}
                  className="px-2 py-1 rounded-lg border border-control disabled:opacity-40"
                >
                  <Tx>Prev</Tx></button>
                <button
                  onClick={() => setPodPage((p) => Math.min(podTotalPages, p + 1))}
                  disabled={podPage >= podTotalPages}
                  className="px-2 py-1 rounded-lg border border-control disabled:opacity-40"
                >
                  <Tx>Next</Tx></button>
              </div>
            </div>
          </div>
        ) : Array.isArray(nsPods) ? <NoneText /> : <PodsReadNote pods={{ unread: true, error: podsError }} list="Pods" />}
        {Array.isArray(nsPods) && podsError ? <ListReadFailure error={podsError} list="Pods" /> : null}
      </InfoSection>

      {/* Events */}
      <EventsSection title={tr('namespaces.detail.eventsTitle', 'Events')} events={sortedEvents} error={nsDescribe.events_error} />
    </>
  )
}
