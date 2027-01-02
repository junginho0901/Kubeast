import { useQuery } from '@tanstack/react-query'
import { usePermission } from '@/hooks/usePermission'
import { AlertTriangle } from '@/components/ui/icons'
import { api, type PriorityClassInfo as PriorityClassRow } from '@/services/api'
import { retryUnlessRefused } from '@/services/queryDefaults'
import { useKubeWatchList } from '@/services/useKubeWatchList'
import { applyPriorityClassWatchEvent } from '@/pages/cluster/priorityclasses/priorityClassWatchNormalize'
import { InfoSection, InfoRow, InfoGrid, SummaryBadge, SummaryText, StatusBadge, KeyValueTags, EventsSection, Th, Tx, SummaryRow, SectionLoading, SectionEmpty } from './DetailCommon'
import { fmtRel } from './detailFormat'
import { useDrawerFollowsObject } from './useDrawerFollowsObject'
import { useDrawerFollowsEvents } from './useDrawerFollowsEvents'
import { podsCount, useServerPods } from './useServerPods'
import { PodsReadNote } from './PodsReadNote'
import { preemptionPolicy } from './clusterDetail'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { openOnPress } from '@/components/openOnPress'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { podTableStatus, podStatusTone } from '@/pages/workloads/pods/podHelpers'
import { DescribeFailure, DescribeStale } from './DescribeFailure'
import { Table, TableHead, TableBody } from '@/components/ui/Table'
import { ValueChip } from '@/components/ui/ValueChip'
import { Callout } from '@/components/ui/Callout'

interface Props {
  name: string
  rawJson?: Record<string, unknown>
}

export default function PriorityClassInfo({ name }: Props) {
  const limited = !!usePermission().clusterNamespaces?.length // the lists here then hold those namespaces only
  const { open: openDetail } = useResourceDetail()
  const { data: desc, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['priorityclass-describe', name],
    queryFn: () => api.describePriorityClass(name),
    staleTime: 10_000,
    retry: retryUnlessRefused(1),
  })
  useDrawerFollowsObject({
    enabled: !!name,
    describeKey: ['priorityclass-describe', name],
    path: '/apis/scheduling.k8s.io/v1/priorityclasses',
    name,
  })
  useDrawerFollowsEvents({ describeKey: ['priorityclass-describe', name], answer: desc, kind: 'PriorityClass', name })

  // Cluster-wide Pod scan for spec.priorityClassName matches. max 50 cap since
  // a system PriorityClass can be referenced by hundreds of pods.
  const usingPods = useServerPods(name ? { priority_class: name } : null)
  const { items: pagedPods, total: usingTotal, nav: podsNav } = usingPods

  // globalDefault 충돌 검출용: cluster-wide PriorityClass list 를 가져옴
  const { data: allPriorityClasses } = useQuery({
    queryKey: ['all-priorityclasses'],
    queryFn: () => api.getPriorityClasses(false),
    enabled: !!name,
    staleTime: 60_000,
  })
  // the conflict is with the other classes, which the watch of this one never sees
  useKubeWatchList({
    enabled: !!name,
    queryKey: ['all-priorityclasses'],
    path: '/apis/scheduling.k8s.io/v1/priorityclasses',
    applyEvent: (prev, event) => applyPriorityClassWatchEvent(prev as PriorityClassRow[] | undefined, event),
  })

  useResourceDetailOverlay({ kind: 'PriorityClass', name, describe: desc })

  if (isLoading) {
    return <SectionLoading />
  }

  if (!desc) {
    // a read that failed is not an object with no data
    if (describeError) return <DescribeFailure error={describeError} className="py-4" />
    return <SectionEmpty><Tx>No data</Tx></SectionEmpty>
  }

  const value = desc.value ?? 0
  const globalDefault = desc.global_default ?? false
  const preemption = preemptionPolicy(desc)
  const description = desc.description || '-'

  // 현재 PC 가 globalDefault=true 일 때만 cluster-wide 에서 다른 globalDefault=true PC 들 찾기
  const collidingGlobalDefaults = globalDefault && Array.isArray(allPriorityClasses)
    ? allPriorityClasses.filter((pc) => pc.global_default && pc.name !== name)
    : []

  return (
    <div className="space-y-4">
      <DescribeStale error={describeError} readAt={dataUpdatedAt} />
      {/* Summary Badges */}
      <SummaryRow>
        <SummaryBadge label="Value" value={value} />
        <SummaryText label="Global default" value={globalDefault ? 'Yes' : 'No'} />
        <SummaryBadge label="Preemption" value={preemption} />
      </SummaryRow>

      {/* Basic Info */}
      <InfoSection title="Summary">
        <div className="space-y-2">
          <InfoRow label="Name" value={name} />
          <InfoRow label="UID" value={desc.uid || '-'} />
          <InfoRow label="Created" value={fmtRel(desc.created_at)} />
        </div>
      </InfoSection>

      {/* Priority Settings */}
      <InfoSection title="Priority settings">
        <InfoGrid>
          <InfoRow label="Value" value={String(value)} />
          <InfoRow label="Global default" value={globalDefault ? 'Yes' : 'No'} />
          <InfoRow label="Preemption policy" value={preemption} />
        </InfoGrid>
      </InfoSection>

      {collidingGlobalDefaults.length > 0 && (
        <InfoSection title="Global default conflict">
          <Callout tone="warning" data-detail-card="" className="text-xs">
          <div className="flex flex-col gap-1.5">
            <div className="inline-flex items-center gap-1.5 text-xs font-medium text-fg-warning-strong">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden />
              <span><Tx text="Multiple globalDefault PriorityClasses ({{n}}) — only one is honored" values={{ n: collidingGlobalDefaults.length + 1 }} /></span>
            </div>
            <div className="flex flex-wrap gap-1">
              {[{ name } as { name: string }, ...collidingGlobalDefaults].map((pc) => (
                <ValueChip mono key={pc.name} data-detail-chip="" tone={pc.name === name ? 'warning' : undefined} className={`break-all ${pc.name === name ? 'font-bold' : ''}`}>
                  {pc.name}
                </ValueChip>
              ))}
            </div>
          </div>
          </Callout>
        </InfoSection>
      )}

      <InfoSection title="Used by Pods ({{n}})" titleValues={{ n: podsCount({ unread: usingPods.unread, total: usingTotal }) }}>
        <PodsReadNote pods={usingPods} />
        {usingPods.unread ? null : usingTotal === 0 ? (
          <SectionEmpty>{limited ? <Tx>No pod in the namespaces you see uses this PriorityClass.</Tx> : <Tx>No pod in the cluster uses this PriorityClass.</Tx>}</SectionEmpty>
        ) : (
          <div className="overflow-x-auto">
            <Table size="dense">
              <TableHead>
                <tr>
                  <Th className="text-left py-1">Namespace</Th>
                  <Th className="text-left py-1">Pod</Th>
                  <Th className="text-left py-1">Status</Th>
                  <Th className="text-left py-1">Node</Th>
                  <Th className="text-left py-1">Age</Th>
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
                    <td className="py-1 pr-2 text-fg-neutral-muted">{fmtRel(p.created_at)}</td>
                  </tr>
                ))}
              </TableBody>
            </Table>
            {podsNav}
          </div>
        )}
      </InfoSection>

      {/* Description */}
      <InfoSection title="Description">
        <div className="text-sm text-fg-neutral whitespace-pre-wrap wrap-break-word">
          {description}
        </div>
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
