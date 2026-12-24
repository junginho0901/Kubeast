import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api } from '@/services/api'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { openOnPress } from '@/components/openOnPress'
import { EventsSection, InfoSection, InfoRow, KeyValueTags, StatusBadge, Th, Tx, SectionEmpty } from '../DetailCommon'
import { fmtRel, fmtTs } from '../detailFormat'
import { usePagination } from '../usePagination'
import { podsCount } from '../useServerPods'
import { PodsReadNote } from '../PodsReadNote'
import { volumeAttachmentState } from '../netstoreDetail'
import { useDrawerFollowsEvents } from '../useDrawerFollowsEvents'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { DescribeFailure, DescribeStale } from '../DescribeFailure'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { LinkButton } from '@/components/ui/LinkButton'
import { Callout } from '@/components/ui/Callout'
import { statusBadgeTone as attachmentTone } from '@/pages/storage/volumeattachments/volumeAttachmentHelpers'
import { statusBadgeTone as pvTone } from '@/pages/storage/pvs/pvHelpers'
import { podStatusTone } from '@/pages/workloads/pods/podHelpers'

interface VolumeAttachmentDescribeResponse {
  uid?: string
  resource_version?: string
  attacher?: string | null
  node_name?: string | null
  persistent_volume_name?: string | null
  source_inline_volume_spec?: Record<string, unknown> | string | null
  attached?: boolean | null
  attachment_metadata?: Record<string, string> | null
  attach_error?: { time?: string | null; message?: string | null } | null
  detach_error?: { time?: string | null; message?: string | null } | null
  labels?: Record<string, string>
  annotations?: Record<string, string>
  finalizers?: string[]
  created_at?: string | null
  pv_summary?: {
    name?: string | null
    status?: string | null
    capacity?: string | null
    access_modes?: string[] | null
    storage_class?: string | null
    reclaim_policy?: string | null
    volume_mode?: string | null
    source?: string | null
    driver?: string | null
    volume_handle?: string | null
  } | null
  events?: Array<Record<string, unknown>>
  events_error?: string
}

