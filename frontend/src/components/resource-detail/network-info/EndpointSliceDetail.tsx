import { useQuery } from '@tanstack/react-query'
import { api } from '@/services/api'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { openOnPress } from '@/components/openOnPress'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { EventsSection, InfoSection, InfoRow, KeyValueTags, Th, Tx, SectionEmpty } from '../DetailCommon'
import { eventsForAI, fmtRel, fmtTs } from '../detailFormat'
import { usePagination } from '../usePagination'
import { useDrawerFollowsEvents } from '../useDrawerFollowsEvents'
import { DescribeFailure, DescribeStale } from '../DescribeFailure'
import { PodsReadNote } from '../PodsReadNote'
import { Table, TableBody, TableHead } from '@/components/ui/Table'

interface Props {
  name: string
  namespace?: string
  rawJson?: Record<string, unknown>
}

// an endpoint condition as Yes/No text (Unknown when the slice leaves it out), not a coloured chip
function ConditionValue({ label, value }: { label: string; value: unknown }) {
  return <span className="text-fg-neutral-muted">{label}: <span className="text-fg-neutral"><Tx>{value == null ? 'Unknown' : value === true ? 'Yes' : 'No'}</Tx></span></span>
}

// an endpoint's zone or node hints: names from a list row, [{ name }] from the object opened by link
function hintNames(listed: unknown, raw: unknown): string[] {
  if (Array.isArray(listed)) return listed.filter(Boolean)
  return Array.isArray(raw) ? raw.map((h: any) => h?.name).filter(Boolean) : []
}

