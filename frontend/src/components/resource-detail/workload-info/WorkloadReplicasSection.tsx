import type { PrometheusReadState } from '@/hooks/usePrometheusQuery'
import { useMemo } from 'react'
import { InfoSection, InfoRow, InfoGrid, SummaryBadge, Tx, SummaryRow } from '../DetailCommon'
import { PrometheusSection, MetricCard } from '../PrometheusMetrics'
import { usePagination } from '../usePagination'
import { PER_POD_LIMIT } from './perPodCpuQuery'
import { busiestFirst, type PodSample } from './workloadInfoFormatters'
import { ProgressBar } from '@/components/ui/ProgressBar'

interface ReplicaView {
  desired: string | number
  current: string | number
  ready: string | number
  updated: string | number
  available: string | number
}

interface DaemonSetStatus {
  misscheduled: number
  unavailable: number
}

interface PromMetrics {
  available: boolean
  // set when the cluster's Prometheus is set but did not answer (usePrometheusQueries)
  failure?: unknown
  read?: PrometheusReadState
  data: Record<string, { available: boolean; results?: PodSample[] } | undefined>
}

interface Props {
  isJob: boolean
  isCronJob: boolean
  isDaemonSet: boolean
  /** A ReplicaSet's status has no updated count (it runs one template) */
  isReplicaSet: boolean
  replicaView: ReplicaView
  daemonSetStatus: DaemonSetStatus
  promWorkloadMetrics: PromMetrics
  getWorkloadMetric: (name: string) => number | null
}

export default function WorkloadReplicasSection({
  isJob,
  isCronJob,
  isDaemonSet,
  isReplicaSet,
  replicaView,
  daemonSetStatus,
  promWorkloadMetrics,
  getWorkloadMetric,
}: Props) {
  if (isJob || isCronJob) return null

  return (
    <>
      <SummaryRow>
        <SummaryBadge label="Desired" value={replicaView.desired as string | number} />
        <SummaryBadge
          label="Ready"
          value={replicaView.ready as string | number}
          color={Number(replicaView.ready) === Number(replicaView.desired) ? 'green' : 'amber'}
        />
        {!isReplicaSet && <SummaryBadge label="Updated" value={replicaView.updated as string | number} />}
        <SummaryBadge label="Available" value={replicaView.available as string | number} />
        {isDaemonSet && (
          <SummaryBadge
            label="Misscheduled"
            value={daemonSetStatus.misscheduled}
            color={daemonSetStatus.misscheduled > 0 ? 'amber' : 'default'}
          />
        )}
        {isDaemonSet && (
          <SummaryBadge
            label="Unavailable"
            value={daemonSetStatus.unavailable}
            color={daemonSetStatus.unavailable > 0 ? 'red' : 'default'}
          />
        )}
      </SummaryRow>

      <InfoSection title="Replicas">
        <InfoGrid>
          <InfoRow label="Desired" value={String(replicaView.desired ?? '-')} />
          <InfoRow label="Current" value={String(replicaView.current ?? '-')} />
          <InfoRow label="Ready" value={String(replicaView.ready ?? '-')} />
          {!isReplicaSet && <InfoRow label="Up to date" value={String(replicaView.updated ?? '-')} />}
          <InfoRow label="Available" value={String(replicaView.available ?? '-')} />
          {isDaemonSet && (
            <>
              {/* DaemonSet 만의 상세 status counts — 디버깅에 유용. amber/red 색상 강조는 위의 SummaryBadge 에서 처리 */}
              <InfoRow label="Misscheduled" value={String(daemonSetStatus.misscheduled ?? '-')} />
              <InfoRow label="Unavailable" value={String(daemonSetStatus.unavailable ?? '-')} />
            </>
          )}
        </InfoGrid>
      </InfoSection>

      <PrometheusSection available={promWorkloadMetrics.available} failure={promWorkloadMetrics.failure} read={promWorkloadMetrics.read} title="Real-time resource usage">
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mb-3">
          {getWorkloadMetric('cpu') !== null && (
            <MetricCard label="Total CPU" value={getWorkloadMetric('cpu')!} unit="m" thresholds={null} />
          )}
          {getWorkloadMetric('memory') !== null && (
            <MetricCard
              label="Total memory"
              value={getWorkloadMetric('memory')! / (1024 * 1024)}
              unit=" MiB"
              thresholds={null}
            />
          )}
          {getWorkloadMetric('restarts') !== null && (
            <MetricCard label="Total restarts" value={getWorkloadMetric('restarts')!} unit="" whole thresholds={{ warn: 5, danger: 20 }} />
          )}
        </div>
        {promWorkloadMetrics.data['cpu_per_pod']?.results && promWorkloadMetrics.data['cpu_per_pod'].results.length > 0 && (
          <PerPodCpu results={promWorkloadMetrics.data['cpu_per_pod'].results} />
        )}
      </PrometheusSection>
    </>
  )
}

function PerPodCpu({ results }: { results: PodSample[] }) {
  const sorted = useMemo(() => busiestFirst(results), [results])
  const { items: paged, nav } = usePagination(sorted, 10)
  // the busiest pod fills its bar: the bars compare the pods, the number beside each says how much
  const most = Math.max(1, ...results.map((r) => r.value ?? 0))
  return (
    <div className="space-y-2" data-testid="per-pod-cpu">
      <div className="text-xs text-fg-neutral-muted font-medium"><Tx>Per-Pod CPU (millicores)</Tx></div>
      <div className="text-xs text-fg-neutral-subtle"><Tx>Bars compare with the busiest pod.</Tx></div>
      {results.length >= PER_POD_LIMIT && <div className="text-xs text-fg-neutral-subtle" data-testid="per-pod-cpu-limit"><Tx text="At most the busiest {{n}} pods are listed." values={{ n: PER_POD_LIMIT }} /></div>}
      {paged.map((r) => {
        // null: Prometheus answered NaN or ±Inf, shown as "-" with an empty bar
        const cpu = r.value ?? 0
        return (
          <div key={r.metric?.pod} className="flex flex-wrap items-center gap-3" data-testid="per-pod-cpu-row">
            <span className="text-xs text-fg-neutral-muted w-full sm:w-48 break-all">{r.metric?.pod}</span>
            <ProgressBar
              aria-label={r.metric?.pod ?? 'CPU'}
              className="flex-1 min-w-[80px]"
              value={cpu}
              max={most}
              aria-valuetext={r.value === null ? '-' : `${r.value.toFixed(0)}m`}
              tone="brand"
            />
            <span className="text-xs font-mono text-fg-neutral w-14 text-right">{r.value === null ? '-' : `${r.value.toFixed(0)}m`}</span>
          </div>
        )
      })}
      {nav}
    </div>
  )
}
