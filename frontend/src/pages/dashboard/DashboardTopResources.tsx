// Dashboard "Top resources" cards — Top 5 pods + Top 3 nodes by CPU /
// memory usage. Driven by a single TopResources query that the parent
// passes down. The component handles its own loading / error /
// unavailable / empty states. Click → opens the resource detail
// drawer via ResourceDetailContext (used directly here so the parent
// doesn't have to thread `openDetail` through props).

import { useTranslation } from 'react-i18next'
import { Card } from '@/components/ui/Card'
import { AlertCircle } from '@/components/ui/icons'
import { ListItem } from '@/components/ui/ListItem'
import { ProgressBar } from '@/components/ui/ProgressBar'
import { ResultSection } from '@/components/ui/ResultSection'
import { Skeleton } from '@/components/ui/Skeleton'

import { TopResources } from '@/services/api'
import { RefusedMetrics } from '@/components/RefusedMetrics'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { failureText } from '@/utils/failureText'

interface Props {
  topResources: TopResources | undefined
  isLoading: boolean
  isError: boolean
  error?: unknown
  metricsUnavailable: boolean
}

export function DashboardTopResources({ topResources, isLoading, isError, error, metricsUnavailable }: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const { open: openDetail } = useResourceDetail()

  return (
    <div className="grid grid-cols-1 items-start gap-6 md:grid-cols-2">
      {/* Top 파드 */}
      <Card>
        <div className="flex flex-wrap items-baseline gap-2 mb-4">
          <h2 className="text-section-title text-fg-neutral">
            {tr('dashboard.topPods.title', 'Top 5 pods by resource usage')}
          </h2>
          {/* only while there is data to refresh — with no metrics it promised updates that never come */}
          {(topResources?.top_pods?.length ?? 0) > 0 && <p className="text-xs text-fg-neutral-muted">{tr('dashboard.autoRefresh', 'Auto refresh every 5 seconds')}</p>}
        </div>
        {isLoading && !topResources ? (
          // 초기 로딩: 스켈레톤 표시
          <div className="divide-y divide-stroke-neutral-subtle/60">
            {[...Array(5)].map((_, i) => (
              <div key={i} className="flex items-center gap-3 py-3">
                <Skeleton width={16} height={12} />
                <div className="flex flex-1 flex-col gap-2">
                  <Skeleton width="75%" height={16} />
                  <Skeleton width="33%" height={12} />
                </div>
                <Skeleton width={112} height={12} />
              </div>
            ))}
          </div>
        ) : metricsUnavailable ? (
          <ResultSection size="small" icon={<AlertCircle />} title={tr('dashboard.metrics.unavailable', 'Metrics server not available for this cluster.')} />
        ) : isError && !topResources?.top_pods ? (
          // 에러 상태: 이전 데이터가 없을 때만 에러 표시
          <ResultSection size="small"
            tone="critical"
            icon={<AlertCircle />}
            title={<span className="break-words" data-testid="top-resources-read-failed">{tr('common.readFailed', 'Could not read the list: {{reason}}', { reason: failureText(error) })}</span>}
          />
        ) : topResources?.top_pods && topResources.top_pods.length > 0 ? (
          // 데이터가 있을 때: 데이터 표시 (백그라운드 갱신 중에도 이전 데이터 유지)
          <div className="divide-y divide-stroke-neutral-subtle/60">
            {topResources.top_pods.map((pod, index) => (
              <ListItem
                key={`${pod.namespace}-${pod.name}`}
                onPress={() => openDetail({ kind: 'Pod', name: pod.name, namespace: pod.namespace })}
              >
                <div className="flex items-center gap-3">
                  <span className="w-5 shrink-0 text-sm text-fg-neutral-subtle tabular-nums">#{index + 1}</span>
                  <div className="flex-1 min-w-0">
                    <h3 className="font-medium text-fg-neutral truncate" title={pod.name}>
                      {pod.name}
                    </h3>
                    <p className="text-sm text-fg-neutral-muted">{pod.namespace}</p>
                  </div>
                </div>
                <div className="flex items-center justify-end gap-5 mt-1 text-sm">
                  <div className="flex items-center gap-1.5">
                    <span className="text-fg-neutral-muted">{tr('dashboard.cpu', 'CPU')}:</span>
                    <span className="text-fg-neutral font-mono">{pod.cpu}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-fg-neutral-muted">{tr('dashboard.memory', 'Memory')}:</span>
                    <span className="text-fg-neutral font-mono">{pod.memory}</span>
                  </div>
                </div>
              </ListItem>
            ))}
          </div>
        ) : topResources?.pod_metrics_refused ? (
          <RefusedMetrics path="/cluster/metrics/pods" reason={topResources.pod_metrics_error} testId="top-pods-refused" />
        ) : topResources?.pod_metrics_error ? (
          // 메트릭 수집 실패 (Node 메트릭은 있을 수 있음) — the server's pod_metrics_error, with its reason
          <ResultSection size="small"
            data-testid="top-pods-metrics-error"
            icon={<AlertCircle />}
            title={tr('dashboard.topPods.metricsError', 'Could not fetch pod metrics. Try again in a moment.')}
            description={
              <>
                <p className="break-words">{topResources.pod_metrics_error}</p>
                <p>{tr('dashboard.metricsServerHint', 'metrics-server is missing or not answering.')}</p>
              </>
            }
          />
        ) : (
          // 데이터가 없을 때
          <ResultSection size="small" title={tr('dashboard.topResources.empty', 'No resource usage data.')} />
        )}
      </Card>

      {/* Top Node */}
      <Card>
        <div className="flex flex-wrap items-baseline gap-2 mb-4">
          <h2 className="text-section-title text-fg-neutral">
            {tr('dashboard.topNodes.title', 'Top 3 nodes by resource usage')}
          </h2>
          {(topResources?.top_nodes?.length ?? 0) > 0 && <p className="text-xs text-fg-neutral-muted">{tr('dashboard.autoRefresh', 'Auto refresh every 5 seconds')}</p>}
        </div>
        {isLoading && !topResources ? (
          // 초기 로딩: 스켈레톤 표시
          <div className="space-y-4">
            {[...Array(3)].map((_, i) => (
              <div key={i} className="space-y-3 py-2">
                <div className="flex items-center gap-3">
                  <Skeleton width={16} height={12} />
                  <div className="flex flex-1 flex-col gap-2">
                    <Skeleton width="50%" height={16} />
                    <Skeleton width="33%" height={12} />
                  </div>
                </div>
                <div className="flex flex-col gap-2 pl-8">
                  <Skeleton height={8} radius="full" />
                  <Skeleton height={8} radius="full" />
                </div>
              </div>
            ))}
          </div>
        ) : metricsUnavailable ? (
          <ResultSection size="small" icon={<AlertCircle />} title={tr('dashboard.metrics.unavailable', 'Metrics server not available for this cluster.')} />
        ) : isError && !topResources?.top_nodes ? (
          // 에러 상태: 이전 데이터가 없을 때만 에러 표시
          <ResultSection size="small"
            tone="critical"
            icon={<AlertCircle />}
            title={<span className="break-words" data-testid="top-resources-read-failed">{tr('common.readFailed', 'Could not read the list: {{reason}}', { reason: failureText(error) })}</span>}
          />
        ) : topResources?.top_nodes && topResources.top_nodes.length > 0 ? (
          // 데이터가 있을 때: 데이터 표시 (백그라운드 갱신 중에도 이전 데이터 유지)
          <div className="space-y-4">
            {topResources.top_nodes.map((node, index) => {
              const cpuPercent = parseFloat(node.cpu_percent)
              const memoryPercent = parseFloat(node.memory_percent)

              return (
                <ListItem
                  key={node.name}
                  onPress={() => openDetail({ kind: 'Node', name: node.name })}
                >
                  <div className="space-y-3">
                  <div className="flex items-center gap-3">
                    <span className="w-5 shrink-0 text-sm text-fg-neutral-subtle tabular-nums">#{index + 1}</span>
                    <div className="flex-1 min-w-0">
                      <h3 className="font-medium text-fg-neutral truncate" title={node.name}>{node.name}</h3>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-fg-neutral-muted mt-1">
                        <span>{tr('dashboard.cpu', 'CPU')}: {node.cpu}</span>
                        <span>{tr('dashboard.memory', 'Memory')}: {node.memory}</span>
                      </div>
                    </div>
                  </div>

                  {/* CPU 사용량 막대 */}
                  <div className="space-y-1 pl-8">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-fg-neutral-muted">{tr('dashboard.cpu', 'CPU')}</span>
                      <span className={`font-medium tabular-nums ${cpuPercent >= 80 ? 'text-fg-critical' :
                          cpuPercent >= 60 ? 'text-fg-warning' :
                            'text-fg-neutral'
                        }`}>
                        {node.cpu_percent}
                      </span>
                    </div>
                    <ProgressBar
                      aria-label={`${node.name} ${tr('dashboard.cpu', 'CPU')}`}
                      value={cpuPercent}
                      tone={cpuPercent >= 80 ? 'critical' : cpuPercent >= 60 ? 'warning' : 'brand'}
                      className="h-2 w-full"
                    />
                  </div>

                  {/* Memory 사용량 막대 */}
                  <div className="space-y-1 pl-8">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-fg-neutral-muted">{tr('dashboard.memory', 'Memory')}</span>
                      <span className={`font-medium tabular-nums ${memoryPercent >= 80 ? 'text-fg-critical' :
                          memoryPercent >= 60 ? 'text-fg-warning' :
                            'text-fg-neutral'
                        }`}>
                        {node.memory_percent}
                      </span>
                    </div>
                    <ProgressBar
                      aria-label={`${node.name} ${tr('dashboard.memory', 'Memory')}`}
                      value={memoryPercent}
                      tone={memoryPercent >= 80 ? 'critical' : memoryPercent >= 60 ? 'warning' : 'brand'}
                      className="h-2 w-full"
                    />
                  </div>
                  </div>
                </ListItem>
              )
            })}
          </div>
        ) : topResources?.node_metrics_refused ? (
          <RefusedMetrics path="/cluster/metrics/nodes" reason={topResources.node_metrics_error} testId="top-nodes-refused" />
        ) : topResources?.node_metrics_error ? (
          // 메트릭 수집 실패 (파드 메트릭은 있을 수 있음) — the server's node_metrics_error, with its reason
          <ResultSection size="small"
            data-testid="top-nodes-metrics-error"
            icon={<AlertCircle />}
            title={tr('dashboard.topNodes.metricsError', 'Could not fetch node metrics. Try again in a moment.')}
            description={
              <>
                <p className="break-words">{topResources.node_metrics_error}</p>
                <p>{tr('dashboard.metricsServerHint', 'metrics-server is missing or not answering.')}</p>
              </>
            }
          />
        ) : (
          // 데이터가 없을 때
          <ResultSection size="small" title={tr('dashboard.topResources.empty', 'No resource usage data.')} />
        )}
      </Card>
    </div>
  )
}
