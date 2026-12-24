// GPU Dashboard 의 Recent GPU Pods 테이블 (최근 created_at 5개).
//
// 추출 출처: GPUDashboard.tsx (Phase 4.11) — 빈 list 면 렌더 안 함, row 클릭 시
// ResourceDetail 열림.

import { Box, ArrowRight } from '@/components/ui/icons'
import type { GPUPodInfo } from '@/services/api'
import { formatAge, getStatusColor } from './helpers'
import { openOnPress } from '@/components/openOnPress'
import { Badge } from '@/components/ui/Badge'
import { Table, TableBody, TableHead, Th } from '@/components/ui/Table'
import { Card } from '@/components/ui/Card'
import { LinkButton } from '@/components/ui/LinkButton'

interface Props {
  recentPods: GPUPodInfo[]
  openDetail: (target: { kind: string; name: string; namespace?: string }) => void
  tr: (key: string, fallback: string) => string
}

export function RecentPodsSection({ recentPods, openDetail, tr }: Props) {
  if (recentPods.length === 0) return null

  return (
    <Card padding="none" data-testid="gpu-recent-pods" data-list-bounded="the newest 5 GPU pods; View all opens the paged GPU Pods list">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stroke-neutral-muted px-5 py-3">
        <div className="flex items-center gap-2">
          <Box className="h-4 w-4 text-fg-neutral-muted" />
          <h2 className="text-section-title text-fg-neutral">
            {tr('gpuDashboardPage.recentPods.title', 'Recent GPU Pods')}
          </h2>
        </div>
        <LinkButton
            to="/gpu/pods"
            tone="neutral"
            size="xs"
            className="inline-flex items-center gap-1"
          >
          {tr('gpuDashboardPage.viewAll', 'View all')}
          <ArrowRight className="h-3 w-3" />
        </LinkButton>
      </div>
      <div className="overflow-x-auto">
        <Table minWidth={560} fixed>
          <TableHead>
            <tr className="border-b border-stroke-neutral-subtle/50 text-left text-xs text-fg-neutral-subtle">
              <Th className="w-[17%] px-5 font-medium">{tr('gpuDashboardPage.recentPods.namespace', 'Namespace')}</Th>
              <Th className="w-[30%] px-5 font-medium">{tr('gpuDashboardPage.recentPods.name', 'Name')}</Th>
              <Th className="w-[17%] px-5 font-medium">{tr('gpuDashboardPage.recentPods.node', 'Node')}</Th>
              <Th className="w-[8%] px-5 font-medium">{tr('gpuDashboardPage.recentPods.gpus', 'GPUs')}</Th>
              <Th className="w-[13%] px-5 font-medium">{tr('gpuDashboardPage.recentPods.status', 'Status')}</Th>
              <Th className="w-[15%] px-5 font-medium">{tr('gpuDashboardPage.recentPods.age', 'Age')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {recentPods.map((pod: GPUPodInfo) => (
              <tr
                key={`${pod.namespace}/${pod.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({ kind: 'Pod', name: pod.name, namespace: pod.namespace }))}
              >
                <td className="truncate px-5 py-3 text-xs font-mono">{pod.namespace}</td>
                <td className="truncate px-5 py-3 font-medium text-fg-neutral">{pod.name}</td>
                <td className="truncate px-5 py-3 text-xs font-mono">{pod.node_name || '-'}</td>
                <td className="truncate px-5 py-3 text-xs font-mono">{pod.gpu_requested}</td>
                <td className="px-5 py-3">
                  <Badge tone={getStatusColor(pod.status)}>{pod.status}</Badge>
                </td>
                <td className="truncate px-5 py-3 text-xs font-mono">{formatAge(pod.created_at)}</td>
              </tr>
            ))}
          </TableBody>
        </Table>
      </div>
    </Card>
  )
}
