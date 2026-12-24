import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api } from '@/services/api'
import { useKubeWatchList } from '@/services/useKubeWatchList'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { openOnPress } from '@/components/openOnPress'
import { networkPolicyToRawJson } from '@/pages/network/networkpolicies/networkPolicyHelpers'
import { applyNetworkPolicyToDrawer } from '@/pages/network/networkpolicies/networkPolicyWatchNormalize'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { EventsSection, InfoSection, InfoRow, KeyValueTags, StatusBadge, Th, Tx, SectionEmpty } from '../DetailCommon'
import { eventsForAI, fmtRel, fmtTs } from '../detailFormat'
import { useNamespacePodTable } from '../useNamespacePodTable'
import { podsCount } from '../useServerPods'
import { PodsReadNote } from '../PodsReadNote'
import { useDrawerFollowsEvents } from '../useDrawerFollowsEvents'
import { peerOf, peerText, portOf, portsText, selectorText, type Tr } from '../netpolText'
import { podTableStatus, podStatusTone } from '@/pages/workloads/pods/podHelpers'
import { DescribeFailure, DescribeStale } from '../DescribeFailure'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { ValueChip } from '@/components/ui/ValueChip'
import { Badge } from '@/components/ui/Badge'

interface Props {
  name: string
  namespace?: string
  rawJson?: Record<string, unknown>
}

