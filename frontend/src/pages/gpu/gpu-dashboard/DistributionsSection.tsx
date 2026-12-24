// GPU Dashboard 의 우측 col — GPU Model Distribution + Pod Status Distribution.
//
// 추출 출처: GPUDashboard.tsx (Phase 4.11) — modelDistribution / podStatusDist
// 데이터 시각화. xl 그리드 우측 1-col (NodeAllocationSection 의 col-span-2 옆).

import { Monitor, Box, ArrowRight } from '@/components/ui/icons'
import type { GPUDashboardData } from '@/services/api'
import { getStatusColor } from './helpers'
import { gpuPodStatusBar } from '../gpuNumbers'
import { ProgressBar } from '@/components/ui/ProgressBar'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'
import { LinkButton } from '@/components/ui/LinkButton'

interface Props {
  data: GPUDashboardData
  modelDistribution: [string, number][]
  podStatusDist: [string, number][]
  tr: (key: string, fallback: string) => string
}

export function DistributionsSection({ data, modelDistribution, podStatusDist, tr }: Props) {
  return (
    <div className="flex flex-col gap-4">
      {/* GPU Model Distribution */}
      <Card>
        <div className="flex items-center gap-2 mb-4">
          <Monitor className="h-4 w-4 text-fg-neutral-muted" />
          <h2 className="text-section-title text-fg-neutral">
            {tr('gpuDashboardPage.modelDist.title', 'GPU models')}
          </h2>
        </div>
        {modelDistribution.length > 0 ? (
          <div className="space-y-3">
            {modelDistribution.map(([model, gpuCount]) => {
              const pct = data.total_gpu_capacity > 0
                ? Math.round((gpuCount / data.total_gpu_capacity) * 100)
                : 0
              return (
                <div key={model} data-testid="gpu-model-row">
                  <div className="flex items-center justify-between text-sm mb-1">
                    <span className="min-w-0 text-fg-neutral break-words">{model}</span>
                    <span className="text-xs text-fg-neutral-muted ml-2 whitespace-nowrap">{gpuCount} GPU ({pct}%)</span>
                  </div>
                  <ProgressBar aria-label={model} className="w-full h-2" value={pct} />
                </div>
              )
            })}
          </div>
        ) : (
          <p className="text-sm text-fg-neutral-muted">{tr('gpuDashboardPage.modelDist.empty', 'No GPU models detected.')}</p>
        )}
      </Card>

      {/* Pod Status Distribution */}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div className="flex flex-wrap items-center gap-2">
            <Box className="h-4 w-4 text-fg-neutral-muted" />
            <h2 className="text-section-title text-fg-neutral">
              {tr('gpuDashboardPage.podStatus.title', 'Pod status')}
            </h2>
            <Badge data-testid="gpu-pod-status-total">
              {data.gpu_pods.length}
            </Badge>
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
        {podStatusDist.length > 0 ? (
          <div className="space-y-2">
            {podStatusDist.map(([status, count]) => {
              const pct = data.gpu_pods.length > 0
                ? Math.round((count / data.gpu_pods.length) * 100)
                : 0
              return (
                <div key={status} className="flex items-center gap-3" data-testid="gpu-pod-status-row">
                  <Badge tone={getStatusColor(status)} className="w-24 justify-center">{status}</Badge>
                  <ProgressBar aria-label={status} className="flex-1 h-2" value={pct} tone={gpuPodStatusBar(status, 'informative')} />
                  <span className="text-xs text-fg-neutral-muted w-16 text-right">{count} ({pct}%)</span>
                </div>
              )
            })}
          </div>
        ) : (
          <p className="text-sm text-fg-neutral-muted">{tr('gpuDashboardPage.podStatus.empty', 'No running GPU pods.')}</p>
        )}
      </Card>
    </div>
  )
}
