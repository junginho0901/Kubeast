// GPU Dashboard 의 Per-Node GPU Allocation 섹션 (좌측 2-col).
//
// 추출 출처: GPUDashboard.tsx (Phase 4.11) — gpu_nodes 별 used/allocatable 바 +
// 노드 row 클릭 시 ResourceDetail 열기. xl 그리드의 col-span-2 위치.

import { Link } from 'react-router-dom'
import { Server, ArrowRight } from '@/components/ui/icons'
import { nodeStatusBadge, nodeStatusParts } from '@/utils/nodeStatus'
import type { GPUNodeVendor } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import { usePagedItems } from '@/hooks/usePagedItems'
import { nodeVendorText } from '../gpuNumbers'
import { openOnPress } from '@/components/openOnPress'
import { Badge } from '@/components/ui/Badge'
import { ProgressBar } from '@/components/ui/ProgressBar'
import { Card } from '@/components/ui/Card'

// Nodes per page of the section: the dashboard scrolls, so a fixed count (as the drawers' tables) rather than a fit
const NODE_ALLOCATION_PER_PAGE = 10

type NodeAllocItem = {
  name: string
  gpu_model?: string | null
  gpu_memory?: string | null
  gpu_capacity: number
  gpu_allocatable: number
  gpu_used: number
  gpu_vendors?: GPUNodeVendor[]
  status: string
}

interface Props {
  nodeAllocation: NodeAllocItem[]
  nodeReadyCount: number
  nodeNotReadyCount: number
  openDetail: (target: { kind: string; name: string; namespace?: string }) => void
  tr: (key: string, fallback: string) => string
}

export function NodeAllocationSection({ nodeAllocation, nodeReadyCount, nodeNotReadyCount, openDetail, tr }: Props) {
  const { items: pagedNodes, page, totalPages, total, setPage } = usePagedItems(nodeAllocation, NODE_ALLOCATION_PER_PAGE)
  return (
    <Card className="lg:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div className="flex flex-wrap items-center gap-2">
          <Server className="h-4 w-4 text-fg-neutral-muted" />
          <h2 className="text-section-title text-fg-neutral">
            {tr('gpuDashboardPage.nodeAllocation.title', 'GPU allocation by Node')}
          </h2>
          <Badge data-testid="gpu-node-readiness">
            <span>{nodeReadyCount} {tr('gpuDashboardPage.nodeAllocation.ready', 'Ready')}
              {nodeNotReadyCount > 0 && (
                <span className="text-fg-critical"> / {nodeNotReadyCount} {tr('gpuDashboardPage.nodeAllocation.notReady', 'Not ready')}</span>
              )}</span>
          </Badge>
        </div>
        <Link
          to="/gpu/nodes"
          className="inline-flex items-center gap-1 text-xs text-fg-neutral-muted hover:text-fg-neutral transition-colors"
        >
          {tr('gpuDashboardPage.viewAll', 'View all')}
          <ArrowRight className="h-3 w-3" />
        </Link>
      </div>
      {nodeAllocation.length > 0 ? (
        <>
        <div className="space-y-1" data-list="GPU nodes">
          {pagedNodes.map((node) => {
            const usedPct = node.gpu_allocatable > 0
              ? Math.round((node.gpu_used / node.gpu_allocatable) * 100)
              : 0
            return (
              <div
                key={node.name}
                data-testid="gpu-node-allocation"
                data-node={node.name}
                className="rounded-lg px-3 py-3 cursor-pointer hover:bg-bg-neutral-weak/30 transition-colors"
                {...openOnPress(() => openDetail({ kind: 'Node', name: node.name }), { button: true })}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="text-sm font-medium text-fg-neutral break-all">{node.name}</span>
                    {nodeStatusParts(node.status).map((part) => (
                      <Badge key={part} tone={nodeStatusBadge(part)}>{part}</Badge>
                    ))}
                  </div>
                  {/* each company's GPUs of the node: its name (unless the model starts with it), model and memory */}
                  <span className="text-xs text-fg-neutral-muted break-words" data-testid="gpu-node-allocation-models">
                    {(node.gpu_vendors ?? []).map((v) => nodeVendorText(v, tr('common.unknown', 'Unknown'))).join(' / ')}
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <ProgressBar aria-label={node.name} className="flex-1 h-2.5" value={usedPct} tone={usedPct >= 80 ? 'critical' : usedPct >= 50 ? 'warning' : 'brand'} />
                  <span className="text-xs font-mono text-fg-neutral whitespace-nowrap" data-testid="gpu-node-allocation-value">
                    {node.gpu_used}/{node.gpu_allocatable}
                    <span className="text-fg-neutral-subtle ml-1">({usedPct}%)</span>
                  </span>
                </div>
              </div>
            )
          })}
        </div>
        <div className="mt-3">
          <ListPager currentPage={page} totalPages={totalPages} total={total} rowsPerPage={NODE_ALLOCATION_PER_PAGE} onPageChange={setPage} showPageSize={false} testId="gpu-node-allocation-pager" />
        </div>
        </>
      ) : (
        <p className="text-sm text-fg-neutral-muted">{tr('gpuDashboardPage.nodeAllocation.empty', 'No GPU nodes available.')}</p>
      )}
    </Card>
  )
}
