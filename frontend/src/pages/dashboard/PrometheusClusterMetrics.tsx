// Dashboard 의 Prometheus cluster-wide metrics 카드 (CPU / Memory / Disk / Pods).
// promCluster.available 일 때만 mount. Every slot is drawn: a metric the store does not answer is "-" with why, so
// the row keeps its four places. Pods is a bar like the others: the pods the store counts (kube-state-metrics, each
// namespace/pod once) of the pods the nodes can take (their allocatable "pods" summed), as Rancher's Capacity reads.
// 색상 threshold: >=80 red / >=60 amber / else 정상색(브랜드 하늘색 하나).

import { useTranslation } from 'react-i18next'

import { Card } from '@/components/ui/Card'
import { ProgressBar } from '@/components/ui/ProgressBar'
import { useMetricsNotReadForChat } from '@/hooks/useMetricsNotRead'
import type { PrometheusReadState } from '@/hooks/usePrometheusQuery'
import { failureText } from '@/utils/failureText'
import { podsShown } from './podsShown'
import { useDetailLabel } from '@/components/resource-detail/useDetailLabel'

interface Props {
  title: string
  cpu: number | null
  memory: number | null
  disk: number | null
  podCount: number | null
  // the pods the nodes can take: sum of kube_node_status_allocatable{resource="pods"}
  podCapacity?: number | null
  // why a query behind a slot failed, by its name, and what the answers leave to be said
  failures?: Record<string, unknown>
  read?: PrometheusReadState
}

function threshold(v: number): 'brand' | 'warning' | 'critical' {
  if (v >= 80) return 'critical'
  if (v >= 60) return 'warning'
  return 'brand'
}

function Slot({ label, title, value, figure, missing, testId }: {
  label: string
  title?: string
  value: number | null
  figure?: string
  missing: string
  testId: string
}) {
  return (
    <div className="space-y-2" data-testid={testId}>
      <div className="flex items-center justify-between text-xs">
        <span className="text-fg-neutral-muted" title={title}>{label}</span>
        <span className="font-mono text-fg-neutral" title={value === null && !figure ? missing : undefined}>
          {figure ?? (value === null ? '-' : `${Math.round(value)}%`)}
        </span>
      </div>
      <ProgressBar
        aria-label={label}
        aria-valuetext={value === null ? figure ?? missing : undefined}
        value={value ?? 0}
        tone={value === null ? 'brand' : threshold(value)}
        className="h-2 w-full"
      />
      {value === null && !figure && <p className="text-t1 text-fg-neutral-subtle truncate" title={missing}>{missing}</p>}
    </div>
  )
}

// What the card says beside its numbers, to the floating chat; mounted only when there is something to say.
function SaidToChat({ title, notes }: { title: string; notes: string[] }) {
  useMetricsNotReadForChat({ summary: `${title}: ${notes.join(' ')}`, data: { section: title, prometheus_notes: notes } })
  return null
}

// In the card's place when the cluster's Prometheus is set but did not answer: the server's reason, not an empty page.
// The card in the place of the numbers when the cluster's Prometheus did not answer, told to the floating chat too.
export function PrometheusClusterMetricsFailure({ title, failure }: { title: string; failure: unknown }) {
  const { t } = useTranslation()
  const reason = failureText(failure)
  const text = t('dashboard.prometheusNotAnswering', { defaultValue: 'Prometheus did not answer: {{reason}}', reason })
  useMetricsNotReadForChat({ summary: `${title}: ${text}`, data: { section: title, prometheus_not_answering: reason } })
  return (
    <Card data-testid="prometheus-not-answering">
      <h2 className="text-section-title text-fg-neutral mb-2">{title}</h2>
      <p className="text-sm text-fg-neutral-muted">{text}</p>
    </Card>
  )
}

export function PrometheusClusterMetrics({ title, cpu, memory, disk, podCount, podCapacity = null, failures = {}, read }: Props) {
  const { t } = useTranslation()
  const dl = useDetailLabel()
  // a slot whose query failed says why, not that there is no data
  const missing = (what: string, ...names: string[]) => {
    const failed = names.map((n) => failures[n]).find(Boolean)
    return failed
      ? t('dashboard.prometheusNotAnswering', { defaultValue: 'Prometheus did not answer: {{reason}}', reason: failureText(failed) })
      : t('dashboard.metricMissing', { defaultValue: 'No {{what}} data from Prometheus.', what })
  }
  const notes = [
    ...(read?.warnings.slice(0, 2) ?? []),
    read && read.more > 0 ? t('dashboard.prometheusMore', { defaultValue: '{{n}} more series are not shown.', n: read.more, count: read.more }) : '',
  ].filter(Boolean)
  const said = [...Object.entries(failures).map(([name, e]) => `${name}: ${failureText(e)}`), ...notes]
  // numbers read before stay up when their queries fail now, so the card says it
  const partly = read?.partialFailure ? dl('Part of this could not be read from Prometheus: {{reason}}', { reason: failureText(read.partialFailure) }) : ''
  const pods = podsShown(podCount, podCapacity)
  return (
    <Card>
      {said.length > 0 && <SaidToChat title={title} notes={said} />}
      <div className="flex items-center gap-2 mb-4">
        <div className="h-2 w-2 rounded-full bg-fg-positive" />
        <h2 className="text-section-title text-fg-neutral">{title}</h2>
        <span className="text-xs text-fg-neutral-subtle">{t('dashboard.live', 'Live')}</span>
      </div>
      {[partly, ...notes].filter(Boolean).map((note) => <p key={note} className="mb-2 text-xs text-fg-neutral-muted" data-testid="prometheus-note">{note}</p>)}
      <div className="grid grid-cols-1 sm:grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-4">
        <Slot testId="cluster-metric-cpu" label="CPU" value={cpu} missing={missing('CPU', 'cpu')} />
        <Slot testId="cluster-metric-memory" label={t('dashboard.memory', 'Memory')} value={memory} missing={missing(t('dashboard.memory', 'Memory'), 'memory')} />
        <Slot testId="cluster-metric-disk" label={t('dashboard.disk', 'Root disk')} value={disk} missing={missing(t('dashboard.disk', 'Root disk'), 'disk')} />
        <Slot
          testId="cluster-metric-pods"
          label={t('dashboard.pods', 'Pods')}
          title={t('dashboard.podsSource', { defaultValue: "Pods on nodes and not finished, of the pods the nodes can take (allocatable). The cluster's Prometheus counts the first number (kube-state-metrics, each namespace/pod once). The Pods card above counts every pod from the Kubernetes API." })}
          value={pods?.percent ?? null}
          figure={pods?.text}
          missing={missing(t('dashboard.pods', 'Pods'), 'pod_count', 'pod_capacity')}
        />
      </div>
    </Card>
  )
}
