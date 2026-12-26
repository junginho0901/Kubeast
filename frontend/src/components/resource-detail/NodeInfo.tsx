import { useTranslation } from 'react-i18next'
import { isMetricsUnavailableError } from '@/services/api'
import { failureText } from '@/utils/failureText'
import { InfoSection, InfoRow, KeyValueTags, UsageCard, EventsSection, SummaryBadge, SummaryText, Th, Tx, ObjectUnreadable, InfoGrid, SummaryRow, SectionLoading, SectionEmpty, SectionFailed } from './DetailCommon'
import { fmtRel, fmtTs } from './detailFormat'
import { usePagination } from './usePagination'
import { DescribeFailure } from './DescribeFailure'
import { useNodeData } from './node-info/useNodeData'
import { nodeAllocatedView, readyChangedAt } from './node-info/nodeAllocated'
import NodeActions from './node-info/NodeActions'
import NodeGpuInfo from './node-info/NodeGpuInfo'
import NodePrometheusMetrics from './node-info/NodePrometheusMetrics'
import NodePodsList from './node-info/NodePodsList'
import { Table, TableHead, TableBody } from '@/components/ui/Table'
import { ValueChip } from '@/components/ui/ValueChip'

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
    : tr('nodes.detail.noMetrics', 'No metrics')

  if (isLoading) return <SectionLoading label={tr('nodes.detail.loading', 'Loading node details…')} />
  if (forbidden) return <ObjectUnreadable kind="Node" name={name} />
  if (isError) return <DescribeFailure error={describeError} />
  if (!nodeDescribe) return <p className="text-fg-neutral-muted">{tr('nodes.detail.notFound', 'Node details not found.')}</p>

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
            <SummaryRow>
              <SummaryText label="Ready" value={isReady ? 'Yes' : 'No'} />
              <SummaryBadge label="Taints" value={nodeDescribe.taints?.length || 0} color={nodeDescribe.taints?.length > 0 ? 'amber' : 'default'} />
              <SummaryBadge label="Conditions" value={nodeDescribe.conditions?.length || 0} />
              <SummaryBadge label="Roles" value={nodeRoles.length > 0 ? nodeRoles.join(', ') : 'worker'} />
            </SummaryRow>
          )
        })()}
      </div>

      {/* Metrics */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="border-l border-stroke-neutral-muted px-4 py-2">
          <p className="text-xs text-fg-neutral-muted"><Tx>Since Ready changed</Tx></p>
          <p className="text-base text-fg-neutral mt-1">{fmtRel(readyChangedAt(nodeDescribe.conditions))}</p>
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
        <InfoGrid>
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
            <InfoRow key={label} label={label} value={val || '-'} asIs />
          ))}
        </InfoGrid>
      </InfoSection>

      {/* Capacity */}
      <InfoSection title="Capacity / Allocatable">
        {capacityRows.length > 0 ? (
          <div className="overflow-x-auto">
            <Table size="dense" fixed className="min-w-[540px]">
              <TableHead>
                <tr>
                  <Th className="text-left py-2 w-[38%]">Resource</Th>
                  <Th className="text-left py-2 w-[31%]">Allocatable</Th>
                  <Th className="text-left py-2 w-[31%]">Capacity</Th>
                </tr>
              </TableHead>
              <TableBody>
                {capacityRows.map((row) => (
                  <tr key={row.key} className="text-fg-neutral">
                    <td className="py-2 pr-2 font-mono">{row.key}</td>
                    <td className="py-2 pr-2">{row.allocatable}</td>
                    <td className="py-2 pr-2">{row.capacity}</td>
                  </tr>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : <SectionEmpty />}
      </InfoSection>

      {/* Allocated Resources: kubectl describe node's */}
      <InfoSection title="Allocated resources">
        {allocated.error ? (
          <SectionFailed data-testid="node-allocated-error"><Tx text="Could not read the node's pods: {{error}}" values={{ error: allocated.error }} /></SectionFailed>
        ) : allocated.rows.length > 0 ? (
          <>
            <p className="text-xs text-fg-neutral-muted mb-2"><Tx>Total limits may be over 100 percent, i.e., overcommitted.</Tx></p>
            {allocated.scope && (
              <p className="text-xs text-fg-neutral-muted mb-2" data-testid="node-allocated-scope"><Tx text="Counts only the pods in your namespaces ({{namespaces}})." values={{ namespaces: allocated.scope.join(', ') }} /></p>
            )}
            <div className="overflow-x-auto">
              <Table size="dense" fixed className="min-w-[540px]" data-testid="node-allocated">
                <TableHead>
                  <tr>
                    <Th className="text-left py-2 w-[38%]">Resource</Th>
                    <Th className="text-left py-2 w-[31%]">Requests</Th>
                    <Th className="text-left py-2 w-[31%]">Limits</Th>
                  </tr>
                </TableHead>
                <TableBody>
                  {allocated.rows.map((row) => (
                    <tr key={row.resource} className="text-fg-neutral">
                      <td className="py-2 pr-2 font-mono">{row.resource}</td>
                      <td className="py-2 pr-2">{row.requests}</td>
                      <td className="py-2 pr-2">{row.limits}</td>
                    </tr>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
        ) : <SectionEmpty />}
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
          <div className="space-y-2 text-xs text-fg-neutral">
            {nodeDescribe.conditions.map((c: any, i: number) => (
              <div key={`${c.type}-${i}`} className="flex items-start justify-between gap-4">
                <div>
                  <div className="font-medium text-fg-neutral">{c.type}</div>
                  <div className="text-fg-neutral-muted">{c.reason || '-'}</div>
                </div>
                <div className="text-right text-fg-neutral-muted">
                  <div>{c.status}</div>
                  <div>{fmtRel(c.last_transition_time)}</div>
                </div>
              </div>
            ))}
          </div>
        ) : <SectionEmpty />}
      </InfoSection>

      {/* Addresses & Taints */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <InfoSection title={tr('nodes.detail.addresses', 'Addresses')}>
          {nodeDescribe.addresses?.length > 0
            ? <div className="text-xs text-fg-neutral whitespace-pre-wrap break-all">{nodeDescribe.addresses.map((a: any) => `${a.type}: ${a.address}`).join('\n')}</div>
            : <SectionEmpty>{tr('common.none', 'None')}</SectionEmpty>}
        </InfoSection>
        <InfoSection title={tr('nodes.detail.taints', 'Taints')}>
          {nodeDescribe.taints?.length > 0
            ? <div className="text-xs text-fg-neutral whitespace-pre-wrap break-all">{nodeDescribe.taints.map((t: any) => `${t.key || ''}=${t.value || ''}:${t.effect || ''}`).join('\n')}</div>
            : <SectionEmpty>{tr('common.none', 'None')}</SectionEmpty>}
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
        scope={allocated.scope}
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
        <Table size="dense" fixed className="min-w-[400px]">
          <TableHead>
            <tr>
              <Th className="text-left py-1 w-[80%]">Name</Th>
              <Th className="text-left py-1 w-[20%]">Size</Th>
            </tr>
          </TableHead>
          <TableBody>
            {paged.map((img: any, i: number) => (
              <tr key={i} className="text-fg-neutral">
                <td className="py-1 pr-2 font-mono break-all">
                  {Array.isArray(img?.names) && img.names.length > 0 ? img.names[0] : '-'}
                </td>
                <td className="py-1 pr-2 font-mono">{fmtSize(img?.size)}</td>
              </tr>
            ))}
          </TableBody>
        </Table>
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
            <div className="text-xs font-semibold text-fg-neutral-muted mb-1"><Tx text="Attached ({{n}})" values={{ n: attached.length }} /></div>
            <div className="overflow-x-auto">
              <Table size="dense" fixed className="min-w-[400px]">
                <TableHead>
                  <tr>
                    <Th className="text-left py-1 w-[60%]">Volume name</Th>
                    <Th className="text-left py-1 w-[40%]">Device path</Th>
                  </tr>
                </TableHead>
                <TableBody>
                  {attached.map((va: any, i: number) => (
                    <tr key={i} className="text-fg-neutral">
                      <td className="py-1 pr-2 font-mono break-all">{va.name || '-'}</td>
                      <td className="py-1 pr-2 font-mono break-all">{va.device_path || '-'}</td>
                    </tr>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        )}
        {inUse.length > 0 && (
          <div>
            <div className="text-xs font-semibold text-fg-neutral-muted mb-1"><Tx text="In use ({{n}})" values={{ n: inUse.length }} /></div>
            <div className="flex flex-wrap gap-1">
              {inUse.map((vi: string, i: number) => (
                <ValueChip mono key={i} data-detail-chip="" className="break-all">
                  {vi}
                </ValueChip>
              ))}
            </div>
          </div>
        )}
      </div>
    </InfoSection>
  )
}
