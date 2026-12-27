import { useQuery } from '@tanstack/react-query'
import { api } from '@/services/api'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { openOnPress } from '@/components/openOnPress'
import { EventsSection, InfoSection, InfoRow, KeyValueTags, StatusBadge, SectionFailed, Th, Tx } from '../DetailCommon'
import { fmtRel, fmtTs } from '../detailFormat'
import { usePagination } from '../usePagination'
import { allowedTopologyLines } from '../netstoreDetail'
import { useDrawerFollowsEvents } from '../useDrawerFollowsEvents'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { DescribeFailure, DescribeStale } from '../DescribeFailure'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { ValueChip } from '@/components/ui/ValueChip'
import { Badge } from '@/components/ui/Badge'
import { statusBadgeTone as pvTone } from '@/pages/storage/pvs/pvHelpers'
import { statusBadgeTone as pvcTone } from '@/pages/storage/pvcs/pvcHelpers'

interface StorageClassRelatedPV {
  name?: string | null
  status?: string | null
  capacity?: string | null
  claim_ref?: { namespace?: string | null; name?: string | null } | null
  created_at?: string | null
}

interface StorageClassRelatedPVC {
  name?: string | null
  namespace?: string | null
  status?: string | null
  requested?: string | null
  capacity?: string | null
  volume_name?: string | null
  created_at?: string | null
}

interface StorageClassDescribeResponse {
  uid?: string
  resource_version?: string
  provisioner?: string | null
  reclaim_policy?: string | null
  volume_binding_mode?: string | null
  allow_volume_expansion?: boolean | null
  is_default?: boolean
  parameters?: Record<string, string>
  mount_options?: string[]
  allowed_topologies?: Array<{ match_label_expressions?: Array<{ key?: string; values?: string[] }> }>
  labels?: Record<string, string>
  annotations?: Record<string, string>
  finalizers?: string[]
  created_at?: string | null
  usage?: {
    pv_count?: number
    pv_bound_count?: number
    pvc_count?: number
    pvc_bound_count?: number
  }
  related_pvs?: StorageClassRelatedPV[]
  related_pvcs?: StorageClassRelatedPVC[]
  events?: Array<Record<string, unknown>>
  events_error?: string
  // the volumes or claims could not be listed: there is no usage to show
  usage_error?: string
  claims_counted_in?: string[]
  claims_not_read_in?: string[]
  // the refusal in one sentence, with its reason; the screen shows claims_not_read_in instead
  usage_partial?: string
}