export default function NetworkPolicyDetail({ name, namespace, rawJson }: Props) {
  const { open: openDetail } = useResourceDetail()
  const describeKey = ['networkpolicy-describe', namespace, name]
  const { data: describe, isLoading: describeLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: describeKey,
    queryFn: () => api.describeNetworkPolicy(namespace as string, name),
    enabled: !!namespace && !!name,
    retry: false,
  })
  // Opened away from the list page no list watches the policy, so the drawer follows it itself.
  useKubeWatchList({
    enabled: !!namespace && !!name,
    queryKey: describeKey,
    path: `/api/v1/namespaces/${namespace}/networkpolicies`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyNetworkPolicyToDrawer(prev, event, name) as any,
  })
  useDrawerFollowsEvents({ describeKey, answer: describe, kind: 'NetworkPolicy', namespace, name })
  // The object as it is now; what the drawer was opened with until the answer comes, or when it is refused.
  const object = useMemo(() => (describe ? networkPolicyToRawJson(describe) : rawJson), [describe, rawJson])
  useResourceDetailOverlay({ kind: 'NetworkPolicy', name, namespace, extras: object ? { spec: object.spec, ...eventsForAI(describe) } : undefined })
  const meta = (object?.metadata ?? {}) as Record<string, unknown>
  const spec = (object?.spec ?? {}) as Record<string, unknown>
  const labels = (meta.labels ?? {}) as Record<string, string>
  const annotations = (meta.annotations ?? {}) as Record<string, string>
  const finalizers = (meta.finalizers ?? object?.finalizers ?? []) as string[]
  const { t } = useTranslation()
  const tr: Tr = (key, fallback, options) => t(key, { defaultValue: fallback, ...options })
  const podSelector = (spec.podSelector as any)?.matchLabels as Record<string, string> | undefined

  // matchExpressions too; an empty selector ("") is every pod of the namespace
  const selectorStr = useMemo(() => selectorText(spec.podSelector as any), [spec.podSelector])
  const watchEnabled = !!namespace

  // The selector comes from the object: until it is known, an empty one would read every pod of the namespace.
  const pods = useNamespacePodTable({
    enabled: watchEnabled && !!object,
    namespace: namespace as string,
    filter: selectorStr ? { label_selector: selectorStr } : {},
    queryKey: ['networkpolicy-affected-pods', namespace, name, selectorStr],
    keeps: () => true,
    selector: selectorStr,
  })
  const ingress = (spec.ingress ?? []) as any[]
  const egress = (spec.egress ?? []) as any[]
  const policyTypes = (spec.policyTypes ?? []) as string[]

  const isDefaultDenyIngress = policyTypes.includes('Ingress') && (!spec.ingress || (Array.isArray(spec.ingress) && (spec.ingress as any[]).length === 0))
  const isDefaultDenyEgress = policyTypes.includes('Egress') && (!spec.egress || (Array.isArray(spec.egress) && (spec.egress as any[]).length === 0))

  // No peers is every source or destination (pods and addresses), not 0.0.0.0/0.
  const renderPeers = (peers: any[] | undefined, incoming: boolean) =>
    peers?.length
      ? peers.map((p) => peerText(peerOf(p), tr)).join(' ; ')
      : incoming ? tr('netpolCheck.fromAnywhere', 'from anywhere') : tr('netpolCheck.toAnywhere', 'to anywhere')
  const renderPorts = (ports: any[]) => portsText(ports.map(portOf), tr)

  // egress to[] 의 namespaceSelector 만 별도 인라인 태그로 강조 (k=v 쌍 단위)
  const renderEgressNsTags = (peer: any) => {
    const matchLabels = peer?.namespaceSelector?.matchLabels as Record<string, string> | undefined
    if (!matchLabels || Object.keys(matchLabels).length === 0) return null
    return (
      <span className="inline-flex flex-wrap gap-1 ml-1">
        {Object.entries(matchLabels).map(([k, v]) => (
          <ValueChip key={`${k}=${v}`} data-detail-chip="" mono className="break-all">
            ns:{k}={v}
          </ValueChip>
        ))}
      </span>
    )
  }

  // neither the answer nor a row: an empty selector would read as a policy over every pod
  if (!object && describeError) return <DescribeFailure error={describeError} className="py-4" />

  return (
    <>
      <InfoSection title="NetworkPolicy info">
        <DescribeFailure error={describe ? null : describeError} showingRow className="mb-2" />
        <DescribeStale error={describeError} readAt={dataUpdatedAt} />
        {(isDefaultDenyIngress || isDefaultDenyEgress) && (
          <div className="flex flex-wrap gap-2 mb-3">
            {isDefaultDenyIngress && <Badge tone="warning"><Tx>Default deny Ingress</Tx></Badge>}
            {isDefaultDenyEgress && <Badge tone="warning"><Tx>Default deny Egress</Tx></Badge>}
          </div>
        )}
        <div className="space-y-2">
          <InfoRow label="Name" value={name} />
          {namespace && <InfoRow label="Namespace" value={namespace} />}
          <InfoRow label="Policy types" value={policyTypes.join(', ') || '-'} />
          <InfoRow label="Created" value={meta.creationTimestamp ? `${fmtTs(meta.creationTimestamp as string)} (${fmtRel(meta.creationTimestamp as string)})` : '-'} />
        </div>
      </InfoSection>

      <InfoSection title="Pod selector">
        {podSelector && Object.keys(podSelector).length > 0 && <KeyValueTags data={podSelector} />}
        {((spec.podSelector as any)?.matchExpressions?.length ?? 0) > 0 && (
          <p className="mt-1 text-xs font-mono text-fg-neutral" data-testid="netpol-pod-selector-expressions">{selectorText({ matchExpressions: (spec.podSelector as any).matchExpressions })}</p>
        )}
        {!selectorStr && <p className="text-xs text-fg-neutral-muted" data-testid="netpol-pod-selector-all">{tr('netpolCheck.peer.allPodsHere', 'every pod in this namespace')}</p>}
      </InfoSection>

      {ingress.length > 0 && (
        <InfoSection title="Ingress rules">
          <div className="space-y-2 text-xs">
            {ingress.map((rule: any, i: number) => (
              <div key={i} data-detail-card="" className="border-b border-stroke-neutral-muted last:border-b-0 py-2 break-words">
                {rule.ports?.length > 0 && <div className="text-fg-neutral-muted" data-testid="netpol-rule-ports">Ports: {renderPorts(rule.ports)}</div>}
                <div className="text-fg-neutral" data-testid="netpol-rule-peers">From: {renderPeers(rule.from, true)}</div>
              </div>
            ))}
          </div>
        </InfoSection>
      )}

      {egress.length > 0 && (
        <InfoSection title="Egress rules">
          <div className="space-y-2 text-xs">
            {egress.map((rule: any, i: number) => {
              const peers: any[] = rule.to || []
              return (
                <div key={i} data-detail-card="" className="border-b border-stroke-neutral-muted last:border-b-0 py-2 break-words">
                  {rule.ports?.length > 0 && <div className="text-fg-neutral-muted" data-testid="netpol-rule-ports">Ports: {renderPorts(rule.ports)}</div>}
                  <div className="text-fg-neutral" data-testid="netpol-rule-peers">To: {renderPeers(rule.to, false)}</div>
                  {peers.some((p) => p?.namespaceSelector?.matchLabels) && (
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      {peers.map((peer, pi) => {
                        const tags = renderEgressNsTags(peer)
                        return tags ? <span key={pi}>{tags}</span> : null
                      })}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </InfoSection>
      )}

      {watchEnabled && (
        <InfoSection title="Affected Pods ({{n}})" titleValues={{ n: podsCount({ unread: pods.unread || !object, total: pods.total }) }}>
          {pods.note}
          <PodsReadNote pods={{ unread: pods.unread || (!object && describeLoading), error: pods.error }} list="Affected Pods" />
          {pods.unread || (!object && describeLoading) ? null : pods.total === 0 ? (
            <SectionEmpty><Tx>No pods match this podSelector.</Tx></SectionEmpty>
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
                  {pods.items.map((p) => (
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
              {pods.nav}
            </div>
          )}
        </InfoSection>
      )}

      {Object.keys(labels).length > 0 && <InfoSection title="Labels"><KeyValueTags data={labels} /></InfoSection>}
      {Object.keys(annotations).length > 0 && <InfoSection title="Annotations"><KeyValueTags data={annotations} /></InfoSection>}
      {finalizers.length > 0 && (
        <InfoSection title="Finalizers">
          <div className="flex flex-wrap gap-1.5">
            {finalizers.map((f, i) => (
              <ValueChip key={`${f}-${i}`} data-detail-chip="" className="break-all">{f}</ValueChip>
            ))}
          </div>
        </InfoSection>
      )}
      <EventsSection events={describe?.events} error={describe?.events_error} loading={describeLoading} />
    </>
  )
}
