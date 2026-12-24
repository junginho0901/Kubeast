import { useQuery } from '@tanstack/react-query'
import { api } from '@/services/api'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { openOnPress } from '@/components/openOnPress'
import { ConditionsTable, EventsSection, InfoSection, InfoRow, KeyValueTags, StatusBadge, Th, Tx } from '../DetailCommon'
import { fmtRel, fmtTs } from '../detailFormat'
import { ResourceLink } from '../ResourceLink'
import { usePagination } from '../usePagination'
import { useDrawerFollowsEvents } from '../useDrawerFollowsEvents'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { DescribeFailure, DescribeStale } from '../DescribeFailure'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { LinkButton } from '@/components/ui/LinkButton'
import { statusBadgeTone as pvTone } from '@/pages/storage/pvs/pvHelpers'
import { statusBadgeTone as pvcTone } from '@/pages/storage/pvcs/pvcHelpers'
import { podStatusTone } from '@/pages/workloads/pods/podHelpers'

interface PVCDataSourceRef {
  kind?: string | null
  name?: string | null
  api_group?: string | null
  namespace?: string | null
}

interface PVCBoundPVSummary {
  name?: string | null
  status?: string | null
  capacity?: string | null
  access_modes?: string[] | null
  storage_class?: string | null
  reclaim_policy?: string | null
  volume_mode?: string | null
}

interface PVCUsedByPod {
  name?: string | null
  namespace?: string | null
  status?: string | null
  phase?: string | null
  node_name?: string | null
  ready?: string | null
  restart_count?: number | null
  volume_names?: string[] | null
  created_at?: string | null
}

interface PVCDescribeResponse {
  uid?: string
  resource_version?: string
  status?: string
  capacity?: string
  requested?: string
  storage_class?: string
  volume_mode?: string
  volume_name?: string
  access_modes?: string[]
  requested_access_modes?: string[]
  labels?: Record<string, string>
  annotations?: Record<string, string>
  finalizers?: string[]
  created_at?: string
  selected_node?: string | null
  data_source?: PVCDataSourceRef | null
  data_source_ref?: PVCDataSourceRef | null
  bound_pv?: PVCBoundPVSummary | null
  used_by_pods?: PVCUsedByPod[]
  conditions?: Array<Record<string, unknown>>
  resize_conditions?: Array<Record<string, unknown>>
  filesystem_resize_pending?: boolean
  events?: Array<Record<string, unknown>>
  events_error?: string
}

function formatDataSourceRef(ref?: PVCDataSourceRef | null): string {
  if (!ref) return '-'
  const kind = ref.kind || 'UnknownKind'
  const name = ref.name || '-'
  const apiGroup = ref.api_group ? ` (${ref.api_group})` : ''
  const namespace = ref.namespace ? ` [ns:${ref.namespace}]` : ''
  return `${kind}/${name}${apiGroup}${namespace}`
}

