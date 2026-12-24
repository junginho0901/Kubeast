import { useQuery } from '@tanstack/react-query'
import { api, type PriorityClassInfo as PriorityClassRow } from '@/services/api'
import { retryUnlessRefused } from '@/services/queryDefaults'
import { useKubeWatchList } from '@/services/useKubeWatchList'
import { applyPriorityClassWatchEvent } from '@/pages/cluster/priorityclasses/priorityClassWatchNormalize'
import { InfoSection, InfoRow, InfoGrid, SummaryBadge, SummaryText, StatusBadge, KeyValueTags, EventsSection, Th, Tx } from './DetailCommon'
import { fmtRel } from './detailFormat'
import { useDrawerFollowsObject } from './useDrawerFollowsObject'
import { useDrawerFollowsEvents } from './useDrawerFollowsEvents'
import { podsCount, useServerPods } from './useServerPods'
import { PodsReadNote } from './PodsReadNote'
import { preemptionPolicy } from './clusterDetail'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { openOnPress } from '@/components/openOnPress'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { podTableStatus } from '@/pages/workloads/pods/podHelpers'
import { DescribeFailure, DescribeStale } from './DescribeFailure'

interface Props {
  name: string
  rawJson?: Record<string, unknown>
}

export default function PriorityClassInfo({ name }: Props) {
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
    return <div className="text-xs text-slate-400 py-4 text-center"><Tx>Loading...</Tx></div>
  }

  if (!desc) {
    // a read that failed is not an object with no data
    if (describeError) return <DescribeFailure error={describeError} className="py-4" />
    return <div className="text-xs text-slate-400 py-4 text-center"><Tx>No data</Tx></div>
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
      <div className="flex flex-wrap gap-2">
        <SummaryBadge label="Value" value={value} color={value > 0 ? 'green' : 'default'} />
        <SummaryText label="Global default" value={globalDefault ? 'Yes' : 'No'} />
        <SummaryBadge label="Preemption" value={preemption} color={preemption === 'PreemptLowerPriority' ? 'green' : 'default'} />
      </div>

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
          <div data-detail-card="" className="rounded-lg border border-amber-700/50 bg-amber-900/20 p-2 space-y-1.5">
            <div className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-200">
              <span>⚠ <Tx text="Multiple globalDefault PriorityClasses ({{n}}) — only one is honored" values={{ n: collidingGlobalDefaults.length + 1 }} /></span>
            </div>
            <div className="flex flex-wrap gap-1">
              {[{ name } as { name: string }, ...collidingGlobalDefaults].map((pc) => (
                <span key={pc.name} data-detail-chip="" className={`inline-flex max-w-full break-all rounded-lg border px-1.5 py-0.5 text-xs font-mono ${pc.name === name ? 'border-amber-500/60 bg-amber-800/30 text-amber-200' : 'border-slate-700 bg-slate-800 text-slate-200'}`}>
                  {pc.name}
                </span>
              ))}
            </div>
          </div>
        </InfoSection>
      )}

      <InfoSection title="Used by Pods ({{n}})" titleValues={{ n: podsCount({ unread: usingPods.unread, total: usingTotal }) }}>
        <PodsReadNote pods={usingPods} />
        {usingPods.unread ? null : usingTotal === 0 ? (
          <p className="text-xs text-slate-400"><Tx>No pod in the cluster uses this PriorityClass.</Tx></p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-slate-400">
                <tr>
                  <Th className="text-left py-1">Namespace</Th>
                  <Th className="text-left py-1">Pod</Th>
                  <Th className="text-left py-1">Status</Th>
                  <Th className="text-left py-1">Node</Th>
                  <Th className="text-left py-1">Age</Th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {pagedPods.map((p: any) => (
                  <tr
                    key={`${p.namespace}/${p.name}`}
                    className="text-slate-200 hover:bg-slate-800/40 cursor-pointer"
                    {...openOnPress(() => openDetail({ kind: 'Pod', name: p.name, namespace: p.namespace }))}
                  >
                    <td className="py-1 pr-2 font-mono">{p.namespace}</td>
                    <td className="py-1 pr-2 font-mono">{p.name}</td>
                    <td className="py-1 pr-2"><StatusBadge status={podTableStatus(p)} /></td>
                    <td className="py-1 pr-2 truncate max-w-[160px]">{p.node_name || '-'}</td>
                    <td className="py-1 pr-2 text-slate-400">{fmtRel(p.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {podsNav}
          </div>
        )}
      </InfoSection>

      {/* Description */}
      <InfoSection title="Description">
        <div className="text-sm text-slate-200 whitespace-pre-wrap wrap-break-word">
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
