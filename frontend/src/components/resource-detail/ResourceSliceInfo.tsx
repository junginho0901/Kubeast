import { useQuery } from '@tanstack/react-query'
import { api } from '@/services/api'
import { EventsSection, InfoSection, InfoRow, KeyValueTags, Th, Tx, SectionLoading, SectionEmpty, SectionFailed } from './DetailCommon'
import { fmtRel, fmtTs } from './detailFormat'
import { usePagination } from './usePagination'
import { draValueMap } from './draText'
import { useDrawerFollowsEvents } from './useDrawerFollowsEvents'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { usePermission } from '@/hooks/usePermission'
import { openOnPress } from '@/components/openOnPress'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { DescribeFailure, DescribeStale } from './DescribeFailure'
import { Table, TableHead, TableBody } from '@/components/ui/Table'

interface Props {
  name: string
  rawJson?: Record<string, unknown>
}

// the slice's row (internal/drarow: v1 spec.nodeName, spec.driver, spec.pool) and its spec
type ResourceSliceDescribe = {
  name?: string
  node_name?: string
  driver_name?: string
  pool_name?: string
  all_nodes?: boolean
  node_selector?: Record<string, unknown>
  pool?: Record<string, unknown>
  devices?: Array<Record<string, unknown>> | null
  labels?: Record<string, string>
  annotations?: Record<string, string>
  created_at?: string | null
  // the claims holding this slice's devices (driver, pool and device the slice's), worked out on the server
  allocations?: Array<{ claim_namespace: string; claim_name: string; request: string; device: string; driver: string; pool: string }>
  allocations_error?: string
  events?: unknown[]
  events_error?: string
}

const text = (v: unknown) => (v != null && v !== '' ? String(v) : '-')

