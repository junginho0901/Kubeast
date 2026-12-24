import { useTranslation } from 'react-i18next'
import { isMetricsUnavailableError } from '@/services/api'
import { failureText } from '@/utils/failureText'
import { InfoSection, InfoRow, KeyValueTags, UsageCard, EventsSection, SummaryBadge, SummaryText, Th, NoneText, Tx, ObjectUnreadable } from './DetailCommon'
import { fmtRel, fmtTs } from './detailFormat'
import { usePagination } from './usePagination'
import { DescribeFailure } from './DescribeFailure'
import { useNodeData } from './node-info/useNodeData'
import { nodeAllocatedView, readyChangedAt } from './node-info/nodeAllocated'
import NodeActions from './node-info/NodeActions'
import NodeGpuInfo from './node-info/NodeGpuInfo'
import NodePrometheusMetrics from './node-info/NodePrometheusMetrics'
import NodePodsList from './node-info/NodePodsList'

interface Props { name: string }

export default function NodeInfo({ name }: Props) {
  const { t } = useTranslation()
  const tr = (k: string, fb: string, o?: Record<string, any>) => t(k, { defaultValue: fb, ...o })

  const data = useNodeData(name)
  const {
    nodeDescribe,
    isLoading,
    isError,
    describeError,
    forbidden,
    metricForNode,
    metricsError,
    cpuP,
    memP,
    nodeRoles,
    capacityRows,
    sortedEvents,
    eventsLoading,
    eventsError,
    filteredPods,
    pagedPods,
    pageSize,
    podsUnread,
    podsError,
    totalPages,
    podFilter,
    setPodFilter,
    podPage,
    setPodPage,
  } = data
  // metrics-server missing is the one answer that says "not installed"; a refusal or a failure says its reason instead
  const noMetricsText = metricsError && !isMetricsUnavailableError(metricsError)
    ? failureText(metricsError)
    : tr('nodes.detail.noMetrics', 'No metrics (metrics-server not installed)')

  if (isLoading) return <p className="text-slate-400">{tr('nodes.detail.loading', 'Loading node details...')}</p>
  if (forbidden) return <ObjectUnreadable kind="Node" name={name} />
  if (isError) return <DescribeFailure error={describeError} />
  if (!nodeDescribe) return <p className="text-slate-400">{tr('nodes.detail.notFound', 'Node details not found.')}</p>

  const allocated = nodeAllocatedView(nodeDescribe)

  return (
    <>
      <NodeActions name={name} tr={tr} data={data} />

      {/* Summary Badges */}
      <div className="flex flex-wrap items-center gap-2">
        {(() => {
          const ready = nodeDescribe.conditions?.find((c: any) => c.type === 'Ready')
          const isReady = ready?.status === 'True'
          return (
            <>
              <SummaryText label="Ready" value={isReady ? 'Yes' : 'No'} />
              <SummaryBadge label="Taints" value={nodeDescribe.taints?.length || 0} color={nodeDescribe.taints?.length > 0 ? 'amber' : 'default'} />
              <SummaryBadge label="Conditions" value={nodeDescribe.conditions?.length || 0} />
              <SummaryBadge label="Roles" value={nodeRoles.length > 0 ? nodeRoles.join(', ') : 'worker'} />
            </>
          )
        })()}
      </div>

      {/* Metrics */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="border-l border-hairline px-4 py-2">
          <p className="text-xs text-slate-400"><Tx>Since Ready changed</Tx></p>
          <p className="text-base text-ink mt-1">{fmtRel(readyChangedAt(nodeDescribe.conditions))}</p>
        </div>
        <UsageCard
          label="CPU usage"
          value={metricForNode ? `${metricForNode.cpu || '-'} (${metricForNode.cpu_percent || '-'})` : noMetricsText}
          percent={Number.isFinite(cpuP) ? cpuP : 0}
          color={cpuP >= 80 ? 'var(--color-red-500)' : cpuP >= 60 ? 'var(--color-amber-500)' : 'var(--color-primary-bright)'}
        />
        <UsageCard
          label="Memory usage"
          value={metricForNode ? `${metricForNode.memory || '-'} (${metricForNode.memory_percent || '-'})` : noMetricsText}
          percent={Number.isFinite(memP) ? memP : 0}
          color={memP >= 80 ? 'var(--color-red-500)' : memP >= 60 ? 'var(--color-amber-500)' : 'var(--color-primary-bright)'}
        />
      </div>

      {/* System Info */}
      <InfoSection title={tr('nodes.detail.system', 'System info')}>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm text-slate-200 break-words">
          {([
            [tr('nodes.detail.systemOs', 'OS'), nodeDescribe.system_info?.operating_system],
            [tr('nodes.detail.systemArch', 'Arch'), nodeDescribe.system_info?.architecture],
            [tr('nodes.detail.systemImage', 'OS image'), nodeDescribe.system_info?.os_image],
            [tr('nodes.detail.systemKernel', 'Kernel'), nodeDescribe.system_info?.kernel_version],
            [tr('nodes.detail.systemRuntime', 'Runtime'), nodeDescribe.system_info?.container_runtime_version],
            [tr('nodes.detail.systemKubelet', 'Kubelet'), nodeDescribe.system_info?.kubelet_version],
            [tr('nodes.detail.systemBootId', 'Boot ID'), nodeDescribe.system_info?.boot_id],
            [tr('nodes.detail.systemMachineId', 'Machine ID'), nodeDescribe.system_info?.machine_id],
            [tr('nodes.detail.systemUuid', 'System UUID'), nodeDescribe.system_info?.system_uuid],
            [tr('nodes.detail.systemRoles', 'Roles'), nodeRoles.length > 0 ? nodeRoles.join(', ') : 'worker'],
          ] as [string, string | null | undefined][]).map(([label, val]) => (
            <div key={label}>{label}: {val || '-'}</div>
          ))}
        </div>
      </InfoSection>

      {/* Capacity */}
      <InfoSection title="Capacity / Allocatable">
        {capacityRows.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-xs min-w-[540px] table-fixed">
              <thead className="text-slate-400">
                <tr>
                  <Th className="text-left py-2 w-[38%]">Resource</Th>
                  <Th className="text-left py-2 w-[31%]">Allocatable</Th>
                  <Th className="text-left py-2 w-[31%]">Capacity</Th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {capacityRows.map((row) => (
                  <tr key={row.key} className="text-slate-200">
                    <td className="py-2 pr-2 font-mono">{row.key}</td>
                    <td className="py-2 pr-2">{row.allocatable}</td>
                    <td className="py-2 pr-2">{row.capacity}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <NoneText />}
      </InfoSection>

      {/* Allocated Resources: kubectl describe node's */}
      <InfoSection title="Allocated resources">
        {allocated.error ? (
          <p className="text-xs text-red-400" data-testid="node-allocated-error"><Tx text="Could not read the node's pods: {{error}}" values={{ error: allocated.error }} /></p>
        ) : allocated.rows.length > 0 ? (
          <>
            <p className="text-xs text-slate-400 mb-2"><Tx>Total limits may be over 100 percent, i.e., overcommitted.</Tx></p>
            {allocated.scope && (
              <p className="text-xs text-slate-400 mb-2" data-testid="node-allocated-scope"><Tx text="Counts only the pods in your namespaces ({{namespaces}})." values={{ namespaces: allocated.scope.join(', ') }} /></p>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-xs min-w-[540px] table-fixed" data-testid="node-allocated">
                <thead className="text-slate-400">
                  <tr>
                    <Th className="text-left py-2 w-[38%]">Resource</Th>
                    <Th className="text-left py-2 w-[31%]">Requests</Th>
                    <Th className="text-left py-2 w-[31%]">Limits</Th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {allocated.rows.map((row) => (
                    <tr key={row.resource} className="text-slate-200">
                      <td className="py-2 pr-2 font-mono">{row.resource}</td>
                      <td className="py-2 pr-2">{row.requests}</td>
                      <td className="py-2 pr-2">{row.limits}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : <NoneText />}
      </InfoSection>

      <NodeGpuInfo nodeDescribe={nodeDescribe} tr={tr} />

      <NodePrometheusMetrics
        name={name}
        addresses={(nodeDescribe.addresses ?? []).filter((a: any) => a.type === 'InternalIP' || a.type === 'ExternalIP').map((a: any) => a.address)}
        tr={tr}
      />

      {/* Conditions */}
      <InfoSection title={tr('nodes.detail.conditions', 'Conditions')}>
        {nodeDescribe.conditions?.length > 0 ? (
          <div className="space-y-2 text-xs text-slate-200">
            {nodeDescribe.conditions.map((c: any, i: number) => (
              <div key={`${c.type}-${i}`} className="flex items-start justify-between gap-4">
                <div>
                  <div className="font-medium text-ink">{c.type}</div>
                  <div className="text-slate-400">{c.reason || '-'}</div>
                </div>
                <div className="text-right text-slate-400">
                  <div>{c.status}</div>
                  <div>{fmtRel(c.last_transition_time)}</div>
                </div>
              </div>
            ))}
          </div>
        ) : <NoneText />}
      </InfoSection>

      {/* Addresses & Taints */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <InfoSection title={tr('nodes.detail.addresses', 'Addresses')}>
          <div className="text-xs text-slate-200 whitespace-pre-wrap break-all">
            {nodeDescribe.addresses?.length > 0 ? nodeDescribe.addresses.map((a: any) => `${a.type}: ${a.address}`).join('\n') : tr('common.none', 'None')}
          </div>
        </InfoSection>
        <InfoSection title={tr('nodes.detail.taints', 'Taints')}>
          <div className="text-xs text-slate-200 whitespace-pre-wrap break-all">
            {nodeDescribe.taints?.length > 0 ? nodeDescribe.taints.map((t: any) => `${t.key || ''}=${t.value || ''}:${t.effect || ''}`).join('\n') : tr('common.none', 'None')}
          </div>
        </InfoSection>
      </div>

      {/* Misc */}
      <InfoSection title={tr('nodes.detail.version', 'Versions')}>
        <div className="space-y-2">
          <InfoRow label="Created" value={fmtTs(nodeDescribe.created_at)} />
          <InfoRow label="Pod CIDR" value={nodeDescribe.pod_cidr || '-'} />
          {Array.isArray(nodeDescribe.pod_cidrs) && nodeDescribe.pod_cidrs.length > 0 && (
            <InfoRow label="Pod CIDRs" value={nodeDescribe.pod_cidrs.join(', ')} />
          )}
          <InfoRow label="Scheduling" value={nodeDescribe.unschedulable ? 'Disabled' : 'Enabled'} />
        </div>
      </InfoSection>

      {/* Labels & Annotations */}
      <InfoSection title={tr('nodes.detail.labels', 'Labels')}>
        <KeyValueTags data={nodeDescribe.labels} />
      </InfoSection>
      <InfoSection title={tr('nodes.detail.annotations', 'Annotations')}>
        <KeyValueTags data={nodeDescribe.annotations} />
      </InfoSection>

      <NodePodsList
        podFilter={podFilter}
        setPodFilter={setPodFilter}
        filteredPods={filteredPods}
        pagedPods={pagedPods}
        podPage={podPage}
        setPodPage={setPodPage}
        pageSize={pageSize}
        unread={podsUnread}
        error={podsError}
        totalPages={totalPages}
        tr={tr}
      />

      {/* Images — Node 가 cache 한 컨테이너 이미지 목록 (top N by size) */}
      <NodeImages images={(nodeDescribe as any).images} />

      {/* Volumes Attached / In Use — CSI driver / kubelet 의 volume 상태 */}
      <NodeVolumes
        volumesAttached={(nodeDescribe as any).volumes_attached}
        volumesInUse={(nodeDescribe as any).volumes_in_use}
      />

      {/* Events */}
      <EventsSection title={tr('nodes.detail.eventsTitle', 'Events')} events={sortedEvents} error={eventsError} loading={eventsLoading} />
    </>
  )
}

// Node 가 cache 한 컨테이너 이미지 목록. size desc 정렬 후 page 10 cap.
// "Node 의 디스크가 왜 차지" 디버깅에 유용.
function NodeImages({ images }: { images: any }) {
  // Hooks run unconditionally; the empty case returns after them.
  const list: any[] = Array.isArray(images) ? images : []
  const sorted = [...list].sort((a, b) => (b?.size ?? 0) - (a?.size ?? 0))
  const fmtSize = (n: number) => {
    if (!Number.isFinite(n) || n <= 0) return '-'
    const units = ['B', 'KiB', 'MiB', 'GiB']
    let v = n, i = 0
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
    return `${v.toFixed(1)} ${units[i]}`
  }
  const { items: paged, nav, total } = usePagination(sorted, 10)
  if (list.length === 0) return null
  return (
    <InfoSection title="Images ({{n}})" titleValues={{ n: total }}>
      <div className="overflow-x-auto">
        <table className="w-full text-xs table-fixed min-w-[400px]">
          <thead className="text-slate-400">
            <tr>
              <Th className="text-left py-1 w-[80%]">Name</Th>
              <Th className="text-left py-1 w-[20%]">Size</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {paged.map((img: any, i: number) => (
              <tr key={i} className="text-slate-200">
                <td className="py-1 pr-2 font-mono break-all">
                  {Array.isArray(img?.names) && img.names.length > 0 ? img.names[0] : '-'}
                </td>
                <td className="py-1 pr-2 font-mono">{fmtSize(img?.size)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {nav}
    </InfoSection>
  )
}

// CSI driver 가 attach 한 volume + kubelet 이 mount 중인 volume.
// "stuck CSI attach" / volume detach 안 됨 디버깅용.
function NodeVolumes({ volumesAttached, volumesInUse }: { volumesAttached: any; volumesInUse: any }) {
  const attached = Array.isArray(volumesAttached) ? volumesAttached : []
  const inUse = Array.isArray(volumesInUse) ? volumesInUse : []
  if (attached.length === 0 && inUse.length === 0) return null
  return (
    <InfoSection title="Volumes">
      <div className="space-y-3">
        {attached.length > 0 && (
          <div>
            <div className="text-xs font-semibold text-slate-300 mb-1"><Tx text="Attached ({{n}})" values={{ n: attached.length }} /></div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs table-fixed min-w-[400px]">
                <thead className="text-slate-400">
                  <tr>
                    <Th className="text-left py-1 w-[60%]">Volume name</Th>
                    <Th className="text-left py-1 w-[40%]">Device path</Th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {attached.map((va: any, i: number) => (
                    <tr key={i} className="text-slate-200">
                      <td className="py-1 pr-2 font-mono break-all">{va.name || '-'}</td>
                      <td className="py-1 pr-2 font-mono break-all">{va.device_path || '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {inUse.length > 0 && (
          <div>
            <div className="text-xs font-semibold text-slate-300 mb-1"><Tx text="In use ({{n}})" values={{ n: inUse.length }} /></div>
            <div className="flex flex-wrap gap-1">
              {inUse.map((vi: string, i: number) => (
                <span key={i} data-detail-chip="" className="inline-flex rounded-sm border border-slate-700 bg-slate-800 px-2 py-0.5 text-xs text-slate-100 font-mono break-all">
                  {vi}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </InfoSection>
  )
}
