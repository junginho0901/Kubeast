// GPU Dashboard 의 3 분기 상태 JSX — isLoading / isError / empty.
//
// 추출 출처: GPUDashboard.tsx (Phase 4.11) — 본체 함수의 early return 3개를
// 컴포넌트로 분리. Loading 은 props 없음 (정적 skeleton), Error/Empty 는 tr
// + onRefetch 받음. 각 분기마다 자체 헤더 (h1 + p + refresh button) 보유 —
// 본체 main return 에도 동일 헤더가 있으나 분할로 인한 중복은 의도적
// (추상화 도입 회피, plan §0 "행동 변화 0" 원칙).

import { Monitor, RefreshCw, XCircle } from 'lucide-react'

import { RefreshFailure } from '@/components/RefreshFailure'
import type { RefreshFailed } from '@/hooks/useRefresh'

function SkeletonCard() {
  return (
    <div className="animate-pulse motion-reduce:animate-none rounded-xl border border-slate-700/50 bg-slate-800/50 p-5">
      <div className="mb-3 h-4 w-24 rounded-sm bg-slate-700" />
      <div className="h-8 w-16 rounded-sm bg-slate-700" />
    </div>
  )
}

export function GPUDashboardLoading() {
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <div className="h-8 w-48 animate-pulse motion-reduce:animate-none rounded-sm bg-slate-700" />
          <div className="mt-2 h-4 w-72 animate-pulse motion-reduce:animate-none rounded-sm bg-slate-700" />
        </div>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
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
      <div className="page-head items-center">
        <div>
          <h1 className="text-3xl font-semibold text-ink">
            {tr('gpuDashboardPage.title', 'GPU Dashboard')}
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            {tr('gpuDashboardPage.subtitle', 'GPU resource overview across the cluster')}
          </p>
        </div>
        <button
          onClick={onRefetch}
          className="btn btn-secondary flex items-center gap-2"
        >
          <RefreshCw className="h-4 w-4" />
          {tr('common.refresh', 'Refresh')}
        </button>
      </div>
      <div className="flex flex-col items-center justify-center rounded-xl border border-slate-700 bg-slate-800/30 px-6 py-16 text-center">
        <XCircle className="mb-4 h-8 w-8 text-red-400" />
        <p className="text-sm text-red-300" data-testid={forbidden ? 'gpu-dashboard-forbidden' : 'gpu-dashboard-failed'}>
          {forbidden ?? tr('gpuDashboardPage.error', 'Failed to load GPU data. The cluster may be temporarily unreachable.')}
        </p>
        <button
          onClick={onRefetch}
          className="btn btn-secondary mt-4"
        >
          {tr('gpuDashboardPage.retry', 'Retry')}
        </button>
      </div>
    </div>
  )
}

// `failure`: a Refresh that failed after the empty answer was read (the answer stays, the line says the Refresh did not come)
export function GPUDashboardEmpty({ tr, onRefetch, failure = null }: ErrorEmptyProps & { failure?: RefreshFailed | null }) {
  return (
    <div className="space-y-4">
      <div className="page-head items-center">
        <div>
          <h1 className="text-3xl font-semibold text-ink">
            {tr('gpuDashboardPage.title', 'GPU Dashboard')}
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            {tr('gpuDashboardPage.subtitle', 'GPU resource overview across the cluster')}
          </p>
        </div>
        <button
          onClick={onRefetch}
          className="btn btn-secondary flex items-center gap-2"
        >
          <RefreshCw className="h-4 w-4" />
          {tr('common.refresh', 'Refresh')}
        </button>
      </div>
      <RefreshFailure failure={failure} />
      <div className="flex flex-col items-center justify-center rounded-xl border border-slate-700/50 bg-slate-800/30 px-6 py-16 text-center">
        <Monitor className="mb-4 h-8 w-8 text-slate-500" />
        <p className="text-sm text-slate-400">
          {tr('gpuDashboardPage.empty', 'No GPU resources detected in this cluster.')}
        </p>
      </div>
    </div>
  )
}
