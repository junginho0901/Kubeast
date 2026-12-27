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

// spec.nodeAffinity (the server sends it as JSON) the way kubectl describe pv prints it: one line per required term,
// "key operator [values]". Anything else stays as the server wrote it.
function nodeAffinityLines(value: string): string[] | null {
  if (!value || value === '-') return null
  try {
    const terms = JSON.parse(value)?.required?.nodeSelectorTerms
    if (!Array.isArray(terms) || terms.length === 0) return null
    return terms.map((term: { matchExpressions?: any[]; matchFields?: any[] }, i: number) => {
      const reqs = [...(term.matchExpressions ?? []), ...(term.matchFields ?? [])]
      return `Term ${i}: ${reqs.map((r) => `${r.key} ${String(r.operator ?? '').toLowerCase()}${Array.isArray(r.values) && r.values.length ? ` [${r.values.join(', ')}]` : ''}`).join(', ')}`
    })
  } catch {
    return null
  }
}

interface PVClaimRef {
  namespace?: string | null
  name?: string | null
  uid?: string | null
}

interface PVBoundClaimSummary {
  namespace?: string | null
  name?: string | null
  status?: string | null
  requested?: string | null
  capacity?: string | null
  storage_class?: string | null
  volume_mode?: string | null
  access_modes?: string[] | null
}

interface PVUsedByPod {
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

interface PVDescribeResponse {
  uid?: string
  resource_version?: string
  status?: string
  capacity?: string
  access_modes?: string[]
  storage_class?: string
  reclaim_policy?: string
  volume_mode?: string
  claim_ref?: PVClaimRef | null
  source?: string | null
  driver?: string | null
  volume_handle?: string | null
  node_affinity?: string | null
  volume_attributes?: Record<string, string> | null
  labels?: Record<string, string>
  annotations?: Record<string, string>
  finalizers?: string[]
  created_at?: string
  last_phase_transition_time?: string | null
  bound_claim?: PVBoundClaimSummary | null
  used_by_pods?: PVUsedByPod[]
  conditions?: Array<Record<string, unknown>>
  events?: Array<Record<string, unknown>>
  events_error?: string
  bound_claim_error?: string
  used_by_pods_error?: string
  reason?: string | null
  message?: string | null
}

// the service's own reason is said in the screen's language; a cluster's words stay as they are
const unreadReason = (reason: string) =>
  reason === 'the claim is in a namespace outside yours' ? <Tx>the claim is in a namespace outside yours</Tx> : reason

export default function PVDetail({ name, rawJson }: { name: string; rawJson?: Record<string, unknown> }) {
  const { open: openDetail } = useResourceDetail()
  const { data: describe, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['pv-describe', name],
    queryFn: () => api.describePV(name) as Promise<PVDescribeResponse>,
    enabled: !!name,
    retry: false,
  })
  useDrawerFollowsEvents({ describeKey: ['pv-describe', name], answer: describe, kind: 'PersistentVolume', name })

  useResourceDetailOverlay({ kind: 'PersistentVolume', name, describe })

  const meta = (rawJson?.metadata ?? {}) as Record<string, unknown>
  const spec = (rawJson?.spec ?? {}) as Record<string, unknown>
  const status = (rawJson?.status ?? {}) as Record<string, unknown>
  // the CSI volume's attributes from describe (the list's row has none), the object's until it comes
  const csiSpec = (spec.csi as Record<string, unknown> | undefined) ?? undefined
  const csiVolumeAttributes = describe ? (describe.volume_attributes ?? undefined) : ((csiSpec?.volumeAttributes as Record<string, string> | undefined) ?? undefined)
  const rawClaimRef = (spec.claimRef as Record<string, unknown> | undefined) ?? undefined
  const claimRef = (describe?.claim_ref ?? {
    namespace: rawClaimRef?.namespace as string | undefined,
    name: rawClaimRef?.name as string | undefined,
  }) as PVClaimRef | null

  const labels = (describe?.labels ?? (meta.labels as Record<string, string> | undefined) ?? {})
  const annotations = (describe?.annotations ?? (meta.annotations as Record<string, string> | undefined) ?? {})
  const statusPhase = String(describe?.status ?? status.phase ?? '-')
  const capacity = String(describe?.capacity ?? (spec.capacity as Record<string, string> | undefined)?.storage ?? '-')
  const accessModes = (describe?.access_modes ?? (spec.accessModes as string[] | undefined) ?? [])
  const storageClass = String(describe?.storage_class ?? spec.storageClassName ?? '-')
  const reclaimPolicy = String(describe?.reclaim_policy ?? spec.persistentVolumeReclaimPolicy ?? '-')
  const volumeMode = String(describe?.volume_mode ?? spec.volumeMode ?? 'Filesystem')
  const source = describe?.source ?? String(rawJson?.source ?? '-')
  const driver = describe?.driver ?? String(rawJson?.driver ?? '-')
  const volumeHandle = describe?.volume_handle ?? String(rawJson?.volume_handle ?? '-')
  const nodeAffinity = describe?.node_affinity ?? String(rawJson?.node_affinity ?? '-')
  const createdAt = describe?.created_at ?? (meta.creationTimestamp as string | undefined)
  const lastPhaseTransitionTime = describe?.last_phase_transition_time ?? null
  const finalizers = Array.isArray(describe?.finalizers) ? describe.finalizers : []
  const conditions = Array.isArray(describe?.conditions)
    ? describe.conditions
    : (Array.isArray(status.conditions) ? status.conditions : [])
  const boundClaim = describe?.bound_claim ?? null
  const usedByPods = Array.isArray(describe?.used_by_pods) ? describe.used_by_pods : []
  const { items: displayedUsedByPods, nav: usedByPodsNav } = usePagination(usedByPods, 10)
  const claimText = claimRef?.name
    ? (claimRef.namespace ? `${claimRef.namespace}/${claimRef.name}` : String(claimRef.name))
    : '-'