export default function VolumeAttachmentDetail({ name, rawJson }: { name: string; rawJson?: Record<string, unknown> }) {
  const { t } = useTranslation()
  const { open: openDetail } = useResourceDetail()
  const { data: describe, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['volumeattachment-describe', name],
    queryFn: () => api.describeVolumeAttachment(name) as Promise<VolumeAttachmentDescribeResponse>,
    enabled: !!name,
    retry: false,
  })
  useDrawerFollowsEvents({ describeKey: ['volumeattachment-describe', name], answer: describe, kind: 'VolumeAttachment', name })

  useResourceDetailOverlay({ kind: 'VolumeAttachment', name, describe })

  const meta = (rawJson?.metadata ?? {}) as Record<string, unknown>
  const spec = (rawJson?.spec ?? {}) as Record<string, unknown>
  const status = (rawJson?.status ?? {}) as Record<string, unknown>
  const source = (spec.source ?? {}) as Record<string, unknown>

  const labels = (describe?.labels ?? (meta.labels as Record<string, string> | undefined) ?? {})
  const annotations = (describe?.annotations ?? (meta.annotations as Record<string, string> | undefined) ?? {})
  const finalizers = Array.isArray(describe?.finalizers) ? describe.finalizers : []
  const pvSummary = describe?.pv_summary ?? null
  const createdAt = describe?.created_at ?? (meta.creationTimestamp as string | undefined)
  const attached = describe?.attached ?? (status.attached as boolean | null | undefined) ?? null
  const nodeName = String(describe?.node_name || spec.nodeName || '-')
  const attacher = String(describe?.attacher || spec.attacher || '-')
  // an inline volume (spec.source.inlineVolumeSpec) names no PersistentVolume: "-"
  const pvName = String(describe?.persistent_volume_name || source.persistentVolumeName || '-')

  const rawAttachError = (status.attachError ?? status.attach_error) as Record<string, unknown> | undefined
  const rawDetachError = (status.detachError ?? status.detach_error) as Record<string, unknown> | undefined
  // Status as the list's column says it (an attach or detach error first), and kubectl's ATTACHED beside it
  const state = volumeAttachmentState({
    attached,
    attach_error: describe ? describe.attach_error : (rawAttachError as VolumeAttachmentDescribeResponse['attach_error']),
    detach_error: describe ? describe.detach_error : (rawDetachError as VolumeAttachmentDescribeResponse['detach_error']),
  })
  const attachErrorMessage = String(describe?.attach_error?.message ?? rawAttachError?.message ?? '')
  const attachErrorTime = describe?.attach_error?.time ?? (rawAttachError?.time as string | undefined) ?? null
  const detachErrorMessage = String(describe?.detach_error?.message ?? rawDetachError?.message ?? '')
  const detachErrorTime = describe?.detach_error?.time ?? (rawDetachError?.time as string | undefined) ?? null
  const attachmentMetadata = (describe?.attachment_metadata ?? {}) as Record<string, string>
  const inlineVolumeSpec = describe?.source_inline_volume_spec

  // PV → PVC → Pods chain. Resolves bound PV (1 describe), then bound PVC
  // (1 describe), then the PVC's used_by_pods list (already in PVC describe).
  // Each fetch is independent and react-query dedupes if same PV viewed twice.
  const { data: pvDescribe } = useQuery({
    queryKey: ['va-chain-pv', pvName],
    queryFn: () => api.describePV(pvName),
    enabled: pvName !== '-' && !!pvName,
    staleTime: 30_000,
  })
  const boundClaim = (pvDescribe?.bound_claim ?? pvDescribe?.claim_ref) as
    | { name?: string; namespace?: string }
    | undefined
  const { data: pvcDescribe, error: pvcError } = useQuery({
    queryKey: ['va-chain-pvc', boundClaim?.namespace, boundClaim?.name],
    queryFn: () => api.describePVC(boundClaim!.namespace!, boundClaim!.name!),
    enabled: !!boundClaim?.name && !!boundClaim?.namespace,
    staleTime: 30_000,
  })
  const chainPods = Array.isArray(pvcDescribe?.used_by_pods) ? pvcDescribe.used_by_pods : []
  // the claim's describe was not read (on the way, failed or refused): no "0 pods", no "No pod currently mounts"
  const chainUnread = !Array.isArray(pvcDescribe?.used_by_pods)
  // the claim's describe answered but its pods were not listed (the server says why): that is a failure, not a wait
  const podsNotListed = !!pvcDescribe && chainUnread
    ? new Error(typeof pvcDescribe.used_by_pods_error === 'string' && pvcDescribe.used_by_pods_error ? pvcDescribe.used_by_pods_error : t('volumeattachments.podsNotListed', 'The pods of this claim were not listed.'))
    : null
  const { items: pagedChainPods, nav: chainPodsNav } = usePagination(chainPods, 10)

  return (
    <>
      <InfoSection title="VolumeAttachment info">
        <div className="space-y-2">
          <InfoRow label="Name" value={name} />
          <InfoRow label="Status" value={<StatusBadge status={state.status} tone={attachmentTone(state.status)} label={t(`volumeattachments.status.${state.status}`, state.status)} />} />
          <InfoRow label="Attached" value={state.attached} />
          <InfoRow label="Attacher" value={attacher} />
          <InfoRow
            label="Node"
            value={nodeName !== '-' ? (
              <LinkButton
                className="break-all text-left"
                onClick={() => openDetail({ kind: 'Node', name: nodeName })}
              >
                {nodeName}
              </LinkButton>
            ) : '-'}
          />
          <InfoRow
            label="PersistentVolume"
            value={pvName !== '-' ? (
              <LinkButton
                className="break-all text-left"
                onClick={() => openDetail({ kind: 'PersistentVolume', name: pvName })}
              >
                {pvName}
              </LinkButton>
            ) : '-'}
          />
          {describe?.uid && <InfoRow label="UID" value={<span className="font-mono text-xs break-all">{String(describe.uid)}</span>} />}
          {describe?.resource_version && <InfoRow label="Resource version" value={<span className="font-mono text-xs break-all">{String(describe.resource_version)}</span>} />}
          <InfoRow label="Created" value={createdAt ? `${fmtTs(createdAt)} (${fmtRel(createdAt)})` : '-'} />
        </div>
      </InfoSection>
      {isLoading && <p className="text-xs text-fg-neutral-muted"><Tx>Loading details...</Tx></p>}
      <DescribeFailure error={describe ? null : describeError} showingRow />
      <DescribeStale error={describeError} readAt={dataUpdatedAt} />

      {(attachErrorMessage || detachErrorMessage) && (
        <InfoSection title="Attach/Detach errors">
          <div className="space-y-2">
            {attachErrorMessage && (
              <Callout data-detail-card="" tone="critical" className="text-xs">
                <p className="text-fg-critical-contrast font-medium"><Tx>Attach error</Tx></p>
                <p className="mt-1 text-fg-neutral whitespace-pre-wrap wrap-break-word">{attachErrorMessage}</p>
                {attachErrorTime && <p className="mt-1 text-fg-neutral-muted">{fmtTs(attachErrorTime)} ({fmtRel(attachErrorTime)})</p>}
              </Callout>
            )}
            {detachErrorMessage && (
              <Callout data-detail-card="" tone="critical" className="text-xs">
                <p className="text-fg-critical-contrast font-medium"><Tx>Detach error</Tx></p>
                <p className="mt-1 text-fg-neutral whitespace-pre-wrap wrap-break-word">{detachErrorMessage}</p>
                {detachErrorTime && <p className="mt-1 text-fg-neutral-muted">{fmtTs(detachErrorTime)} ({fmtRel(detachErrorTime)})</p>}
              </Callout>
            )}
          </div>
        </InfoSection>
      )}

      {Object.keys(attachmentMetadata).length > 0 && (
        <InfoSection title="Attachment metadata">
          <KeyValueTags data={attachmentMetadata} />
        </InfoSection>
      )}

      {pvSummary?.name && (
        <InfoSection title="Bound PersistentVolume summary">
          <div className="space-y-2">
            <InfoRow
              label="Name"
              value={(
                <LinkButton
                  className="break-all text-left"
                  onClick={() => openDetail({ kind: 'PersistentVolume', name: String(pvSummary.name) })}
                >
                  {String(pvSummary.name)}
                </LinkButton>
              )}
            />
            <InfoRow label="Status" value={<StatusBadge status={String(pvSummary.status ?? '-')} tone={pvTone(String(pvSummary.status ?? '-'))} />} />
            <InfoRow label="Capacity" value={String(pvSummary.capacity ?? '-')} />
            <InfoRow label="Access modes" value={Array.isArray(pvSummary.access_modes) ? pvSummary.access_modes.join(', ') || '-' : '-'} />
            <InfoRow label="StorageClass" value={String(pvSummary.storage_class ?? '-')} />
            <InfoRow label="Reclaim policy" value={String(pvSummary.reclaim_policy ?? '-')} />
            <InfoRow label="Volume mode" value={String(pvSummary.volume_mode ?? '-')} />
            <InfoRow label="Source" value={String(pvSummary.source ?? '-')} />
            <InfoRow label="Driver" value={String(pvSummary.driver ?? '-')} />
            <InfoRow label="Volume handle" value={pvSummary.volume_handle ? <span className="font-mono break-all text-xs">{String(pvSummary.volume_handle)}</span> : '-'} />
          </div>
        </InfoSection>
      )}

      {boundClaim?.name && (
        <InfoSection title="Bound chain — PV → PVC → Pods ({{n}})" titleValues={{ n: podsCount({ unread: chainUnread, total: chainPods.length }) }}>
          <div className="space-y-2 text-xs">
            <InfoRow
              label="PVC"
              value={(
                <LinkButton
                  className="break-all text-left"
                  onClick={() => openDetail({ kind: 'PersistentVolumeClaim', name: boundClaim.name!, namespace: boundClaim.namespace! })}
                >
                  {boundClaim.namespace}/{boundClaim.name}
                </LinkButton>
              )}
            />
            <PodsReadNote pods={{ unread: chainUnread, error: pvcError ?? podsNotListed }} list="Pods" />
            {chainUnread ? null : chainPods.length === 0 ? (
              <SectionEmpty><Tx>No pod currently mounts this PVC.</Tx></SectionEmpty>
            ) : (
              <div className="overflow-x-auto">
                <Table size="dense">
                  <TableHead>
                    <tr><Th className="text-left py-1">Pod</Th><Th className="text-left py-1">Status</Th><Th className="text-left py-1">Node</Th></tr>
                  </TableHead>
                  <TableBody>
                    {pagedChainPods.map((p: any) => (
                      <tr
                        key={`${p.namespace}/${p.name}`}
                        className="text-fg-neutral hover:bg-bg-layer-default/40 cursor-pointer"
                        {...openOnPress(() => openDetail({ kind: 'Pod', name: p.name, namespace: p.namespace }))}
                      >
                        <td className="py-1 pr-2 font-mono">{p.name}</td>
                        <td className="py-1 pr-2"><StatusBadge status={String(p.status ?? p.phase ?? '-')} tone={podStatusTone(p)} /></td>
                        <td className="py-1 pr-2 font-mono">{p.node_name ?? '-'}</td>
                      </tr>
                    ))}
                  </TableBody>
                </Table>
                {chainPodsNav}
              </div>
            )}
          </div>
        </InfoSection>
      )}

      {inlineVolumeSpec && (
        <InfoSection title="Inline volume spec">
          <pre className="text-xs text-fg-neutral bg-bg-layer-default rounded-lg p-3 max-h-[220px] overflow-auto whitespace-pre-wrap wrap-break-word">
            {typeof inlineVolumeSpec === 'string' ? inlineVolumeSpec : JSON.stringify(inlineVolumeSpec, null, 2)}
          </pre>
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
