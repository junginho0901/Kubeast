import { useQuery } from '@tanstack/react-query'
import { usePermission } from '@/hooks/usePermission'
import { api } from '@/services/api'
import { retryUnlessRefused } from '@/services/queryDefaults'
import { InfoSection, InfoRow, InfoGrid, SummaryBadge, StatusBadge, KeyValueTags, EventsSection, Th, Tx, SummaryRow, SectionLoading, SectionEmpty } from './DetailCommon'
import { fmtRel } from './detailFormat'
import { useDetailLabel } from './useDetailLabel'
import { useDrawerFollowsObject } from './useDrawerFollowsObject'
import { useDrawerFollowsEvents } from './useDrawerFollowsEvents'
import { podsCount, useServerPods } from './useServerPods'
import { PodsReadNote } from './PodsReadNote'
import { usePagination } from './usePagination'
import { ResourceLink } from './ResourceLink'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { openOnPress } from '@/components/openOnPress'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { podTableStatus, podStatusTone } from '@/pages/workloads/pods/podHelpers'
import { DescribeFailure, DescribeStale } from './DescribeFailure'
import { Table, TableHead, TableBody } from '@/components/ui/Table'

interface Props {
  name: string
  rawJson?: Record<string, unknown>
}

export default function RuntimeClassInfo({ name }: Props) {
  const limited = !!usePermission().clusterNamespaces?.length // the lists here then hold those namespaces only
  const dl = useDetailLabel()
  const { open: openDetail } = useResourceDetail()
  const { data: desc, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['runtimeclass-describe', name],
    queryFn: () => api.describeRuntimeClass(name),
    staleTime: 10_000,
    retry: retryUnlessRefused(1),
  })
  useDrawerFollowsObject({
    enabled: !!name,
    describeKey: ['runtimeclass-describe', name],
    path: '/apis/node.k8s.io/v1/runtimeclasses',
    name,
  })
  useDrawerFollowsEvents({ describeKey: ['runtimeclass-describe', name], answer: desc, kind: 'RuntimeClass', name })

  const usingPods = useServerPods(name ? { runtime_class: name } : null)
  const { items: pagedPods, total: usingTotal, nav: podsNav } = usingPods

  // scheduling.node_selector 가 있을 때만 cluster-wide Node 목록을 fetch (equality match 로 필터)
  const { data: allNodes, error: nodesError } = useQuery({
    queryKey: ['all-nodes'],
    queryFn: () => api.getNodes(false),
    enabled: !!name,
    staleTime: 60_000,
  })

  useResourceDetailOverlay({ kind: 'RuntimeClass', name, describe: desc })

  const nodeSelector = (desc?.scheduling?.node_selector as Record<string, string> | undefined) ?? undefined
  // nodeSelector 없으면 cluster-wide schedulable 로 간주, 별도 표시 X
  const schedulableNodes = (() => {
    if (!nodeSelector || Object.keys(nodeSelector).length === 0) return null
    const nodes = Array.isArray(allNodes) ? allNodes : []
    return nodes.filter((n: any) => {
      const labels = (n?.labels as Record<string, string> | undefined) ?? {}
      return Object.entries(nodeSelector).every(([k, v]) => labels[k] === v)
    })
  })()
  const { items: pagedNodes, nav: nodesNav } = usePagination(schedulableNodes ?? [], 20)

  if (isLoading) {
    return <SectionLoading />
  }

  if (!desc) {
    // a read that failed is not an object with no data
    if (describeError) return <DescribeFailure error={describeError} className="py-4" />
    return <SectionEmpty><Tx>No data</Tx></SectionEmpty>
  }

  const handler = desc.handler || '-'
  const overhead = desc.overhead || {}
  const scheduling = desc.scheduling || {}

  const hasOverhead = Object.keys(overhead).length > 0
  const hasScheduling = Object.keys(scheduling).length > 0

  return (
    <div className="space-y-4">
      <DescribeStale error={describeError} readAt={dataUpdatedAt} />
      {/* Summary Badges */}
      <SummaryRow>
        <SummaryBadge label="Handler" value={handler} color="green" />
        <SummaryBadge label="Overhead" value={hasOverhead ? dl('Configured') : '-'} color={hasOverhead ? 'amber' : 'default'} />
        <SummaryBadge label="Scheduling" value={hasScheduling ? dl('Configured') : '-'} color={hasScheduling ? 'amber' : 'default'} />
      </SummaryRow>

      {/* Basic Info */}
      <InfoSection title="Summary">
        <div className="space-y-2">
          <InfoRow label="Name" value={name} />
          <InfoRow label="UID" value={desc.uid || '-'} />
          <InfoRow label="Created" value={fmtRel(desc.created_at)} />
        </div>
      </InfoSection>

      {/* Runtime Settings */}
      <InfoSection title="Runtime settings">
        <InfoGrid>
          <InfoRow label="Handler" value={handler} />
        </InfoGrid>
      </InfoSection>

      {/* Overhead */}
      {hasOverhead && (
        <InfoSection title="Overhead">
          <InfoGrid>
            {Object.entries(overhead).map(([k, v]) => (
              <InfoRow key={k} label={k} value={String(v)} />
            ))}
          </InfoGrid>
        </InfoSection>
      )}

      {/* Scheduling */}
      {hasScheduling && (
        <InfoSection title="Scheduling">
          {scheduling.node_selector && (
            <div className="mb-2">
              <p className="text-xs text-fg-neutral-muted mb-1"><Tx>Node selector</Tx></p>
              <KeyValueTags data={scheduling.node_selector as Record<string, string>} />
            </div>
          )}
          {Array.isArray(scheduling.tolerations) && scheduling.tolerations.length > 0 && (
            <div>
              <p className="text-xs text-fg-neutral-muted mb-1"><Tx>Tolerations</Tx></p>
              <div className="space-y-1">
                {(scheduling.tolerations as any[]).map((tol: any, i: number) => (
                  <div key={i} className="text-xs text-fg-neutral border-b border-stroke-neutral-muted py-2 break-words">
                    {tol.key}{tol.operator === 'Equal' ? `=${tol.value}` : ''} : {tol.effect || '*'}
                    {tol.toleration_seconds != null && ` (${tol.toleration_seconds}s)`}
                  </div>
                ))}
              </div>
            </div>
          )}
        </InfoSection>
      )}

      {schedulableNodes && (
        <InfoSection title="Nodes matching scheduling.nodeSelector ({{n}})" titleValues={{ n: podsCount({ unread: !Array.isArray(allNodes), total: schedulableNodes.length }) }}>
          <PodsReadNote pods={{ unread: !Array.isArray(allNodes), error: nodesError }} list="Nodes matching scheduling.nodeSelector" />
          {!Array.isArray(allNodes) ? null : schedulableNodes.length === 0 ? (
            <SectionEmpty><Tx>No Node matches scheduling.nodeSelector.</Tx></SectionEmpty>
          ) : (
            <>
              <div className="flex flex-wrap gap-1.5">
                {pagedNodes.map((n: any) => (
                  <ResourceLink key={n.name} kind="Node" name={String(n.name)} />
                ))}
              </div>
              {nodesNav}
            </>
          )}
        </InfoSection>
      )}

      <InfoSection title="Used by Pods ({{n}})" titleValues={{ n: podsCount({ unread: usingPods.unread, total: usingTotal }) }}>
        <PodsReadNote pods={usingPods} />
        {usingPods.unread ? null : usingTotal === 0 ? (
          <SectionEmpty>{limited ? <Tx>No pod in the namespaces you see uses this RuntimeClass.</Tx> : <Tx>No pod in the cluster uses this RuntimeClass.</Tx>}</SectionEmpty>
        ) : (
          <div className="overflow-x-auto">
            <Table size="dense">
              <TableHead>
                <tr>
                  <Th className="text-left py-1">Namespace</Th>
                  <Th className="text-left py-1">Pod</Th>
                  <Th className="text-left py-1">Status</Th>
                  <Th className="text-left py-1">Node</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedPods.map((p: any) => (
                  <tr
                    key={`${p.namespace}/${p.name}`}
                    className="text-fg-neutral hover:bg-bg-layer-default/40 cursor-pointer"
                    {...openOnPress(() => openDetail({ kind: 'Pod', name: p.name, namespace: p.namespace }))}
                  >
                    <td className="py-1 pr-2 font-mono">{p.namespace}</td>
                    <td className="py-1 pr-2 font-mono">{p.name}</td>
                    <td className="py-1 pr-2"><StatusBadge status={podTableStatus(p)} tone={podStatusTone(p)} /></td>
                    <td className="py-1 pr-2 truncate max-w-[160px]">{p.node_name || '-'}</td>
                  </tr>
                ))}
              </TableBody>
            </Table>
            {podsNav}
          </div>
        )}
      </InfoSection>

      {/* Events */}
      <EventsSection events={desc.events} error={desc.events_error} />

      {/* Labels & Annotations */}
      <InfoSection title="Labels">
        <KeyValueTags data={desc.labels} />
      </InfoSection>

      <InfoSection title="Annotations">
        <KeyValueTags data={desc.annotations} />
      </InfoSection>
    </div>
  )
}
