import { useQuery } from '@tanstack/react-query'
import { api } from '@/services/api'
import { formatPorts } from '@/pages/network/endpoints/endpointHelpers'
import { EventsSection, InfoSection, InfoRow, KeyValueTags, Th, Tx, SectionEmpty } from '../DetailCommon'
import { fmtRel, fmtTs } from '../detailFormat'
import { endpointsView } from '../netstoreDetail'
import { usePagination } from '../usePagination'
import { useDrawerFollowsEvents } from '../useDrawerFollowsEvents'
import { DescribeFailure, DescribeStale } from '../DescribeFailure'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { Badge } from '@/components/ui/Badge'
import { Callout } from '@/components/ui/Callout'

interface Props {
  name: string
  namespace?: string
  kind: string
  rawJson?: Record<string, unknown>
}

// The ready or not-ready targets ten to a page: each address with its target and node, else the addresses alone of an
// answer that carries no targets.
function Targets({ targets, fallbackIps, tone }: { targets: any[]; fallbackIps: string[]; tone: 'ready' | 'notReady' }) {
  const withTargets = Array.isArray(targets) && targets.length > 0
  const { items: paged, page, nav } = usePagination<any>(withTargets ? targets : (Array.isArray(fallbackIps) ? fallbackIps : []), 10)
  const testId = tone === 'ready' ? 'endpoints-ready-targets' : 'endpoints-not-ready-targets'
  if (!withTargets) {
    if (paged.length === 0) return <SectionEmpty><Tx>None</Tx></SectionEmpty>
    return (
      <div data-testid={testId}>
        <p className="text-xs text-fg-neutral break-all">{paged.join(', ')}</p>
        {nav}
      </div>
    )
  }

  const calloutTone = tone === 'ready' ? 'positive' : 'warning'
  return (
    <div data-testid={testId}>
      <div className="space-y-1.5">
        {paged.map((t: any, i: number) => {
          const ref = t?.target_ref || t?.targetRef
          const refText = ref?.name ? `${ref.kind || 'Target'}:${ref.name}` : 'targetRef: -'
          const nodeText = t?.node_name ? `node=${t.node_name}` : null
          return (
            <Callout key={`${tone}-${(page - 1) * 10 + i}`} data-detail-card="" tone={calloutTone} className="text-xs" data-testid="endpoints-target">
              <p className="text-fg-neutral font-mono break-all">{t?.ip || '-'}</p>
              <p className="text-fg-neutral break-all">{refText}</p>
              {nodeText && <p className="text-fg-neutral-muted break-all">{nodeText}</p>}
            </Callout>
          )
        })}
      </div>
      {nav}
    </div>
  )
}

// A subset's ready or not-ready addresses as kubectl describe lists them, ten to a page.
function SubsetAddresses({ label, addresses, testId }: { label: string; addresses: string[]; testId: string }) {
  const { items: paged, nav } = usePagination(addresses, 10)
  return (
    <div data-testid={testId}>
      <div><span className="text-fg-neutral-muted"><Tx>{label}</Tx>:</span> {paged.join(', ') || <Tx>None</Tx>}</div>
      {nav}
    </div>
  )
}

