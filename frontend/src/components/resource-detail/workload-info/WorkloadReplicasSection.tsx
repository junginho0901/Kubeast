import { useMemo } from 'react'
import { InfoSection, InfoRow, InfoGrid, SummaryBadge, Tx } from '../DetailCommon'
import { PrometheusSection, MetricCard } from '../PrometheusMetrics'
import { usePagination } from '../usePagination'
import { busiestFirst, type PodSample } from './workloadInfoFormatters'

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
      <div className="flex flex-wrap items-center gap-2">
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
      </div>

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

      <PrometheusSection available={promWorkloadMetrics.available} failure={promWorkloadMetrics.failure} title="Real-time resource usage">
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mb-3">
          {getWorkloadMetric('cpu') !== null && (
            <MetricCard label="Total CPU" value={getWorkloadMetric('cpu')!} unit="m" thresholds={{ warn: 1000, danger: 2000 }} />
          )}
          {getWorkloadMetric('memory') !== null && (
            <MetricCard
              label="Total memory"
              value={getWorkloadMetric('memory')! / (1024 * 1024)}
              unit=" MiB"
              thresholds={{ warn: 2048, danger: 4096 }}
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
  return (
    <div className="space-y-2" data-testid="per-pod-cpu">
      <div className="text-xs text-slate-400 font-medium"><Tx>Per-Pod CPU (millicores)</Tx></div>
      {paged.map((r) => {
        // null: Prometheus answered NaN or ±Inf, shown as "-" with an empty bar
        const cpu = r.value ?? 0
        return (
          <div key={r.metric?.pod} className="flex flex-wrap items-center gap-3" data-testid="per-pod-cpu-row">
            <span className="text-xs text-slate-400 w-full sm:w-48 break-all">{r.metric?.pod}</span>
            <div className="flex-1 min-w-[80px] h-2 bg-slate-700 rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full ${cpu >= 500 ? 'bg-red-500' : cpu >= 200 ? 'bg-mark-warning' : 'bg-primary-bright'}`}
                style={{ width: `${Math.min((cpu / 1000) * 100, 100)}%` }}
              />
            </div>
            <span className="text-xs font-mono text-slate-300 w-14 text-right">{r.value === null ? '-' : `${r.value.toFixed(0)}m`}</span>
          </div>
        )
      })}
      {nav}
    </div>
  )
}
