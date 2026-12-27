// GPU Dashboard 의 3 분기 상태 JSX — isLoading / isError / empty.
//
// 추출 출처: GPUDashboard.tsx (Phase 4.11) — 본체 함수의 early return 3개를
// 컴포넌트로 분리. Loading 은 props 없음 (정적 skeleton), Error/Empty 는 tr
// + onRefetch 받음. 각 분기마다 자체 헤더 (h1 + p + refresh button) 보유 —
// 본체 main return 에도 동일 헤더가 있으나 분할로 인한 중복은 의도적
// (추상화 도입 회피, plan 0 "행동 변화 0" 원칙).

import { Monitor, RefreshCw, XCircle } from '@/components/ui/icons'

import { RefreshFailure } from '@/components/RefreshFailure'
import type { RefreshFailed } from '@/hooks/useRefresh'
import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { PageHead } from '@/components/ui/PageHead'
import { ResultSection } from '@/components/ui/ResultSection'
import type { GPUDashboardData } from '@/services/api'
import { DRAPublicationNotice } from './DRAPublicationNotice'

function SkeletonCard() {
  return (
    <div className="animate-pulse motion-reduce:animate-none rounded-xl border border-stroke-neutral-subtle/50 bg-bg-layer-default/50 p-5">
      <div className="mb-3 h-4 w-24 rounded-sm bg-bg-neutral-weak" />
      <div className="h-8 w-16 rounded-sm bg-bg-neutral-weak" />
    </div>
  )
}

export function GPUDashboardLoading() {
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <div className="h-8 w-48 animate-pulse motion-reduce:animate-none rounded-sm bg-bg-neutral-weak" />
          <div className="mt-2 h-4 w-72 animate-pulse motion-reduce:animate-none rounded-sm bg-bg-neutral-weak" />
        </div>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-4">
        <SkeletonCard />
        <SkeletonCard />
        <SkeletonCard />
        <SkeletonCard />
      </div>
    </div>
  )
}

interface ErrorEmptyProps {
  tr: (key: string, fallback: string) => string
  onRefetch: () => void
}

export function GPUDashboardError({ tr, onRefetch, forbidden }: ErrorEmptyProps & { forbidden?: string }) {
  return (
    <div className="space-y-4">
      <PageHead className="items-center"
        title={tr('gpuDashboardPage.title', 'GPU Dashboard')}
        description={tr('gpuDashboardPage.subtitle', 'Cluster-wide GPU resource overview')}
        actions={
          <ActionButton onClick={onRefetch}>
            <RefreshCw className="h-4 w-4" />
            {tr('common.refresh', 'Refresh')}
          </ActionButton>
        }
      />
      <Card padding="none">
        <ResultSection
          className="py-12"
          tone="critical"
          icon={<XCircle />}
          title={<span data-testid={forbidden ? 'gpu-dashboard-forbidden' : 'gpu-dashboard-failed'}>{forbidden ?? tr('gpuDashboardPage.error', 'Could not load GPU data. The cluster may be temporarily unreachable. Try again in a moment.')}</span>}
          action={<ActionButton onClick={onRefetch}>{tr('gpuDashboardPage.retry', 'Retry')}</ActionButton>}
        />
      </Card>
    </div>
  )
}

// `failure`: a Refresh that failed after the empty answer was read (the answer stays, the line says the Refresh did not come)
export function GPUDashboardEmpty({ tr, onRefetch, failure = null, draPods = 0, publication }: ErrorEmptyProps & { failure?: RefreshFailed | null; draPods?: number; publication?: GPUDashboardData['dra_publication'] }) {
  return (
    <div className="space-y-4">
      <PageHead className="items-center"
        title={tr('gpuDashboardPage.title', 'GPU Dashboard')}
        description={tr('gpuDashboardPage.subtitle', 'Cluster-wide GPU resource overview')}
        actions={
          <ActionButton onClick={onRefetch}>
            <RefreshCw className="h-4 w-4" />
            {tr('common.refresh', 'Refresh')}
          </ActionButton>
        }
      />
      <RefreshFailure failure={failure} />
      <DRAPublicationNotice publication={publication} />
      <Card padding="none">
        <ResultSection className="py-12" icon={<Monitor />} title={tr('gpuDashboardPage.empty', 'No GPU resources detected in this cluster.')}
          description={draPods > 0 ? <span data-testid="gpu-empty-dra">{tr('gpuDashboardPage.emptyDra', 'Pods hold devices through DRA. Devices given through DRA are not counted on this screen.')}</span> : undefined} />
      </Card>
    </div>
  )
}
