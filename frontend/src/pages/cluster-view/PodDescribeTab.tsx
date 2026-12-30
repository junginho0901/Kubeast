// Pod 상세 모달의 Describe 탭. ClusterView.tsx 에서 추출 (Phase 3.1.b).
//
// describeData (useQuery 결과) 의 모든 영역을 표시: 기본 정보 / 레이블 /
// 컨테이너 / Conditions / Events. 부모가 useQuery 로 fetch + 가시성 결정,
// 이 컴포넌트는 데이터가 있을 때 렌더링.

import { formatTime, utcTitle } from '@/utils/time'
import { Badge } from '@/components/ui/Badge'
import { Table, TableBody, TableHead, Th } from '@/components/ui/Table'

interface Props {
  data: any
  emptyValue: string
  tr: (key: string, fallback: string, options?: Record<string, any>) => string
}

export function PodDescribeTab({ data, emptyValue, tr }: Props) {
  const containerRows = (list: any[]) => (
    <div className="divide-y divide-stroke-neutral-subtle/70">
      {list.map((container: any, idx: number) => (
        <div key={idx} className="py-3">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <h4 className="text-subsection-title text-fg-neutral break-all">{container.name}</h4>
            <Badge tone={container.ready ? 'positive' : 'critical'}>
              {container.ready
                ? tr('clusterView.describe.containerReady', 'Ready')
                : tr('clusterView.describe.containerNotReady', 'Not ready')}
            </Badge>
          </div>
          <div className="space-y-2 text-sm">
            <div>
              <span className="text-fg-neutral-muted">{tr('clusterView.describe.containerImage', 'Image')}: </span>
              <span className="text-fg-neutral font-mono break-all">{container.image}</span>
            </div>
            <div>
              <span className="text-fg-neutral-muted">{tr('clusterView.describe.containerState', 'State')}: </span>
              <span className="text-fg-neutral">
                {container.state?.running
                  ? tr('clusterView.containers.state.running', 'Running')
                  : container.state?.waiting
                    ? tr('clusterView.describe.containerWaiting', 'Waiting ({{reason}})', {
                        reason: container.state.waiting.reason || tr('clusterView.containers.state.unknownReason', 'Unknown'),
                      })
                    : container.state?.terminated
                      ? tr('clusterView.describe.containerTerminated', 'Terminated ({{reason}})', {
                          reason: container.state.terminated.reason || tr('clusterView.containers.state.unknownReason', 'Unknown'),
                        })
                      : tr('clusterView.containers.state.unknown', 'Unknown')}
              </span>
            </div>
            <div>
              <span className="text-fg-neutral-muted">{tr('clusterView.describe.containerRestarts', 'Restart count')}: </span>
              <span className="text-fg-neutral">{container.restart_count ?? 0}</span>
            </div>
          </div>
        </div>
      ))}
    </div>
  )
  return (
    <div className="space-y-6">
      {/* 기본 정보 */}
      <div>
        <h3 className="text-section-title text-fg-neutral mb-3">
          {tr('clusterView.describe.basicInfo', 'Basic information')}
        </h3>
        <div className="grid grid-cols-2 gap-x-5 gap-y-3 text-sm">
          <div>
            <p className="text-xs text-fg-neutral-muted">{tr('clusterView.describe.name', 'Name')}</p>
            <p className="text-fg-neutral font-medium break-all">{data.name}</p>
          </div>
          <div>
            <p className="text-xs text-fg-neutral-muted">{tr('clusterView.describe.namespace', 'Namespace')}</p>
            <p className="text-fg-neutral font-medium break-all">{data.namespace}</p>
          </div>
          <div>
            <p className="text-xs text-fg-neutral-muted">{tr('clusterView.describe.node', 'Node')}</p>
            <p className="text-fg-neutral font-medium break-all">{data.node_name || emptyValue}</p>
          </div>
          <div>
            <p className="text-xs text-fg-neutral-muted">{tr('clusterView.describe.phase', 'Phase')}</p>
            <p className="text-fg-neutral font-medium">{data.phase}</p>
          </div>
          <div>
            <p className="text-xs text-fg-neutral-muted">{tr('clusterView.describe.createdAt', 'Created at')}</p>
            <p className="text-fg-neutral font-medium">
              <span title={utcTitle(data.created_at)}>{formatTime(data.created_at)}</span>
            </p>
          </div>
          {data.pod_ip && (
            <div>
              <p className="text-xs text-fg-neutral-muted">{tr('clusterView.describe.podIp', 'Pod IP')}</p>
              <p className="text-fg-neutral font-medium">{data.pod_ip}</p>
            </div>
          )}
        </div>
      </div>

      {/* 레이블: every section always shown — "None" without any */}
      <div>
        <h3 className="text-section-title text-fg-neutral mb-3">
          {tr('clusterView.describe.labels', 'Labels')}
        </h3>
        {data.labels && Object.keys(data.labels).length > 0 ? (
          <div className="py-1">
            <div className="space-y-2">
              {Object.entries(data.labels).map(([key, value]) => (
                <div key={key} className="flex items-start gap-2">
                  <span className="text-fg-neutral-muted font-mono text-sm break-all">{key}:</span>
                  <span className="text-fg-neutral font-mono text-sm break-all">{String(value)}</span>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <p className="text-fg-neutral-muted text-sm">{tr('common.none', 'None')}</p>
        )}
      </div>

      {/* 컨테이너 */}
      {data.init_containers && data.init_containers.length > 0 && (
        <div>
          <h3 className="text-section-title text-fg-neutral mb-3">
            {tr('clusterView.describe.initContainers', 'Init containers')}
          </h3>
          {containerRows(data.init_containers)}
        </div>
      )}
      <div>
        <h3 className="text-section-title text-fg-neutral mb-3">
          {tr('clusterView.describe.containers', 'Containers')}
        </h3>
        {data.containers && data.containers.length > 0 ? (
          containerRows(data.containers)
        ) : (
          <p className="text-fg-neutral-muted text-sm">{tr('common.none', 'None')}</p>
        )}
      </div>

      {/* Conditions */}
      <div>
        <h3 className="text-section-title text-fg-neutral mb-3">
          {tr('clusterView.describe.conditions', 'Conditions')}
        </h3>
        {data.conditions && data.conditions.length > 0 ? (
          <div className="overflow-x-auto">
            <Table>
              <TableHead>
                <tr>
                  <Th className="font-medium">{tr('clusterView.describe.conditionsType', 'Type')}</Th>
                  <Th className="font-medium">{tr('clusterView.describe.conditionsStatus', 'Status')}</Th>
                  <Th className="font-medium">{tr('clusterView.describe.conditionsLastTransition', 'Last transition')}</Th>
                </tr>
              </TableHead>
              <TableBody>
                {data.conditions.map((condition: any, idx: number) => (
                  <tr key={idx}>
                    <td className="px-4 py-2 text-sm text-fg-neutral">{condition.type}</td>
                    <td className="px-4 py-2 text-sm">
                      <Badge tone={condition.status === 'True' ? 'positive' : 'neutral'}>{condition.status}</Badge>
                    </td>
                    <td className="px-4 py-2 text-sm text-fg-neutral whitespace-nowrap" title={utcTitle(condition.last_transition_time)}>
                      {formatTime(condition.last_transition_time)}
                    </td>
                  </tr>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <p className="text-fg-neutral-muted text-sm">{tr('common.none', 'None')}</p>
        )}
      </div>

      {/* Events: always shown — "None" without events, and why when they could not be read */}
      <div>
        <h3 className="text-section-title text-fg-neutral mb-3">
          {tr('clusterView.describe.events', 'Events')}
        </h3>
        {Array.isArray(data.events) && data.events_error && (
          <p role="alert" className="text-fg-warning-contrast text-sm mb-2">
            {tr('clusterView.describe.eventsReadBefore', 'Could not read the events again: {{error}}. Showing the events read before.', { error: data.events_error })}
          </p>
        )}
        {!Array.isArray(data.events) ? (
          <p className="text-fg-critical text-sm">
            {data.events_error
              ? tr('clusterView.describe.eventsError', 'Could not load the events: {{error}}', { error: data.events_error })
              : tr('clusterView.describe.eventsUnread', 'Could not load the events.')}
          </p>
        ) : data.events.length === 0 ? (
          <p className="text-fg-neutral-muted text-sm">{tr('common.none', 'None')}</p>
        ) : (
          <div className="space-y-3 max-h-96 overflow-y-auto pr-2">
            {data.events.map((event: any, idx: number) => (
              <div key={idx} className="border-l-2 border-stroke-neutral-solid pl-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={event.type === 'Normal' ? 'neutral' : 'warning'}>{event.type}</Badge>
                      <span className="text-fg-neutral text-sm font-medium">{event.reason}</span>
                    </div>
                    <p className="text-fg-neutral text-sm mt-1 break-words">{event.message}</p>
                  </div>
                  <span className="text-fg-neutral-muted text-xs whitespace-nowrap ml-4" title={utcTitle(event.last_timestamp)}>
                    {formatTime(event.last_timestamp)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
