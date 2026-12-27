import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/services/api'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { openOnPress } from '@/components/openOnPress'
import { ConditionsTable, EventsSection, InfoSection, InfoRow, KeyValueTags, NoneText, StatusBadge, SummaryBadge, Th, Tx, SummaryRow, SectionLoading, SectionEmpty } from './DetailCommon'
import { fmtRel, fmtTs } from './detailFormat'
import { useNamespacePodTable } from './useNamespacePodTable'
import { podsCount } from './useServerPods'
import { PodsReadNote } from './PodsReadNote'
import { useDrawerFollowsEvents } from './useDrawerFollowsEvents'
import { usePagination } from './usePagination'
import { backendPodNames, patternFitsOneQuery, podNamesPattern } from './serviceBackend'
import { SET_POD_TABLE_WATCH_MAX } from './namespacePodTable'
import { usePrometheusQueries, useServiceBackendUsage } from '@/hooks/usePrometheusQuery'
import { PrometheusSection, MetricCard } from './PrometheusMetrics'
import { StoreWarnings } from '@/components/StoreWarnings'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { podTableStatus, podStatusTone } from '@/pages/workloads/pods/podHelpers'
import { DescribeFailure, DescribeStale, ListReadFailure } from './DescribeFailure'
import { promString } from '@/utils/promString'
import { Table, TableHead, TableBody } from '@/components/ui/Table'
import { ValueChip } from '@/components/ui/ValueChip'

// The API server applies the selector to the whole read: every row it gives is a match.
const keepEvery = () => true

interface Props {
  name: string
  namespace?: string
  rawJson?: Record<string, unknown>
}

type DescribePort = {
  name?: string | null
  protocol?: string | null
  port?: number | null
  target_port?: string | null
  node_port?: number | null
  app_protocol?: string | null
}

type EndpointSummary = {
  ready_count?: number
  not_ready_count?: number
  ready_addresses?: string[]
  not_ready_addresses?: string[]
}

type EndpointSliceSummary = {
  name?: string | null
  address_type?: string | null
  endpoints_total?: number
  endpoints_ready?: number
  ports?: Array<{ name?: string | null; port?: number | null; protocol?: string | null }>
}

type ServiceDescribe = {
  uid?: string | null
  resource_version?: string | null
  type?: string | null
  cluster_ip?: string | null
  cluster_ips?: string[]
  ip_families?: string[]
  ip_family_policy?: string | null
  session_affinity?: string | null
  session_affinity_timeout_seconds?: number | null
  internal_traffic_policy?: string | null
  external_traffic_policy?: string | null
  allocate_load_balancer_node_ports?: boolean | null
  publish_not_ready_addresses?: boolean | null
  health_check_node_port?: number | null
  external_name?: string | null
  external_ips?: string[]
  load_balancer_ingress?: Array<{ ip?: string | null; hostname?: string | null }>
  ports?: DescribePort[]
  selector?: Record<string, string>
  labels?: Record<string, string>
  annotations?: Record<string, string>
  finalizers?: string[]
  owner_references?: Array<{
    kind?: string | null
    name?: string | null
    uid?: string | null
    controller?: boolean | null
  }>
  created_at?: string | null
  conditions?: Array<Record<string, unknown>>
  endpoint_summary?: EndpointSummary | null
  // each address of the slices, ready or not, with the Pod it points at
  endpoints?: Array<{ ip?: string; ready?: boolean; target_ref?: { kind?: string; name?: string; namespace?: string } | null }>
  endpoint_slices?: EndpointSliceSummary[]
  // why the slices could not be read; the three above are then not there
  endpoints_error?: string
  events?: Array<Record<string, unknown>>
  events_error?: string
}

function toPortDisplay(ports: DescribePort[]): string {
  if (!ports.length) return '-'
  return ports
    .map((p) => {
      const protocol = p.protocol || 'TCP'
      const from = p.port ?? '-'
      const to = p.target_port ?? '-'
      const node = p.node_port != null ? ` node:${p.node_port}` : ''
      return `${protocol} ${from}->${to}${node}`
    })
    .join(', ')
}

// The ready or not-ready addresses of the Service's EndpointSlices, ten to a page.
function AddressList({ label, addresses, testId }: { label: string; addresses: string[]; testId: string }) {
  const { items: paged, nav } = usePagination(addresses, 10)
  return (
    <div data-testid={testId}>
      <p className="text-xs text-fg-neutral-muted mb-1"><Tx>{label}</Tx></p>
      {addresses.length === 0 ? (
        <NoneText />
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {paged.map((ip, i) => (
            <ValueChip mono key={`${ip}-${i}`} data-detail-chip="" className="break-all" data-testid="service-address">{ip}</ValueChip>
          ))}
        </div>
      )}
      {nav}
    </div>
  )
}

