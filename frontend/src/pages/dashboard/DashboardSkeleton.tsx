// Dashboard skeleton — rendered while the cluster overview query is
// loading. The shape exactly mirrors the real Dashboard layout so the
// page doesn't reflow when isLoading flips false. Extracted from
// Dashboard.tsx (the `if (isLoading) return ...` branch + its
// `skeletonStats` table) — props-less, so the parent just mounts it.

import { useTranslation } from 'react-i18next'
import {
  AlertCircle,
  Box,
  Database,
  HardDrive,
  RefreshCw,
  Server,
  TrendingUp,
} from '@/components/ui/icons'
import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { PageHead } from '@/components/ui/PageHead'
import { Skeleton } from '@/components/ui/Skeleton'

export function DashboardSkeleton() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })

  /* ── skeleton stat definitions (static text + icon, only value pulses) ── */
  const skeletonStats = [
    { label: tr('dashboard.stats.namespaces', 'Namespaces'), icon: Server },
    { label: tr('dashboard.stats.pods', 'Pods'), icon: Box },
    { label: tr('dashboard.stats.services', 'Services'), icon: Database },
    { label: tr('dashboard.stats.deployments', 'Deployments'), icon: TrendingUp },
    { label: tr('dashboard.stats.pvcs', 'PVCs'), icon: HardDrive },
    { label: tr('dashboard.stats.nodes', 'Nodes'), icon: Server },
  ]

  return (
    <div className="space-y-6">
      {/* Header — identical to real, version line is a pulse placeholder */}
      <PageHead
        className="items-start"
        title={tr('dashboard.title', 'Overview')}
        description={
          <>
            {tr('dashboard.subtitle', 'Get a quick overview of your Kubernetes cluster.')}
            <span className="mt-1 block text-fg-neutral-subtle">
              {tr('dashboard.clusterVersion', 'Cluster version: {{version}}', { version: '' })}
              <Skeleton width={80} height={14} className="ml-0.5 align-middle" />
            </span>
          </>
        }
        actions={
          <ActionButton disabled prefixIcon={<RefreshCw className="h-4 w-4" />}>
            {tr('dashboard.refresh', 'Refresh')}
          </ActionButton>
        }
      />

      {/* Stats grid — exact same card markup, value replaced with pulse */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
        {skeletonStats.map((s) => (
          <Card key={s.label} padding="sm">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs font-medium text-fg-neutral-muted">{s.label}</p>
                {/* same as: <p className="mt-2 text-2xl font-semibold text-fg-neutral">12</p> */}
                <p className="mt-2 text-2xl font-semibold leading-none">
                  <Skeleton width="1.6em" height="1em" className="align-baseline" />
                </p>
              </div>
              <s.icon className="w-5 h-5 text-fg-neutral-subtle" aria-hidden="true" />
            </div>
          </Card>
        ))}
      </div>

      {/* Charts — flat bars at the real chart's size */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        {[
          { title: tr('dashboard.podStatus.title', 'Pod status'), sub: tr('dashboard.podStatus.subtitle', 'Click to view pods in each status'), bars: [50, 85, 12, 40, 6] },
          { title: tr('dashboard.nodeStatus.title', 'Node status'), sub: tr('dashboard.nodeStatus.subtitle', 'Click to view nodes in each status'), bars: [75, 20] },
        ].map((chart) => (
          <Card key={chart.title}>
            <h2 className="text-section-title text-fg-neutral">{chart.title}</h2>
            <p className="text-sm text-fg-neutral-muted mt-1 mb-4">{chart.sub}</p>
            <svg width="100%" height={180} viewBox="0 0 540 180" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
              {chart.bars.map((pct, j) => {
                const y = 8 + (j + 0.5) * 164 / chart.bars.length
                return <rect key={j} className="animate-pulse motion-reduce:animate-none" x={100} y={y - 3} width={(pct / 100) * 404} height={6} rx={3} fill="var(--color-slate-700)" />
              })}
            </svg>
          </Card>
        ))}
      </div>

      {/* Top resources — exact same card headers */}
      <div className="grid grid-cols-1 items-start gap-6 md:grid-cols-2">
        <Card>
          <div className="flex items-baseline gap-2 mb-4">
            <h2 className="text-section-title text-fg-neutral">
              {tr('dashboard.topPods.title', 'Top 5 pods by resource usage')}
            </h2>
            <p className="text-xs text-fg-neutral-muted">{tr('dashboard.autoRefresh', 'Auto refresh every 5 seconds')}</p>
          </div>
          <div className="divide-y divide-stroke-neutral-subtle/60">
            {[...Array(5)].map((_, i) => (
              <div key={i} className="px-2 py-3">
                <div className="flex items-center gap-3">
                  <span className="w-5 shrink-0 text-sm text-fg-neutral-subtle tabular-nums">#{i + 1}</span>
                  <div className="flex-1 min-w-0 space-y-2">
                    <Skeleton width="75%" height={16} className="block" />
                    <Skeleton width="33%" height={14} className="block" />
                  </div>
                </div>
                <div className="flex items-center justify-end gap-5 mt-1 text-sm">
                  <span className="text-fg-neutral-muted">{tr('dashboard.cpu', 'CPU')}: <Skeleton width={40} height={14} className="align-middle" /></span>
                  <span className="text-fg-neutral-muted">{tr('dashboard.memory', 'Memory')}: <Skeleton width={48} height={14} className="align-middle" /></span>
                </div>
              </div>
            ))}
          </div>
        </Card>
        <Card>
          <div className="flex items-baseline gap-2 mb-4">
            <h2 className="text-section-title text-fg-neutral">
              {tr('dashboard.topNodes.title', 'Top 3 nodes by resource usage')}
            </h2>
            <p className="text-xs text-fg-neutral-muted">{tr('dashboard.autoRefresh', 'Auto refresh every 5 seconds')}</p>
          </div>
          <div className="space-y-4">
            {[...Array(3)].map((_, i) => (
              <div key={i} className="space-y-3">
                <div className="flex items-center gap-3">
                  <span className="w-5 shrink-0 text-sm text-fg-neutral-subtle tabular-nums">#{i + 1}</span>
                  <div className="flex-1">
                    <Skeleton width="50%" height={16} className="block mb-1.5" />
                    <div className="flex items-center gap-4 text-sm text-fg-neutral-muted">
                      <span>{tr('dashboard.cpu', 'CPU')}: <Skeleton width={48} height={12} className="align-middle" /></span>
                      <span>{tr('dashboard.memory', 'Memory')}: <Skeleton width={56} height={12} className="align-middle" /></span>
                    </div>
                  </div>
                </div>
                <div className="space-y-1 pl-8">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-fg-neutral-muted">{tr('dashboard.cpu', 'CPU')}</span>
                    <Skeleton width={40} height={12} />
                  </div>
                  <Skeleton height={8} radius="full" className="block" />
                </div>
                <div className="space-y-1 pl-8">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-fg-neutral-muted">{tr('dashboard.memory', 'Memory')}</span>
                    <Skeleton width={40} height={12} />
                  </div>
                  <Skeleton height={8} radius="full" className="block" />
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>

      {/* Nodes — real title, card shape matches real layout */}
      <Card>
        <h2 className="text-section-title text-fg-neutral mb-4">{tr('dashboard.nodes.title', 'Nodes')}</h2>
        <div className="divide-y divide-stroke-neutral-muted max-h-[400px] overflow-y-auto">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="grid w-full grid-cols-1 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1.8fr)_auto] items-center gap-x-6 gap-y-2 p-3 min-w-0">
              <div className="flex items-start gap-2 min-w-0">
                <Skeleton width={16} height={16} radius="full" className="block mt-0.5" />
                <div className="flex-1 min-w-0">
                  <Skeleton width="67%" height={16} className="block" />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-4 gap-y-1 min-w-0">
                <p className="text-xs text-fg-neutral-muted">
                  <span className="font-medium">{tr('dashboard.nodeCard.versionLabel', 'Version')}:</span>{' '}
                  <Skeleton width={64} height={12} className="align-middle" />
                </p>
                <p className="text-xs text-fg-neutral-muted">
                  <span className="font-medium">{tr('dashboard.nodeCard.rolesLabel', 'Roles')}:</span>{' '}
                  <Skeleton width={80} height={12} className="align-middle" />
                </p>
                <p className="text-xs text-fg-neutral-muted">
                  <span className="font-medium">{tr('dashboard.nodeCard.ipLabel', 'IP')}:</span>{' '}
                  <Skeleton width={96} height={12} className="align-middle" />
                </p>
              </div>
              <div className="flex flex-wrap gap-y-1">
                <Skeleton width={56} height={20} />
              </div>
            </div>
          ))}
        </div>
      </Card>

      {/* Quick actions — real text & icons, just disabled */}
      <Card>
        <h2 className="text-section-title text-fg-neutral mb-4">{tr('dashboard.quickActions.title', 'Quick actions')}</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3">
          <ActionButton disabled className="h-auto! justify-start! text-left">
            <div className="flex items-center gap-3">
              <AlertCircle className="w-5 h-5 text-fg-neutral-muted" aria-hidden="true" />
              <div>
                <div className="font-medium">{tr('dashboard.quickActions.issues.title', 'Check issues')}</div>
                <div className="text-xs text-fg-neutral-muted">{tr('dashboard.quickActions.issues.subtitle', 'Find resources with problems')}</div>
              </div>
            </div>
          </ActionButton>
          <ActionButton disabled className="h-auto! justify-start! text-left">
            <div className="flex items-center gap-3">
              <TrendingUp className="w-5 h-5 text-fg-neutral-muted" aria-hidden="true" />
              <div>
                <div className="font-medium">{tr('dashboard.quickActions.optimization.title', 'Optimization suggestions')}</div>
                <div className="text-xs text-fg-neutral-muted">{tr('dashboard.quickActions.optimization.subtitle', 'AI-powered resource optimization')}</div>
              </div>
            </div>
          </ActionButton>
          <ActionButton disabled className="h-auto! justify-start! text-left">
            <div className="flex items-center gap-3">
              <Database className="w-5 h-5 text-fg-neutral-muted" aria-hidden="true" />
              <div>
                <div className="font-medium">{tr('dashboard.quickActions.storage.title', 'Storage analysis')}</div>
                <div className="text-xs text-fg-neutral-muted">{tr('dashboard.quickActions.storage.subtitle', 'PV/PVC usage status')}</div>
              </div>
            </div>
          </ActionButton>
        </div>
      </Card>
    </div>
  )
}