export default function ResourceSliceInfo({ name, rawJson }: Props) {
  const { open: openDetail } = useResourceDetail()
  const limited = !!usePermission().clusterNamespaces?.length // the lists here then hold those namespaces only
  const { data: describe, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['resourceslice-describe', name],
    queryFn: () => api.describeResourceSlice(name) as Promise<ResourceSliceDescribe>,
    enabled: !!name,
    retry: false,
  })
  useDrawerFollowsEvents({ describeKey: ['resourceslice-describe', name], answer: describe, kind: 'ResourceSlice', name })

  useResourceDetailOverlay({ kind: 'ResourceSlice', name, describe })

  const meta = (rawJson?.metadata ?? {}) as Record<string, unknown>

  const labels = (describe?.labels ?? (meta.labels as Record<string, string> | undefined) ?? {})
  const annotations = (describe?.annotations ?? (meta.annotations as Record<string, string> | undefined) ?? {})
  const createdAt = describe?.created_at ?? (meta.creationTimestamp as string | undefined)

  const pool = describe?.pool
  const devices = describe?.devices

  /* ── Parse pool ── */
  const poolName = pool?.name as string | undefined
  const poolGeneration = pool?.generation as number | undefined
  const poolSliceCount = (pool?.resourceSliceCount ?? pool?.resource_slice_count) as number | undefined

  /* ── Parse devices ── */
  const deviceList = Array.isArray(devices) ? devices : []

  const allocations = describe?.allocations ?? []
  const { items: pagedAllocations, nav: allocationsNav } = usePagination(allocations, 10)

  return (
    <>
      <InfoSection title="Slice info">
        {isLoading && <SectionLoading label={<Tx>Loading ResourceSlice details...</Tx>} />}
        <DescribeFailure error={describe ? null : describeError} showingRow className="mb-2" />
        <DescribeStale error={describeError} readAt={dataUpdatedAt} />
        <div className="space-y-2">
          <InfoRow label="Name" value={describe?.name || name} />
          <InfoRow label="Node name" value={describe?.node_name || '-'} />
          <InfoRow label="All Nodes" value={describe ? (describe.all_nodes ? 'Yes' : 'No') : '-'} />
          {describe?.node_selector && <InfoRow label="Node selector" value={JSON.stringify(describe.node_selector)} />}
          <InfoRow label="Driver name" value={describe?.driver_name || '-'} />
          <InfoRow label="Created" value={createdAt ? `${fmtTs(createdAt)} (${fmtRel(createdAt)})` : '-'} />
        </div>
      </InfoSection>

      {pool && (
        <InfoSection title="Pool">
          <div className="space-y-2">
            <InfoRow label="Name" value={text(poolName)} />
            {poolGeneration != null && <InfoRow label="Generation" value={String(poolGeneration)} />}
            {poolSliceCount != null && <InfoRow label="Slice count" value={String(poolSliceCount)} />}
          </div>
        </InfoSection>
      )}

      {deviceList.length > 0 ? (
        <InfoSection title="Devices">
          <div className="overflow-x-auto">
            <Table size="dense" fixed className="min-w-[400px] max-sm:min-w-[800px]">
              <TableHead>
                <tr>
                  <Th className="text-left py-1 w-[20%]">Name</Th>
                  <Th className="text-left py-1 w-[50%]">Attributes</Th>
                  <Th className="text-left py-1 w-[30%]">Capacity</Th>
                </tr>
              </TableHead>
              <TableBody>
                {deviceList.map((dev, idx) => {
                  // v1 keeps attributes and capacity on the device (v1beta1 under basic)
                  const basic = (dev.basic ?? {}) as Record<string, unknown>
                  const attrMap = draValueMap(basic.attributes ?? dev.attributes)
                  const capMap = draValueMap(basic.capacity ?? dev.capacity)
                  return (
                    <tr key={idx} className="text-fg-neutral align-top">
                      <td className="py-1 pr-2 wrap-break-word">{text(dev.name)}</td>
                      <td className="py-1 pr-2">
                        {Object.keys(attrMap).length > 0 ? <KeyValueTags data={attrMap} /> : <span className="text-fg-neutral-muted">-</span>}
                      </td>
                      <td className="py-1 pr-2">
                        {Object.keys(capMap).length > 0 ? <KeyValueTags data={capMap} /> : <span className="text-fg-neutral-muted">-</span>}
                      </td>
                    </tr>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        </InfoSection>
      ) : (
        <InfoSection title="Devices">
          {describeError && !describe ? <p className="text-xs text-fg-neutral-subtle">—</p> : <SectionEmpty><Tx>No devices</Tx></SectionEmpty>}
        </InfoSection>
      )}

      <InfoSection title="Device allocations ({{n}})" titleValues={{ n: describe?.allocations ? allocations.length : '-' }}>
        {describe?.allocations_error ? (
          <SectionFailed>{describe.allocations_error}</SectionFailed>
        ) : describeError && !describe ? (
          <p className="text-xs text-fg-neutral-subtle">—</p>
        ) : allocations.length === 0 ? (
          <SectionEmpty>{limited ? <Tx>No ResourceClaim in the namespaces you see currently allocates a device from this slice.</Tx> : <Tx>No ResourceClaim currently allocates a device from this slice.</Tx>}</SectionEmpty>
        ) : (
          <div className="overflow-x-auto">
            <Table size="dense">
              <TableHead>
                <tr>
                  <Th className="text-left py-1">ResourceClaim</Th>
                  <Th className="text-left py-1">Device</Th>
                  <Th className="text-left py-1">Driver</Th>
                  <Th className="text-left py-1">Request</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedAllocations.map((a, i) => (
                  <tr
                    key={i}
                    className="text-fg-neutral hover:bg-bg-layer-default/40 cursor-pointer"
                    {...openOnPress(() => openDetail({ kind: 'ResourceClaim', name: a.claim_name, namespace: a.claim_namespace }))}
                  >
                    <td className="py-1 pr-2 font-mono">{a.claim_namespace}/{a.claim_name}</td>
                    <td className="py-1 pr-2 font-mono">{a.device || '-'}</td>
                    <td className="py-1 pr-2 font-mono text-fg-neutral-muted">{a.driver || '-'}</td>
                    <td className="py-1 pr-2 font-mono text-fg-neutral-muted">{a.request || '-'}</td>
                  </tr>
                ))}
              </TableBody>
            </Table>
            {allocationsNav}
          </div>
        )}
      </InfoSection>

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

      <EventsSection events={describe?.events} error={describe?.events_error} loading={isLoading} />
    </>
  )
}