export default function EndpointDetail({ name, namespace, kind, rawJson }: Props) {
  // The describe answer (the list's row with the metadata, the subsets and the events), the same whether the drawer
  // was opened from the list or by link
  const { data: describe, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['endpoints-describe', namespace, name],
    queryFn: () => api.describeEndpoint(namespace as string, name),
    enabled: !!name && !!namespace,
    retry: false,
  })
  useDrawerFollowsEvents({ describeKey: ['endpoints-describe', namespace, name], answer: describe, kind: 'Endpoints', namespace, name })
  const view = endpointsView(describe, rawJson)
  const meta = (rawJson?.metadata ?? {}) as Record<string, unknown>
  const readyCount = view?.ready_count ?? 0
  const notReadyCount = view?.not_ready_count ?? 0
  const createdAt = view?.created_at ?? (meta.creationTimestamp as string | undefined)
  const ports = view?.ports ?? []
  const subsets = view?.subsets ?? []
  const labels = view?.labels ?? {}
  const annotations = view?.annotations ?? {}

  return (
    <>
      <InfoSection title="{{kind}} info" titleValues={{ kind }}>
        <div className="space-y-2">
          <InfoRow label="Kind" value={kind} />
          <InfoRow label="Name" value={name} />
          {namespace && <InfoRow label="Namespace" value={namespace} />}
          {view && <InfoRow label="Ready addresses" value={String(readyCount)} />}
          {view && <InfoRow label="Not ready addresses" value={String(notReadyCount)} />}
          {(readyCount + notReadyCount) > 0 && (
            <InfoRow
              label="Ready ratio"
              value={
                <Badge tone={notReadyCount === 0 ? 'positive' : readyCount === 0 ? 'critical' : 'warning'}>
                  {Math.round((readyCount / (readyCount + notReadyCount)) * 100)}% ({readyCount}/{readyCount + notReadyCount})
                </Badge>
              }
            />
          )}
          {view?.generation != null && <InfoRow label="Generation" value={String(view.generation)} />}
          {view?.resource_version && <InfoRow label="Resource version" value={<span className="font-mono text-xs break-all">{view.resource_version}</span>} />}
          <InfoRow label="Created" value={createdAt ? `${fmtTs(createdAt)} (${fmtRel(createdAt)})` : '-'} />
        </div>
        {isLoading && <p className="text-xs text-fg-neutral-muted mt-2"><Tx>Loading details...</Tx></p>}
        <DescribeFailure error={describe ? null : describeError} showingRow={!!view} className="mt-2" />
        <DescribeStale error={describeError} readAt={dataUpdatedAt} />
      </InfoSection>

      {ports.length > 0 && (
        <InfoSection title="Ports">
          <div className="overflow-x-auto">
            <Table size="dense" className="min-w-[360px]">
              <TableHead>
                <tr>
                  <Th className="text-left py-1">Name</Th>
                  <Th className="text-left py-1">Port</Th>
                  <Th className="text-left py-1">Protocol</Th>
                </tr>
              </TableHead>
              <TableBody>
                {ports.map((p: any, i: number) => (
                  <tr key={i} className="text-fg-neutral">
                    <td className="py-1 pr-2">{p?.name || '-'}</td>
                    <td className="py-1 pr-2">{p?.port ?? '-'}</td>
                    <td className="py-1 pr-2">{p?.protocol || 'TCP'}</td>
                  </tr>
                ))}
              </TableBody>
            </Table>
          </div>
        </InfoSection>
      )}

      {view && (view.ready_targets.length > 0 || view.ready_addresses.length > 0) && (
        <InfoSection title="Ready targets">
          <Targets targets={view.ready_targets} fallbackIps={view.ready_addresses} tone="ready" />
        </InfoSection>
      )}

      {view && (view.not_ready_targets.length > 0 || view.not_ready_addresses.length > 0) && (
        <InfoSection title="Not ready targets">
          <Targets targets={view.not_ready_targets} fallbackIps={view.not_ready_addresses} tone="notReady" />
        </InfoSection>
      )}

      {/* each subset as kubectl describe lists it: its ready and not-ready addresses and its ports */}
      {subsets.length > 0 && (
        <InfoSection title="Subsets">
          <div className="space-y-2 text-xs">
            {subsets.map((s, i) => (
              <div key={i} data-detail-card="" className="border-b border-stroke-neutral-muted last:border-b-0 py-2 break-words space-y-0.5 text-fg-neutral" data-testid="endpoints-subset">
                <SubsetAddresses label="Addresses" addresses={s.addresses} testId="endpoints-subset-addresses" />
                <SubsetAddresses label="Not ready addresses" addresses={s.not_ready_addresses} testId="endpoints-subset-not-ready-addresses" />
                <div><span className="text-fg-neutral-muted"><Tx>Ports</Tx>:</span> {s.ports.length ? formatPorts(s.ports) : <Tx>None</Tx>}</div>
              </div>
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