function formatIngress(ingress: Array<{ ip?: string | null; hostname?: string | null }>): string {
  const values = ingress
    .map((it) => (it.ip && it.hostname ? `${it.ip} (${it.hostname})` : it.ip || it.hostname))
    .filter(Boolean) as string[]
  return values.length > 0 ? values.join(', ') : '-'
}

export default function ServiceInfo({ name, namespace, rawJson }: Props) {
  const enabled = !!name && !!namespace
  const { open: openDetail } = useResourceDetail()
  const { data: describe, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['service-describe', namespace, name],
    queryFn: () => api.describeService(namespace as string, name) as Promise<ServiceDescribe>,
    enabled,
    retry: false,
  })
  useDrawerFollowsEvents({ describeKey: ['service-describe', namespace, name], answer: describe, kind: 'Service', namespace, name })

  useResourceDetailOverlay({ kind: 'Service', name, namespace, describe })

  const meta = (rawJson?.metadata ?? {}) as Record<string, unknown>
  const spec = (rawJson?.spec ?? {}) as Record<string, unknown>
  const status = (rawJson?.status ?? {}) as Record<string, unknown>

  const selectorForWatch = useMemo(
    () => (describe?.selector ?? (spec?.selector as Record<string, string> | undefined) ?? {}) as Record<string, string>,
    [describe?.selector, spec?.selector],
  )
  const selectorStr = useMemo(
    () => Object.entries(selectorForWatch).map(([k, v]) => `${k}=${v}`).join(','),
    [selectorForWatch],
  )
  const matchingEnabled = !!namespace && !!selectorStr

  const matchingPods = useNamespacePodTable({
    enabled: matchingEnabled,
    namespace: namespace as string,
    filter: { label_selector: selectorStr },
    queryKey: ['service-matching-pods', namespace, name, selectorStr],
    keeps: keepEvery,
    selector: selectorStr,
    line: SET_POD_TABLE_WATCH_MAX,
  })

  const ports = useMemo(() => {
    if (Array.isArray(describe?.ports)) return describe.ports
    const rawPorts = Array.isArray(spec?.ports) ? spec.ports : []
    return rawPorts.map((p: any) => ({
      name: p?.name,
      protocol: p?.protocol,
      port: p?.port,
      target_port: p?.targetPort,
      node_port: p?.nodePort,
      app_protocol: p?.appProtocol,
    }))
  }, [describe?.ports, spec?.ports])

  const selector = (describe?.selector ?? (spec?.selector as Record<string, string> | undefined) ?? {})
  const labels = (describe?.labels ?? (meta?.labels as Record<string, string> | undefined) ?? {})
  const annotations = (describe?.annotations ?? (meta?.annotations as Record<string, string> | undefined) ?? {})

  // Prometheus service-level metrics: the pods of the ready endpoints (the answer's endpoints name each address's Pod)
  const backendPods = useMemo(() => backendPodNames(describe?.endpoints, namespace ?? ''), [describe?.endpoints, namespace])
  const podPattern = useMemo(() => podNamesPattern(backendPods), [backendPods])
  // past what one query carries, the server names the pods in as many queries as they take and adds the sums up
  const podsPastQuery = !patternFitsOneQuery(podPattern)
  const promSvcMetrics = usePrometheusQueries(
    ['service-detail', namespace ?? '', name, podsPastQuery ? 'past-query' : podPattern],
    podsPastQuery
      ? []
      : [
        { name: 'cpu', promql: `sum(rate(container_cpu_usage_seconds_total{namespace=${promString(namespace ?? '')},pod=~${promString(podPattern)},container!="",container!="POD"}[5m])) * 1000` },
        { name: 'memory', promql: `sum(container_memory_working_set_bytes{namespace=${promString(namespace ?? '')},pod=~${promString(podPattern)},container!="",container!="POD"})` },
        { name: 'pod_count', promql: `count(count by(pod)(container_cpu_usage_seconds_total{namespace=${promString(namespace ?? '')},pod=~${promString(podPattern)},container!="",container!="POD"}))` },
      ],
    { enabled: !!name && !!namespace && backendPods.length > 0 && !podsPastQuery },
  )
  const serverSums = useServiceBackendUsage(namespace ?? '', name, { enabled: !!name && !!namespace && podsPastQuery })
  const backendSection = podsPastQuery ? serverSums : promSvcMetrics

  const getSvcMetric = (n: 'cpu' | 'memory' | 'pod_count'): number | null => {
    if (podsPastQuery) {
      const sums = serverSums.data
      return (n === 'cpu' ? sums?.cpu_millicores : n === 'memory' ? sums?.memory_bytes : sums?.pod_count) ?? null
    }
    const resp = promSvcMetrics.data[n]
    if (!resp?.available || !resp.results?.length) return null
    return resp.results[0].value
  }

  const externalIps = describe?.external_ips ?? (Array.isArray(spec?.externalIPs) ? (spec.externalIPs as string[]) : [])
  const lbIngress = describe?.load_balancer_ingress ?? ((status?.loadBalancer as any)?.ingress ?? [])

  const createdAt = describe?.created_at || (meta?.creationTimestamp as string | undefined)

  const endpointSummary = describe?.endpoint_summary
  const endpointSlices = Array.isArray(describe?.endpoint_slices) ? describe.endpoint_slices : []
  const { items: pagedSlices, nav: slicesNav } = usePagination(endpointSlices, 10)

  const conditions = Array.isArray(describe?.conditions) ? describe.conditions : []

  return (
    <>
      {/* Prometheus Backend Pod Metrics */}
      <PrometheusSection available={backendSection.available} failure={backendSection.failure} read={podsPastQuery ? undefined : promSvcMetrics.read} title="Backend Pod resource usage">
        {podsPastQuery && <StoreWarnings warnings={serverSums.data?.warnings} />}
        {podsPastQuery && serverSums.data?.past_queries ? (
          <p className="text-xs text-fg-neutral-muted" data-testid="service-backend-pods-past-query">
            <Tx text="Not shown: the {{n}} pods behind this Service would take {{queries}} Prometheus queries." values={{ n: serverSums.data.pods, queries: serverSums.data.queries }} />
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {getSvcMetric('cpu') !== null && (
              <MetricCard label="Total CPU" value={getSvcMetric('cpu')!} unit="m" thresholds={{ warn: 500, danger: 1000 }} />
            )}
            {getSvcMetric('memory') !== null && (
              <MetricCard label="Total memory" value={getSvcMetric('memory')! / (1024 * 1024)} unit=" MiB" thresholds={{ warn: 1024, danger: 2048 }} />
            )}
            {getSvcMetric('pod_count') !== null && (
              <MetricCard label="Backing Pods" value={getSvcMetric('pod_count')!} unit="" whole thresholds={null} />
            )}
          </div>
        )}
      </PrometheusSection>

      <InfoSection title="Service info">
        {isLoading && <SectionLoading label={<Tx>Loading service details...</Tx>} />}
        <DescribeFailure error={describe ? null : describeError} showingRow className="mb-2" />
        <DescribeStale error={describeError} readAt={dataUpdatedAt} />
        <div className="space-y-2">
          <InfoRow label="Name" value={name} />
          {namespace && <InfoRow label="Namespace" value={namespace} />}
          <InfoRow label="Type" value={describe?.type ?? String(spec?.type ?? 'ClusterIP')} field={{ apiVersion: 'v1', kind: 'Service', path: 'spec.type' }} />
          <InfoRow label="Cluster IP" value={describe?.cluster_ip ?? String(spec?.clusterIP ?? '-')} field={{ apiVersion: 'v1', kind: 'Service', path: 'spec.clusterIP' }} />
          <InfoRow label="Cluster IPs" value={(describe?.cluster_ips || []).join(', ') || '-'} />
          <InfoRow label="External IPs" value={externalIps.join(', ') || '-'} />
          <InfoRow label="LoadBalancer" value={formatIngress(lbIngress)} />
          <InfoRow label="Session affinity" value={describe?.session_affinity || String(spec?.sessionAffinity ?? 'None')} field={{ apiVersion: 'v1', kind: 'Service', path: 'spec.sessionAffinity' }} />
          <InfoRow label="Session timeout" value={describe?.session_affinity_timeout_seconds ?? '-'} />
          <InfoRow label="Internal traffic policy" value={describe?.internal_traffic_policy || '-'} field={{ apiVersion: 'v1', kind: 'Service', path: 'spec.internalTrafficPolicy' }} />
          <InfoRow label="External traffic policy" value={describe?.external_traffic_policy || '-'} field={{ apiVersion: 'v1', kind: 'Service', path: 'spec.externalTrafficPolicy' }} />
          <InfoRow label="IP families" value={(describe?.ip_families || []).join(', ') || '-'} />
          <InfoRow label="IP family policy" value={describe?.ip_family_policy || '-'} field={{ apiVersion: 'v1', kind: 'Service', path: 'spec.ipFamilyPolicy' }} />
          <InfoRow label="External name" value={describe?.external_name || '-'} field={{ apiVersion: 'v1', kind: 'Service', path: 'spec.externalName' }} />
          <InfoRow label="Publish not ready" value={describe?.publish_not_ready_addresses == null ? '-' : describe.publish_not_ready_addresses ? 'Yes' : 'No'} />
          {(() => {
            // topology-aware-routing — annotation 또는 spec.topologyKeys 로 어느 zone 우선
            // 라우팅인지 결정. EndpointSlice hints.forZones 와 짝.
            const ann: Record<string, string> = (describe as any)?.annotations || {}
            const hint = ann['service.kubernetes.io/topology-aware-hints'] || ann['service.kubernetes.io/topology-mode']
            const keys = (spec as any)?.topologyKeys
            const display = hint || (Array.isArray(keys) && keys.length > 0 ? `topologyKeys: ${keys.join(', ')}` : null)
            if (!display) return null
            return <InfoRow label="Topology aware routing" value={display} />
          })()}
          <InfoRow label="Created" value={createdAt ? `${fmtTs(createdAt)} (${fmtRel(createdAt)})` : '-'} />
        </div>
      </InfoSection>

      <InfoSection title="Ports">
        <div className="space-y-2">
          <InfoRow label="Summary" value={toPortDisplay(ports)} />
          {ports.length > 0 && (
            <div className="overflow-x-auto">
              <Table size="dense" fixed className="min-w-[640px]" data-list-bounded="ports of one Service">
                <TableHead>
                  <tr>
                    <Th className="text-left py-2 w-[18%]">Name</Th>
                    <Th className="text-left py-2 w-[14%]">Protocol</Th>
                    <Th className="text-left py-2 w-[14%]">Port</Th>
                    <Th className="text-left py-2 w-[20%]">TargetPort</Th>
                    <Th className="text-left py-2 w-[14%]">NodePort</Th>
                    <Th className="text-left py-2 w-[20%]">AppProtocol</Th>
                  </tr>
                </TableHead>
                <TableBody>
                  {ports.map((port, idx) => (
                    <tr key={`${port.name || 'port'}-${idx}`} className="text-fg-neutral">
                      <td className="py-2 pr-2 wrap-break-word">{port.name || '-'}</td>
                      <td className="py-2 pr-2">{port.protocol || 'TCP'}</td>
                      <td className="py-2 pr-2 font-mono">{port.port ?? '-'}</td>
                      <td className="py-2 pr-2 font-mono">{port.target_port ?? '-'}</td>
                      <td className="py-2 pr-2 font-mono">{port.node_port ?? '-'}</td>
                      <td className="py-2 pr-2 wrap-break-word">{port.app_protocol || '-'}</td>
                    </tr>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      </InfoSection>

      <InfoSection title="Endpoint status">
        {/* the endpoints come from the describe answer only: not read is not 0 Ready and no addresses */}
        {describeError && !describe ? (
          <p className="text-xs text-fg-neutral-subtle" data-testid="service-endpoints-unread">—</p>
        ) : describe?.endpoints_error ? (
          <ListReadFailure error={describe.endpoints_error} testId="service-endpoints-failed" list="Endpoint status" />
        ) : (
          <>
            <SummaryRow className="mb-3">
              <SummaryBadge label="Ready" value={endpointSummary?.ready_count ?? 0} color="green" />
              <SummaryBadge label="Not ready" value={endpointSummary?.not_ready_count ?? 0} color="amber" />
              <SummaryBadge label="Slices" value={endpointSlices.length} color="default" />
            </SummaryRow>
            <div className="space-y-3">
              <AddressList label="Ready addresses" addresses={endpointSummary?.ready_addresses ?? []} testId="service-ready-addresses" />
              <AddressList label="Not ready addresses" addresses={endpointSummary?.not_ready_addresses ?? []} testId="service-not-ready-addresses" />
            </div>
          </>
        )}
      </InfoSection>

      {endpointSlices.length > 0 && (
        <InfoSection title="EndpointSlices">
          <div className="overflow-x-auto" data-testid="service-endpoint-slices">
            <Table size="dense" fixed className="min-w-[640px]">
              <TableHead>
                <tr>
                  <Th className="text-left py-2 w-[28%]">Name</Th>
                  <Th className="text-left py-2 w-[18%]">Address type</Th>
                  <Th className="text-left py-2 w-[14%]">Ready</Th>
                  <Th className="text-left py-2 w-[14%]">Total</Th>
                  <Th className="text-left py-2 w-[26%]">Ports</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedSlices.map((slice, idx) => {
                  const portsText = (slice.ports || [])
                    .map((p) => `${p.name || '-'}:${p.port ?? '-'}${p.protocol ? `/${p.protocol}` : ''}`)
                    .join(', ')
                  return (
                    <tr key={`${slice.name || 'slice'}-${idx}`} className="text-fg-neutral">
                      <td className="py-2 pr-2 wrap-break-word">{slice.name || '-'}</td>
                      <td className="py-2 pr-2">{slice.address_type || '-'}</td>
                      <td className="py-2 pr-2 font-mono">{slice.endpoints_ready ?? 0}</td>
                      <td className="py-2 pr-2 font-mono">{slice.endpoints_total ?? 0}</td>
                      <td className="py-2 pr-2 wrap-break-word">{portsText || '-'}</td>
                    </tr>
                  )
                })}
              </TableBody>
            </Table>
            {slicesNav}
          </div>
        </InfoSection>
      )}

      {Object.keys(selector).length > 0 && (
        <InfoSection title="Selector">
          <KeyValueTags data={selector} />
        </InfoSection>
      )}

      {matchingEnabled && (
        <InfoSection title="Matching Pods ({{n}})" titleValues={{ n: podsCount(matchingPods) }}>
          {matchingPods.note}
          <PodsReadNote pods={matchingPods} list="Matching Pods" />
          {matchingPods.unread ? null : matchingPods.total === 0 ? (
            <SectionEmpty><Tx>No pods match this selector.</Tx></SectionEmpty>
          ) : (
            <div className="overflow-x-auto">
              <Table size="dense">
                <TableHead>
                  <tr>
                    <Th className="text-left py-1">Pod</Th>
                    <Th className="text-left py-1">Status</Th>
                    <Th className="text-left py-1">Ready</Th>
                    <Th className="text-left py-1">Restarts</Th>
                    <Th className="text-left py-1">Node</Th>
                    <Th className="text-left py-1">Age</Th>
                  </tr>
                </TableHead>
                <TableBody>
                  {matchingPods.items.map((p) => (
                    <tr
                      key={`${p.namespace}/${p.name}`}
                      className="text-fg-neutral hover:bg-bg-layer-default/40 cursor-pointer"
                      {...openOnPress(() => openDetail({ kind: 'Pod', name: p.name, namespace: p.namespace }))}
                    >
                      <td className="py-1 pr-2 font-mono">{p.name}</td>
                      <td className="py-1 pr-2"><StatusBadge status={podTableStatus(p as any)} tone={podStatusTone(p as any)} /></td>
                      <td className="py-1 pr-2">{(p as any).ready ?? '-'}</td>
                      <td className="py-1 pr-2">{String((p as any).restart_count ?? 0)}</td>
                      <td className="py-1 pr-2 truncate max-w-[160px]">{(p as any).node_name || '-'}</td>
                      <td className="py-1 pr-2 text-fg-neutral-muted">{fmtRel((p as any).created_at)}</td>
                    </tr>
                  ))}
                </TableBody>
              </Table>
              {matchingPods.nav}
            </div>
          )}
        </InfoSection>
      )}

      <InfoSection title="Lifecycle">
        <div className="space-y-2">
          <InfoRow label="UID" value={describe?.uid || '-'} />
          <InfoRow label="Resource version" value={describe?.resource_version || '-'} />
          <InfoRow label="Finalizers" value={(describe?.finalizers || []).join(', ') || '-'} />
          <InfoRow
            label="Owner references"
            value={
              (describe?.owner_references || [])
                .map((ref) => `${ref.kind || '-'}:${ref.name || '-'}${ref.controller ? ' (controller)' : ''}`)
                .join(', ') || '-'
            }
          />
        </div>
      </InfoSection>

      {conditions.length > 0 && (
        <InfoSection title="Conditions">
          <ConditionsTable conditions={conditions as any[]} />
        </InfoSection>
      )}

      <EventsSection events={describe?.events} error={describe?.events_error} loading={isLoading} />

      {Object.keys(labels).length > 0 && (
        <InfoSection title="Labels">
          <KeyValueTags data={labels} />
        </InfoSection>
      )}

      {Object.keys(annotations).length > 0 && (
        <InfoSection title="Annotations">
          <KeyValueTags data={annotations} />
        </InfoSection>
      )}
    </>
  )
}