  const sourceText = source && source !== '-'
    ? `${source}${driver && driver !== '-' ? ` (${driver})` : ''}`
    : (driver && driver !== '-' ? driver : '-')

  return (
    <>
      <InfoSection title="PersistentVolume info">
        <div className="space-y-2">
          <InfoRow label="Name" value={name} />
          <InfoRow label="Status" value={<StatusBadge status={statusPhase} tone={pvTone(statusPhase)} />} />
          <InfoRow label="Capacity" value={capacity} />
          <InfoRow label="Access modes" value={accessModes.join(', ') || '-'} />
          <InfoRow label="Reclaim policy" value={reclaimPolicy} />
          <InfoRow label="StorageClass" value={storageClass && storageClass !== '-' ? <ResourceLink kind="StorageClass" name={storageClass} /> : '-'} />
          <InfoRow label="Volume mode" value={volumeMode} />
          <InfoRow
            label="Claim"
            value={claimRef?.name ? (
              <ResourceLink kind="PersistentVolumeClaim" name={String(claimRef.name)} namespace={claimRef.namespace ? String(claimRef.namespace) : undefined} />
            ) : claimText}
          />
          <InfoRow label="Source" value={sourceText} />
          <InfoRow label="Volume handle" value={volumeHandle && volumeHandle !== '-' ? <span className="font-mono break-all text-xs">{volumeHandle}</span> : '-'} />
          <InfoRow
            label="Node affinity"
            value={nodeAffinityLines(nodeAffinity)?.map((line) => <div key={line} className="font-mono text-xs">{line}</div>) ?? nodeAffinity}
          />
          {describe?.uid && <InfoRow label="UID" value={<span className="font-mono text-xs break-all">{String(describe.uid)}</span>} />}
          {describe?.resource_version && <InfoRow label="Resource version" value={<span className="font-mono text-xs break-all">{String(describe.resource_version)}</span>} />}
          <InfoRow label="Created" value={createdAt ? `${fmtTs(createdAt)} (${fmtRel(createdAt)})` : '-'} />
          {lastPhaseTransitionTime && (
            <InfoRow
              label="Last phase transition"
              value={`${fmtTs(lastPhaseTransitionTime)} (${fmtRel(lastPhaseTransitionTime)})`}
            />
          )}
          {describe?.reason && <InfoRow label="Failure reason" value={String(describe.reason)} />}
          {describe?.message && <InfoRow label="Failure message" value={<span className="text-fg-critical-contrast wrap-break-word">{String(describe.message)}</span>} />}
        </div>
      </InfoSection>
      {isLoading && <p className="text-xs text-fg-neutral-muted"><Tx>Loading details...</Tx></p>}
      <DescribeFailure error={describe ? null : describeError} showingRow />
      <DescribeStale error={describeError} readAt={dataUpdatedAt} />
      {csiVolumeAttributes && Object.keys(csiVolumeAttributes).length > 0 && (
        <InfoSection title="Volume attributes">
          <KeyValueTags data={csiVolumeAttributes} />
        </InfoSection>
      )}
      {describe?.bound_claim_error && (
        <InfoSection title="Bound PersistentVolumeClaim">
          <p className="text-xs text-fg-warning" data-testid="pv-claim-unread"><Tx>Not read:</Tx> {unreadReason(describe.bound_claim_error)}</p>
        </InfoSection>
      )}
      {describe?.used_by_pods_error && (
        <InfoSection title="Used by Pods">
          <p className="text-xs text-fg-warning" data-testid="pv-pods-unread"><Tx>Not read:</Tx> {unreadReason(describe.used_by_pods_error)}</p>
        </InfoSection>
      )}
      {boundClaim?.name && (
        <InfoSection title="Bound PersistentVolumeClaim">
          <div className="space-y-2">
            <InfoRow
              label="Name"
              value={boundClaim.namespace ? (
                <LinkButton
                  className="break-all text-left"
                  onClick={() => openDetail({
                    kind: 'PersistentVolumeClaim',
                    name: String(boundClaim.name),
                    namespace: String(boundClaim.namespace),
                  })}
                >
                  {`${boundClaim.namespace}/${boundClaim.name}`}
                </LinkButton>
              ) : String(boundClaim.name)}
            />
            <InfoRow label="Status" value={<StatusBadge status={String(boundClaim.status ?? '-')} tone={pvcTone(String(boundClaim.status ?? '-'))} />} />
            <InfoRow label="Requested" value={String(boundClaim.requested ?? '-')} />
            <InfoRow label="Capacity" value={String(boundClaim.capacity ?? '-')} />
            <InfoRow label="StorageClass" value={String(boundClaim.storage_class ?? '-')} />
            <InfoRow label="Volume mode" value={String(boundClaim.volume_mode ?? '-')} />
            <InfoRow label="Access modes" value={Array.isArray(boundClaim.access_modes) ? boundClaim.access_modes.join(', ') || '-' : '-'} />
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
                    key={`${pod.namespace ?? claimRef?.namespace ?? '-'}-${pod.name ?? '-'}-${idx}`}
                    className="text-fg-neutral hover:bg-bg-layer-default/40 cursor-pointer"
                    {...openOnPress(() => {
                      const podNamespace = pod.namespace || claimRef?.namespace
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
