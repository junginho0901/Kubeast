// Pod 상세 모달의 Summary (default) 탭. ClusterView.tsx 에서 추출 (Phase 3.1.b).
//
// 다른 탭이 모두 inactive (showLogs/Manifest/Describe/Rbac/Exec 다 false) 일 때
// 기본 표시되는 정보 (Kind / State / Node / Created at + container 목록 + Health).
// 컨테이너 검색 입력은 사용자 모달 안에서만 의미가 있어 부모가 state 관리.

import { CheckCircle, XCircle } from '@/components/ui/icons'
import { getPodHealth, getHealthIcon } from './podHealth'
import type { PodDetail } from './types'
import { formatTime, utcTitle } from '@/utils/time'
import { ResultSection } from '@/components/ui/ResultSection'
import { SearchInput } from '@/components/ui/SearchInput'
import { Badge } from '@/components/ui/Badge'

interface Props {
  pod: PodDetail
  containerSearchQuery: string
  onContainerSearchChange: (q: string) => void
  emptyValue: string
  tr: (key: string, fallback: string, options?: Record<string, any>) => string
}

export function PodSummaryTab({
  pod,
  containerSearchQuery,
  onContainerSearchChange,
  emptyValue,
  tr,
}: Props) {
  const health = getPodHealth(pod)
  // init containers first, as they run: one that fails is why the app containers wait
  const inits = (pod.init_containers ?? []).map((c) => ({ ...c, init: true }))
  const containers = [...inits, ...(pod.containers || []).map((c) => ({ ...c, init: false }))]
  const filteredContainers = containers.filter((container) => {
    if (!containerSearchQuery.trim()) return true
    const query = containerSearchQuery.toLowerCase()
    return (
      container.name.toLowerCase().includes(query) ||
      (container.image && container.image.toLowerCase().includes(query))
    )
  })

  return (
    <div className="space-y-6">
      {/* 기본 정보 */}
      <div className="grid grid-cols-2 gap-x-5 gap-y-3 text-sm">
        <div>
          <p className="text-xs text-fg-neutral-muted">{tr('clusterView.summary.kind', 'Kind')}</p>
          <p className="text-fg-neutral font-medium">{tr('clusterView.summary.kindPod', 'Pod')}</p>
        </div>
        <div>
          <p className="text-xs text-fg-neutral-muted">{tr('clusterView.summary.state', 'State')}</p>
          <p className="text-fg-neutral font-medium">{health.reason}</p>
        </div>
        <div>
          <p className="text-xs text-fg-neutral-muted">{tr('clusterView.summary.node', 'Node')}</p>
          <p className="text-fg-neutral font-medium break-all">{pod.node || emptyValue}</p>
        </div>
        <div>
          <p className="text-xs text-fg-neutral-muted">{tr('clusterView.summary.createdAt', 'Created at')}</p>
          <p className="text-fg-neutral font-medium">
            {pod.created_at ? <span title={utcTitle(pod.created_at)}>{formatTime(pod.created_at)}</span> : emptyValue}
          </p>
        </div>
      </div>

      {/* 컨테이너 상태 */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-section-title text-fg-neutral">
            {tr('clusterView.containers.title', 'Container state')}
          </h3>
        </div>
        {/* 컨테이너 검색창 */}
        {containers.length > 0 && (
          <SearchInput
            aria-label={tr('clusterView.containers.searchPlaceholder', 'Search containers…')}
            placeholder={tr('clusterView.containers.searchPlaceholder', 'Search containers…')}
            value={containerSearchQuery}
            onValueChange={onContainerSearchChange}
            className="mb-3 w-full"
          />
        )}
        <div className="divide-y divide-stroke-neutral-subtle/70">
          {filteredContainers.length > 0 ? (
            filteredContainers.map((container) => {
              // state 객체에서 상태 추출
              let stateText = tr('clusterView.containers.state.unknown', 'Unknown')
              let stateColor = 'text-fg-neutral-muted'

              if (container.state && typeof container.state === 'object') {
                const state = container.state as any
                if (state.running) {
                  stateText = tr('clusterView.containers.state.running', 'Running')
                  stateColor = 'text-fg-positive'
                } else if (state.waiting) {
                  stateText = tr('clusterView.containers.state.waiting', 'Waiting: {{reason}}', {
                    reason: state.waiting.reason || tr('clusterView.containers.state.unknownReason', 'Unknown'),
                  })
                  stateColor = 'text-fg-warning'
                } else if (state.terminated) {
                  stateText = tr('clusterView.containers.state.terminated', 'Terminated: {{reason}} (exit code: {{code}})', {
                    reason: state.terminated.reason || tr('clusterView.containers.state.unknownReason', 'Unknown'),
                    code: state.terminated.exit_code ?? emptyValue,
                  })
                  // an init container that ran to its end is what it is for
                  stateColor = container.init && state.terminated.exit_code === 0 ? 'text-fg-neutral-muted' : 'text-fg-critical'
                }
              }

              return (
                <div key={container.name} className="py-3">
                  <div className="flex flex-wrap items-start justify-between gap-2 mb-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {container.ready ? (
                        <CheckCircle className="w-5 h-5 shrink-0 text-fg-positive" />
                      ) : (
                        <XCircle className="w-5 h-5 shrink-0 text-fg-critical" />
                      )}
                      <span className="text-sm font-medium text-fg-neutral break-all">{container.name}</span>
                      {container.init && <Badge>{tr('clusterView.containers.initLabel', 'Init container')}</Badge>}
                    </div>
                    <span className={`text-sm break-words ${stateColor}`}>{stateText}</span>
                  </div>
                  <p className="text-sm text-fg-neutral-muted truncate" title={container.image}>
                    {tr('clusterView.containers.imageLabel', 'Image')}: {container.image}
                  </p>
                  {(container.restart_count ?? 0) > 0 && (
                    <p className="text-sm text-fg-warning mt-1">
                      {tr('clusterView.containers.restartsLabel', 'Restarts')}: {container.restart_count}
                    </p>
                  )}
                </div>
              )
            })
          ) : (
            <ResultSection size="small"
              title={containerSearchQuery
                ? tr('common.noSearchResults', 'No results found.')
                : tr('clusterView.containers.none', 'No containers.')}
            />
          )}
        </div>
      </div>

      {/* Health */}
      <div>
        <h3 className="text-section-title text-fg-neutral mb-3">
          {tr('clusterView.health.title', 'Health')}
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          {getHealthIcon(health.level, health.reason)}
          <span className="text-fg-neutral font-medium">{health.reason}</span>
        </div>
      </div>
    </div>
  )
}