export default function StorageClassDetail({ name, rawJson }: { name: string; rawJson?: Record<string, unknown> }) {
  const { open: openDetail } = useResourceDetail()
  const { data: describe, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['storageclass-describe', name],
    queryFn: () => api.describeStorageClass(name) as Promise<StorageClassDescribeResponse>,
    enabled: !!name,
    retry: false,
  })
  useDrawerFollowsEvents({ describeKey: ['storageclass-describe', name], answer: describe, kind: 'StorageClass', name })

  useResourceDetailOverlay({ kind: 'StorageClass', name, describe })

  const meta = (rawJson?.metadata ?? {}) as Record<string, unknown>
  const labels = (describe?.labels ?? (meta.labels as Record<string, string> | undefined) ?? {})
  const annotations = (describe?.annotations ?? (meta.annotations as Record<string, string> | undefined) ?? {})
  const parameters = (describe?.parameters ?? (rawJson?.parameters as Record<string, string> | undefined) ?? {})
  const mountOptions = Array.isArray(describe?.mount_options)
    ? describe.mount_options
    : (Array.isArray(rawJson?.mountOptions) ? rawJson?.mountOptions : [])
  const allowedTopologies = allowedTopologyLines(describe?.allowed_topologies)
  const finalizers = Array.isArray(describe?.finalizers) ? describe.finalizers : []
  // without the describe answer, the list's row (is_default) or the object's annotation; neither is not read
  const isDefault = describe
    ? !!describe.is_default
    : typeof rawJson?.is_default === 'boolean'
      ? rawJson.is_default
      : rawJson?.metadata
        ? annotations['storageclass.kubernetes.io/is-default-class'] === 'true' || annotations['storageclass.beta.kubernetes.io/is-default-class'] === 'true'
        : undefined
  const relatedPVs = Array.isArray(describe?.related_pvs) ? describe.related_pvs : []
  const relatedPVCs = Array.isArray(describe?.related_pvcs) ? describe.related_pvcs : []
  // every related volume and claim, paged (the tables cut at 50 without a word before)
  const { items: pagedPVs, nav: pvsNav } = usePagination(relatedPVs, 10)
  const { items: pagedPVCs, nav: pvcsNav } = usePagination(relatedPVCs, 10)
  const createdAt = describe?.created_at ?? (meta.creationTimestamp as string | undefined)

  const usage = describe?.usage ?? {}
  const pvCount = Number(usage.pv_count || 0)
  const pvBoundCount = Number(usage.pv_bound_count || 0)
  const pvcCount = Number(usage.pvc_count || 0)
  const pvcBoundCount = Number(usage.pvc_bound_count || 0)
  // no count because a read failed is "—", not the "-" of a class nothing uses
  const noCount = describe?.usage_error ? '—' : '-'
  // the volumes may be counted where only the claims were not
  const pvRatio = pvCount > 0 ? `${pvBoundCount}/${pvCount}` : describe?.usage ? '-' : noCount
  const pvcRatio = pvcCount > 0 ? `${pvcBoundCount}/${pvcCount}` : noCount
  const successRate = pvCount > 0 ? Math.round((pvBoundCount / pvCount) * 100) : null
  const successTone = successRate == null
    ? 'neutral'
    : successRate >= 90
      ? 'positive'
      : successRate >= 70
        ? 'warning'
        : 'critical'

  return (
    <>
      <InfoSection title="StorageClass info">
        <div className="space-y-2">
          <InfoRow label="Name" value={name} />
          <InfoRow label="Provisioner" value={String(describe?.provisioner ?? rawJson?.provisioner ?? '-')} />
          <InfoRow label="Default class" value={isDefault === undefined ? '—' : isDefault ? 'Yes' : 'No'} />
          <InfoRow label="Reclaim policy" value={String(describe?.reclaim_policy ?? rawJson?.reclaimPolicy ?? '-')} />
          <InfoRow label="Volume binding mode" value={String(describe?.volume_binding_mode ?? rawJson?.volumeBindingMode ?? '-')} />
          <InfoRow label="Allow expansion" value={(describe?.allow_volume_expansion ?? rawJson?.allowVolumeExpansion) ? 'Yes' : 'No'} />
          <InfoRow label="Bound PVs / Total PVs" value={pvRatio} />
          <InfoRow label="Bound PVCs / Total PVCs" value={pvcRatio} />
          {describe?.claims_counted_in?.length ? (
            <p className="text-xs text-fg-neutral-muted" data-testid="storageclass-claims-scope"><Tx text="The claims are counted only in the namespaces you have access to: {{namespaces}}" values={{ namespaces: describe.claims_counted_in.join(', ') }} /></p>
          ) : null}
          {describe?.claims_not_read_in?.length ? (
            <p className="text-xs text-fg-warning" data-testid="storageclass-claims-refused"><Tx text="The claims of these namespaces are not counted, as the cluster refused the read: {{namespaces}}" values={{ namespaces: describe.claims_not_read_in.join(', ') }} /></p>
          ) : null}
          {describe?.usage_error && (
            <SectionFailed><Tx text={describe.usage ? 'Could not count the claims of this StorageClass: {{error}}' : 'Could not count the volumes and claims of this StorageClass: {{error}}'} values={{ error: describe.usage_error }} /></SectionFailed>
          )}
          {successRate !== null && (
            <InfoRow
              label="Provisioning success rate"
              value={<Badge tone={successTone}>{successRate}%</Badge>}
            />
          )}
          {describe?.uid && <InfoRow label="UID" value={<span className="font-mono text-xs break-all">{String(describe.uid)}</span>} />}
          {describe?.resource_version && <InfoRow label="Resource version" value={<span className="font-mono text-xs break-all">{String(describe.resource_version)}</span>} />}
          <InfoRow label="Created" value={createdAt ? `${fmtTs(createdAt)} (${fmtRel(createdAt)})` : '-'} />
        </div>
      </InfoSection>
      {isLoading && <p className="text-xs text-fg-neutral-muted"><Tx>Loading details...</Tx></p>}
      <DescribeFailure error={describe ? null : describeError} showingRow />
      <DescribeStale error={describeError} readAt={dataUpdatedAt} />

      {Object.keys(parameters).length > 0 && (
        <InfoSection title="Parameters">
          <KeyValueTags data={parameters} />
        </InfoSection>
      )}
      {mountOptions.length > 0 && (
        <InfoSection title="Mount options">
          <div className="flex flex-wrap gap-2">
            {mountOptions.map((opt, idx) => (
              <ValueChip key={`${opt}-${idx}`} data-detail-tag="" className="break-all">{String(opt)}</ValueChip>
            ))}
          </div>
        </InfoSection>
      )}
      {allowedTopologies.length > 0 && (
        <InfoSection title="Allowed topologies">
          <div className="space-y-1 text-xs text-fg-neutral">
            {allowedTopologies.map((line) => (
              <div key={line} className="font-mono text-xs wrap-break-word">{line}</div>
            ))}
          </div>
        </InfoSection>
      )}
      {relatedPVs.length > 0 && (
        <InfoSection title="Related PersistentVolumes ({{n}})" titleValues={{ n: relatedPVs.length }}>
          <div className="overflow-x-auto">
            <Table size="dense" fixed className="min-w-[620px]">
              <TableHead>
                <tr>
                  <Th className="text-left py-2 w-[34%]">Name</Th>
                  <Th className="text-left py-2 w-[14%]">Status</Th>
                  <Th className="text-left py-2 w-[14%]">Capacity</Th>
                  <Th className="text-left py-2 w-[22%]">Claim</Th>
                  <Th className="text-left py-2 w-[16%]">Age</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedPVs.map((pv, idx) => {
                  const claimText = pv.claim_ref?.name
                    ? `${pv.claim_ref?.namespace || '-'}/${pv.claim_ref?.name}`
                    : '-'
                  return (
                    <tr
                      key={`${pv.name || '-'}-${idx}`}
                      className="text-fg-neutral hover:bg-bg-layer-default/40 cursor-pointer"
                      {...openOnPress(() => {
                        if (!pv.name) return
                        openDetail({ kind: 'PersistentVolume', name: String(pv.name) })
                      })}
                    >
                      <td className="py-2 pr-2">
                        <span className="block truncate font-mono" title={String(pv.name || '-')}>{String(pv.name || '-')}</span>
                      </td>
                      <td className="py-2 pr-2"><StatusBadge status={String(pv.status || '-')} tone={pvTone(String(pv.status || '-'))} /></td>
                      <td className="py-2 pr-2">{String(pv.capacity || '-')}</td>
                      <td className="py-2 pr-2"><span className="block truncate">{claimText}</span></td>
                      <td className="py-2 pr-2">{fmtRel(pv.created_at)}</td>
                    </tr>
                  )
                })}
              </TableBody>
            </Table>
            {pvsNav}
          </div>
        </InfoSection>
      )}
      {relatedPVCs.length > 0 && (
        <InfoSection title="Related PersistentVolumeClaims ({{n}})" titleValues={{ n: relatedPVCs.length }}>
          <div className="overflow-x-auto">
            <Table size="dense" fixed className="min-w-[640px]">
              <TableHead>
                <tr>
                  <Th className="text-left py-2 w-[26%]">PVC</Th>
                  <Th className="text-left py-2 w-[12%]">Status</Th>
                  <Th className="text-left py-2 w-[14%]">Requested</Th>
                  <Th className="text-left py-2 w-[14%]">Capacity</Th>
                  <Th className="text-left py-2 w-[20%]">Volume</Th>
                  <Th className="text-left py-2 w-[14%]">Age</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedPVCs.map((pvc, idx) => (
                  <tr
                    key={`${pvc.namespace || '-'}-${pvc.name || '-'}-${idx}`}
                    className="text-fg-neutral hover:bg-bg-layer-default/40 cursor-pointer"
                    {...openOnPress(() => {
                      if (!pvc.name || !pvc.namespace) return
                      openDetail({ kind: 'PersistentVolumeClaim', name: String(pvc.name), namespace: String(pvc.namespace) })
                    })}
                  >
                    <td className="py-2 pr-2">
                      <span className="block truncate font-mono" title={`${pvc.namespace || '-'}/${pvc.name || '-'}`}>
                        {`${pvc.namespace || '-'}/${pvc.name || '-'}`}
                      </span>
                    </td>
                    <td className="py-2 pr-2"><StatusBadge status={String(pvc.status || '-')} tone={pvcTone(String(pvc.status || '-'))} /></td>
                    <td className="py-2 pr-2">{String(pvc.requested || '-')}</td>
                    <td className="py-2 pr-2">{String(pvc.capacity || '-')}</td>
                    <td className="py-2 pr-2"><span className="block truncate" title={pvc.volume_name ? String(pvc.volume_name) : undefined}>{String(pvc.volume_name || '-')}</span></td>
                    <td className="py-2 pr-2">{fmtRel(pvc.created_at)}</td>
                  </tr>
                ))}
              </TableBody>
            </Table>
            {pvcsNav}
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
      {Object.keys(labels).length > 0 && <InfoSection title="Labels"><KeyValueTags data={labels} /></InfoSection>}
      {Object.keys(annotations).length > 0 && <InfoSection title="Annotations"><KeyValueTags data={annotations} /></InfoSection>}
      <EventsSection events={describe?.events} error={describe?.events_error} loading={isLoading} />
    </>
  )
}