export default function EndpointSliceDetail({ name, namespace, rawJson }: Props) {
  // the events kubectl describe lists about the slice
  const { data: describe, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['endpointslice-describe', namespace, name],
    queryFn: () => api.describeEndpointSlice(namespace as string, name),
    enabled: !!name && !!namespace,
    retry: false,
  })
  useDrawerFollowsEvents({ describeKey: ['endpointslice-describe', namespace, name], answer: describe, kind: 'EndpointSlice', namespace, name })
  useResourceDetailOverlay({ kind: 'EndpointSlice', name, namespace, extras: { spec: rawJson?.spec, status: rawJson?.status, ...eventsForAI(describe) } })
  const meta = (rawJson?.metadata ?? {}) as Record<string, unknown>
  const labels = ((rawJson?.labels as Record<string, string>) ?? (meta.labels as Record<string, string>) ?? {}) as Record<string, string>
  const annotations = ((rawJson?.annotations as Record<string, string>) ?? (meta.annotations as Record<string, string>) ?? {}) as Record<string, string>
  const endpoints = (rawJson?.endpoints ?? []) as any[]
  const { items: pagedEndpoints, page: endpointsPage, nav: endpointsNav } = usePagination(endpoints, 10)
  const ports = (rawJson?.ports ?? []) as any[]
  const addressType = String(rawJson?.address_type ?? rawJson?.addressType ?? '-')
  const serviceName = String(rawJson?.service_name ?? labels?.['kubernetes.io/service-name'] ?? '-')
  const managedBy = String(rawJson?.managed_by ?? labels?.['endpointslice.kubernetes.io/managed-by'] ?? '-')
  const total = Number(rawJson?.endpoints_total ?? endpoints.length ?? 0)
  const ready = Number(rawJson?.endpoints_ready ?? endpoints.filter((ep: any) => ep?.conditions?.ready !== false).length ?? 0)
  const notReady = Number(rawJson?.endpoints_not_ready ?? Math.max(total - ready, 0))

  const { open: openDetail } = useResourceDetail()
  const { data: nsSlices, error: peersError } = useQuery({
    queryKey: ['endpointslice-peers', namespace, serviceName],
    queryFn: () => api.getEndpointSlices(namespace as string),
    enabled: !!namespace && serviceName !== '-',
    staleTime: 5_000,
  })
  const peerSlices = (Array.isArray(nsSlices) ? nsSlices : []).filter((s: any) => {
    const svc = s?.service_name ?? s?.labels?.['kubernetes.io/service-name']
    return svc === serviceName && s?.name !== name
  })
  const { items: pagedPeerSlices, nav: peerSlicesNav } = usePagination(peerSlices, 10)

  return (
    <>
      <InfoSection title="EndpointSlice info">
        <DescribeFailure error={describe ? null : describeError} showingRow className="mb-2" />
        <DescribeStale error={describeError} readAt={dataUpdatedAt} />
        <div className="space-y-2">
          <InfoRow label="Name" value={name} />
          {namespace && <InfoRow label="Namespace" value={namespace} />}
          <InfoRow label="Address type" value={addressType} />
          <InfoRow label="Service" value={serviceName} />
          <InfoRow label="Managed by" value={managedBy} />
          <InfoRow label="Endpoints (ready / total)" value={`${ready} / ${total}`} />
          <InfoRow label="Not ready Endpoints" value={String(notReady)} />
          <InfoRow label="Created" value={meta.creationTimestamp ? `${fmtTs(meta.creationTimestamp as string)} (${fmtRel(meta.creationTimestamp as string)})` : '-'} />
        </div>
      </InfoSection>

      {ports.length > 0 && (
        <InfoSection title="Ports">
          <div className="overflow-x-auto">
            <Table size="dense" className="min-w-[460px]">
              <TableHead>
                <tr>
                  <Th className="text-left py-1">Name</Th>
                  <Th className="text-left py-1">Port</Th>
                  <Th className="text-left py-1">Protocol</Th>
                  <Th className="text-left py-1">App protocol</Th>
                </tr>
              </TableHead>
              <TableBody>
                {ports.map((p: any, i: number) => (
                  <tr key={i} className="text-fg-neutral">
                    <td className="py-1 pr-2">{p?.name || '-'}</td>
                    <td className="py-1 pr-2">{p?.port ?? '-'}</td>
                    <td className="py-1 pr-2">{p?.protocol || 'TCP'}</td>
                    <td className="py-1 pr-2">{p?.app_protocol || p?.appProtocol || '-'}</td>
                  </tr>
                ))}
              </TableBody>
            </Table>
          </div>
        </InfoSection>
      )}

      {endpoints.length > 0 && (
        <InfoSection title="Endpoints">
          <div data-testid="endpointslice-endpoints">
            <div className="space-y-2">
              {pagedEndpoints.map((ep: any, i: number) => {
                const addresses = Array.isArray(ep?.addresses) ? ep.addresses : []
                const ref = ep?.target_ref || ep?.targetRef
                const refText = ref?.name ? `${ref?.kind || 'Target'}:${ref.name}` : '-'
                const forZones = hintNames(ep?.hints?.for_zones, ep?.hints?.forZones)
                const forNodes = hintNames(ep?.hints?.for_nodes, ep?.hints?.forNodes)
                return (
                  <div key={(endpointsPage - 1) * 10 + i} data-detail-card="" className="border-b border-stroke-neutral-muted last:border-b-0 py-3 space-y-2" data-testid="endpointslice-endpoint">
                    <div className="text-xs text-fg-neutral break-all">
                      <span className="text-fg-neutral-muted"><Tx>Addresses:</Tx></span> {addresses.length > 0 ? addresses.join(', ') : '-'}
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                      <div className="text-fg-neutral break-all"><span className="text-fg-neutral-muted"><Tx>Hostname:</Tx></span> {ep?.hostname || '-'}</div>
                      <div className="text-fg-neutral break-all"><span className="text-fg-neutral-muted"><Tx>Node:</Tx></span> {ep?.node_name || ep?.nodeName || '-'}</div>
                      <div className="text-fg-neutral break-all"><span className="text-fg-neutral-muted"><Tx>Zone:</Tx></span> {ep?.zone || '-'}</div>
                      <div className="text-fg-neutral break-all"><span className="text-fg-neutral-muted"><Tx>TargetRef:</Tx></span> {refText}</div>
                    </div>
                    {/* topology-aware-routing hints — Service annotation 의 topology-aware-hints 가 켜져 있으면 EndpointSlice 에 hints.forZones 가 채워짐 */}
                    {forZones.length > 0 && (
                      <div className="text-xs text-fg-neutral break-all">
                        <span className="text-fg-neutral-muted"><Tx>Hints (for zones):</Tx></span>{' '}
                        <span className="font-mono">{forZones.join(', ')}</span>
                      </div>
                    )}
                    {forNodes.length > 0 && (
                      <div className="text-xs text-fg-neutral break-all">
                        <span className="text-fg-neutral-muted"><Tx>Hints (for nodes):</Tx></span>{' '}
                        <span className="font-mono">{forNodes.join(', ')}</span>
                      </div>
                    )}
                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                      <ConditionValue label="Ready" value={ep?.conditions?.ready} />
                      <ConditionValue label="Serving" value={ep?.conditions?.serving} />
                      <ConditionValue label="Terminating" value={ep?.conditions?.terminating} />
                    </div>
                  </div>
                )
              })}
            </div>
            {endpointsNav}
          </div>
        </InfoSection>
      )}

      {serviceName !== '-' && (
        <InfoSection title={!Array.isArray(nsSlices) ? 'Peer EndpointSlices for {{service}}' : 'Peer EndpointSlices for {{service}} ({{n}})'} titleValues={{ service: serviceName, n: peerSlices.length }}>
          <PodsReadNote pods={{ unread: !Array.isArray(nsSlices), error: peersError }} list={`Peer EndpointSlices for ${serviceName}`} />
          {!Array.isArray(nsSlices) ? null : peerSlices.length === 0 ? (
            <SectionEmpty><Tx>No other EndpointSlice for this Service in the namespace.</Tx></SectionEmpty>
          ) : (
            <div className="overflow-x-auto">
              <Table size="dense">
                <TableHead>
                  <tr>
                    <Th className="text-left py-1">Name</Th>
                    <Th className="text-left py-1">Address type</Th>
                    <Th className="text-left py-1">Ready / Total</Th>
                  </tr>
                </TableHead>
                <TableBody>
                  {pagedPeerSlices.map((s: any) => (
                    <tr
                      key={s.name}
                      className="text-fg-neutral hover:bg-bg-layer-default/40 cursor-pointer"
                      {...openOnPress(() => openDetail({ kind: 'EndpointSlice', name: s.name, namespace: s.namespace }))}
                    >
                      <td className="py-1 pr-2 font-mono">{s.name}</td>
                      <td className="py-1 pr-2">{s.address_type ?? '-'}</td>
                      <td className="py-1 pr-2 font-mono">{(s.endpoints_ready ?? 0)}/{(s.endpoints_total ?? 0)}</td>
                    </tr>
                  ))}
                </TableBody>
              </Table>
              {peerSlicesNav}
            </div>
          )}
        </InfoSection>
      )}

      {Object.keys(labels).length > 0 && <InfoSection title="Labels"><KeyValueTags data={labels} /></InfoSection>}
      {Object.keys(annotations).length > 0 && <InfoSection title="Annotations"><KeyValueTags data={annotations} /></InfoSection>}
      <EventsSection events={describe?.events} error={describe?.events_error} loading={isLoading} />
    </>
  )
}