export default function PVCDetail({ name, namespace, rawJson }: { name: string; namespace?: string; rawJson?: Record<string, unknown> }) {
  const { open: openDetail } = useResourceDetail()
  const { data: describe, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['pvc-describe', namespace, name],
    queryFn: () => api.describePVC(namespace as string, name) as Promise<PVCDescribeResponse>,
    enabled: !!namespace && !!name,
    retry: false,
  })
  useDrawerFollowsEvents({ describeKey: ['pvc-describe', namespace, name], answer: describe, kind: 'PersistentVolumeClaim', namespace, name })

  useResourceDetailOverlay({ kind: 'PersistentVolumeClaim', name, namespace, describe })

  const meta = (rawJson?.metadata ?? {}) as Record<string, unknown>
  const spec = (rawJson?.spec ?? {}) as Record<string, unknown>
  const status = (rawJson?.status ?? {}) as Record<string, unknown>
  const labels = (describe?.labels ?? (meta.labels as Record<string, string> | undefined) ?? {})
  const annotations = (describe?.annotations ?? (meta.annotations as Record<string, string> | undefined) ?? {})
  // the volume's modes once bound (kubectl's Access Modes), and what the claim asks for
  const accessModes = (describe?.access_modes ?? (spec.volumeName ? (status.accessModes as string[] | undefined) : undefined) ?? [])
  const requestedAccessModes = (describe?.requested_access_modes ?? (spec.accessModes as string[] | undefined) ?? [])
  const capacity = (status.capacity as Record<string, string>) ?? {}
  const requested =
    (((spec.resources as Record<string, unknown> | undefined)?.requests as Record<string, string> | undefined) ?? {})
  const createdAt = describe?.created_at ?? (meta.creationTimestamp as string | undefined)
  const statusPhase = String(describe?.status ?? status.phase ?? '-')
  const capacityStorage = String(describe?.capacity ?? capacity.storage ?? '-')
  const requestedStorage = String(describe?.requested ?? requested.storage ?? '-')
  const storageClass = String(describe?.storage_class ?? spec.storageClassName ?? '-')
  const volumeMode = String(describe?.volume_mode ?? spec.volumeMode ?? 'Filesystem')
  const volumeName = String(describe?.volume_name ?? spec.volumeName ?? '-')
  const finalizers = Array.isArray(describe?.finalizers) ? describe.finalizers : []
  const conditions = Array.isArray(describe?.conditions) ? describe.conditions : (Array.isArray(status.conditions) ? status.conditions : [])
  const resizeConditions = Array.isArray(describe?.resize_conditions) ? describe.resize_conditions : []
  const selectedNode = describe?.selected_node || annotations['volume.kubernetes.io/selected-node'] || '-'
  // describe 가 비어있을 수 있으므로 rawJson spec 도 fallback 으로 사용
  const rawDataSource = (spec.dataSource as Record<string, unknown> | undefined)
  const rawDataSourceRef = (spec.dataSourceRef as Record<string, unknown> | undefined)
  const effectiveDataSource: PVCDataSourceRef | null = describe?.data_source ?? (rawDataSource
    ? { kind: rawDataSource.kind as string | null, name: rawDataSource.name as string | null, api_group: rawDataSource.apiGroup as string | null }
    : null)
  const effectiveDataSourceRef: PVCDataSourceRef | null = describe?.data_source_ref ?? (rawDataSourceRef
    ? {
        kind: rawDataSourceRef.kind as string | null,
        name: rawDataSourceRef.name as string | null,
        api_group: rawDataSourceRef.apiGroup as string | null,
        namespace: rawDataSourceRef.namespace as string | null,
      }
    : null)
  const boundPv = describe?.bound_pv ?? null
  const usedByPods = Array.isArray(describe?.used_by_pods) ? describe.used_by_pods : []
  const { items: displayedUsedByPods, nav: usedByPodsNav } = usePagination(usedByPods, 10)
  const hasResizePending = !!describe?.filesystem_resize_pending
  const resizeState = hasResizePending
    ? 'Pending (FileSystemResizePending)'
    : resizeConditions.length > 0
      ? resizeConditions
        .map((c) => `${String(c['type'] ?? '-')}:${String(c['status'] ?? '-')}`)
        .join(', ')
      : '-'

  return (
    <>
      <InfoSection title="PersistentVolumeClaim info">
        <div className="space-y-2">
          <InfoRow label="Name" value={name} />
          {namespace && <InfoRow label="Namespace" value={namespace} />}
          <InfoRow label="Status" value={<StatusBadge status={statusPhase} tone={pvcTone(statusPhase)} />} />
          <InfoRow label="Capacity" value={capacityStorage} />
          <InfoRow label="Requested" value={requestedStorage} />
          <InfoRow label="Access modes" value={accessModes.join(', ') || '-'} />
          <InfoRow label="Requested access modes" value={requestedAccessModes.join(', ') || '-'} />
          <InfoRow label="StorageClass" value={storageClass && storageClass !== '-' ? <ResourceLink kind="StorageClass" name={storageClass} /> : '-'} />
          <InfoRow label="Volume mode" value={volumeMode} />
          <InfoRow label="Volume name" value={volumeName && volumeName !== '-' ? <ResourceLink kind="PersistentVolume" name={volumeName} /> : '-'} />
          <InfoRow label="Selected Node" value={selectedNode} />
          {effectiveDataSource && <InfoRow label="Data source" value={formatDataSourceRef(effectiveDataSource)} />}
          {effectiveDataSourceRef && <InfoRow label="Data source ref" value={formatDataSourceRef(effectiveDataSourceRef)} />}
          <InfoRow label="Resize state" value={resizeState} />
          {describe?.uid && <InfoRow label="UID" value={<span className="font-mono text-xs break-all">{String(describe.uid)}</span>} />}
          {describe?.resource_version && <InfoRow label="Resource version" value={<span className="font-mono text-xs">{String(describe.resource_version)}</span>} />}
          <InfoRow label="Created" value={createdAt ? `${fmtTs(createdAt)} (${fmtRel(createdAt)})` : '-'} />
        </div>
      </InfoSection>
      {isLoading && <p className="text-xs text-fg-neutral-muted"><Tx>Loading details...</Tx></p>}
      <DescribeFailure error={describe ? null : describeError} showingRow />
      <DescribeStale error={describeError} readAt={dataUpdatedAt} />
      {boundPv?.name && (
        <InfoSection title="Bound PersistentVolume">
          <div className="space-y-2">
            <InfoRow
              label="Name"
              value={(
                <LinkButton
                  className="break-all text-left"
                  onClick={() => openDetail({ kind: 'PersistentVolume', name: String(boundPv.name) })}
                >
                  {String(boundPv.name)}
                </LinkButton>
              )}
            />
            <InfoRow label="Status" value={<StatusBadge status={String(boundPv.status ?? '-')} tone={pvTone(String(boundPv.status ?? '-'))} />} />
            <InfoRow label="Capacity" value={String(boundPv.capacity ?? '-')} />
            <InfoRow label="Access modes" value={Array.isArray(boundPv.access_modes) ? boundPv.access_modes.join(', ') || '-' : '-'} />
            <InfoRow label="StorageClass" value={String(boundPv.storage_class ?? '-')} />
            <InfoRow label="Reclaim policy" value={String(boundPv.reclaim_policy ?? '-')} />
            <InfoRow label="Volume mode" value={String(boundPv.volume_mode ?? '-')} />
          </div>
        </InfoSection>
      )}
      {usedByPods.length > 0 && (
        <InfoSection title="Used by Pods ({{n}})" titleValues={{ n: usedByPods.length }}>
          <div className="overflow-x-auto">
            <Table size="dense" fixed className="min-w-[640px] max-sm:min-w-[667px]">
              <TableHead>
                <tr>
                  <Th className="text-left py-2 w-[24%]">Pod</Th>
                  <Th className="text-left py-2 w-[12%]">Status</Th>
                  <Th className="text-left py-2 w-[8%]">Ready</Th>
                  <Th className="text-left py-2 w-[10%]">Restarts</Th>
                  <Th className="text-left py-2 w-[18%]">Node</Th>
                  <Th className="text-left py-2 w-[18%]">Mounted as</Th>
                  <Th className="text-left py-2 w-[10%]">Age</Th>
                </tr>
              </TableHead>
              <TableBody>
                {displayedUsedByPods.map((pod, idx) => (
                  <tr
                    key={`${pod.namespace ?? namespace}-${pod.name ?? '-'}-${idx}`}
                    className="text-fg-neutral hover:bg-bg-layer-default/40 cursor-pointer"
                    {...openOnPress(() => {
                      const podNamespace = pod.namespace || namespace
                      if (!pod.name || !podNamespace) return
                      openDetail({ kind: 'Pod', name: String(pod.name), namespace: String(podNamespace) })
                    })}
                  >
                    <td className="py-2 pr-2">
                      <span className="block truncate font-mono" title={String(pod.name ?? '-')}>{String(pod.name ?? '-')}</span>
                    </td>
                    <td className="py-2 pr-2">
                      <StatusBadge status={String(pod.status ?? pod.phase ?? '-')} tone={podStatusTone(pod)} />
                    </td>
                    <td className="py-2 pr-2">{pod.ready || '-'}</td>
                    <td className="py-2 pr-2">{String(pod.restart_count ?? 0)}</td>
                    <td className="py-2 pr-2"><span className="block truncate" title={pod.node_name || undefined}>{pod.node_name || '-'}</span></td>
                    <td className="py-2 pr-2">
                      <span className="block truncate">{Array.isArray(pod.volume_names) ? pod.volume_names.join(', ') || '-' : '-'}</span>
                    </td>
                    <td className="py-2 pr-2">{fmtRel(pod.created_at)}</td>
                  </tr>
                ))}
              </TableBody>
            </Table>
            {usedByPodsNav}
          </div>
        </InfoSection>
      )}
      {finalizers.length > 0 && (
        <InfoSection title="Finalizers">
          <div className="space-y-1 text-xs text-fg-neutral">
            {finalizers.map((finalizer: string, idx: number) => (
              <div key={`${finalizer}-${idx}`} className="font-mono break-all">{finalizer}</div>
            ))}
          </div>
        </InfoSection>
      )}
      {conditions.length > 0 && (
        <InfoSection title="Conditions">
          <ConditionsTable conditions={conditions} />
        </InfoSection>
      )}
      {Object.keys(labels).length > 0 && <InfoSection title="Labels"><KeyValueTags data={labels} /></InfoSection>}
      {Object.keys(annotations).length > 0 && <InfoSection title="Annotations"><KeyValueTags data={annotations} /></InfoSection>}
      <EventsSection events={describe?.events} error={describe?.events_error} loading={isLoading} />
    </>
  )
}
