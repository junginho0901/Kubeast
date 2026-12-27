// Pod 상세 모달의 Logs 탭. 로그 보기는 공용 부품 PodLogView (components/logs) 가 맡는다:
// SSE (EventSource) 로 따라가거나 한 번 읽고, 최근 5,000줄만 두며, 위로 올리면 멈춘다.
// 이 탭은 컨테이너 고르기와 로그 출처(stdout · 파일 · 로그 저장소) 고르기만 가진다.

import { useMemo, useRef, useState } from 'react'
import { useAIContext } from '@/hooks/useAIContext'
import { podLogTail, type PodLogRead } from '@/components/resource-detail/podLogTail'
import { Check } from '@/components/ui/icons'
import { LogFilesView, LogSourceToggle, type LogSource } from '@/components/LogFilesView'
import { LogSearchView } from '@/components/LogSearchView'
import PodLogView from '@/components/logs/PodLogView'
import { useDock } from '@/components/dock/DockContext'
import { useCluster } from '@/contexts/ClusterContext'
import { useLogSearchAvailable } from '@/hooks/useLogSearchAvailable'
import { useLogFilesAvailable } from '@/hooks/useLogFilesAvailable'
import { Fieldset } from '@/components/ui/Field'
import { FieldButton } from '@/components/ui/FieldButton'
import { ListItem } from '@/components/ui/ListItem'
import Popover from '@/components/ui/Popover'
import { ResultSection } from '@/components/ui/ResultSection'
import { SearchInput } from '@/components/ui/SearchInput'

interface PodLike {
  name: string
  namespace: string
  containers: Array<{ name: string }>
  init_containers?: Array<{ name: string }>
}

interface Props {
  pod: PodLike
  selectedContainer: string
  onSelectContainer: (name: string) => void
  containerSearchQuery: string
  onContainerSearchChange: (q: string) => void
  tr: (key: string, fallback: string, options?: Record<string, any>) => string
  /** The log went to a Dock window: the Pod window closes, since the Dock lies behind it. */
  onPinned?: () => void
}

export function PodLogsTab({
  pod,
  selectedContainer,
  onSelectContainer,
  containerSearchQuery,
  onContainerSearchChange,
  tr,
  onPinned,
}: Props) {
  const { openLogs } = useDock()
  const { currentCluster } = useCluster()
  const [isContainerDropdownOpen, setIsContainerDropdownOpen] = useState(false)
  const logFilesAvailable = useLogFilesAvailable(pod.namespace)
  const logSearchAvailable = useLogSearchAvailable()
  const [source, setSource] = useState<LogSource>('stdout')
  const showFiles = logFilesAvailable && source === 'files'
  const showSearch = logSearchAvailable && source === 'search'
  const sources: LogSource[] = ['stdout', ...(logFilesAvailable ? (['files'] as const) : []), ...(logSearchAvailable ? (['search'] as const) : [])]

  const containerButtonRef = useRef<HTMLButtonElement>(null)

  // the chat is told how the log is set and its last 1,500 characters, once lines are shown (as the drawers' views do)
  const [read, setRead] = useState<PodLogRead>({ shown: false, data: undefined })
  const layer = useMemo(
    () => (read.shown && read.view ? { source: 'PodLogsTab', part: true, summary: `${pod.name} logs (${selectedContainer})`, data: { pod: `${pod.namespace}/${pod.name}`, ...podLogTail(read) } } : null),
    [read, pod.name, pod.namespace, selectedContainer],
  )
  useAIContext(layer, [layer])

  // 컨테이너 선택 (컨테이너 출력·로그 파일 공용): 검색 칸이 있는 팝오버
  const query = containerSearchQuery.trim() ? containerSearchQuery.toLowerCase() : ''
  const containers = [...(pod.init_containers ?? []).map((c) => ({ name: c.name, init: true })), ...(pod.containers ?? []).map((c) => ({ name: c.name, init: false }))]
  const shownContainers = containers.filter((container) => !query || container.name.toLowerCase().includes(query))
  const searchLabel = tr('clusterView.logs.containerSearchPlaceholder', 'Search containers…')
  const containerPicker = (
    <Fieldset label={tr('clusterView.logs.containerLabel', 'Container')} className={showFiles || showSearch ? 'w-full sm:w-[200px]' : 'flex-1 min-w-[160px]'}>
      <FieldButton
        ref={containerButtonRef}
        open={isContainerDropdownOpen}
        onClick={() => setIsContainerDropdownOpen(!isContainerDropdownOpen)}
        title={selectedContainer}
        value={selectedContainer}
        placeholder={tr('clusterView.logs.selectContainer', 'Select container')}
      />
      {isContainerDropdownOpen && (
        <Popover aria-label={tr('clusterView.logs.containerLabel', 'Container')} anchorRef={containerButtonRef} onClose={() => setIsContainerDropdownOpen(false)} className="w-64">
          <SearchInput size="small" aria-label={searchLabel} placeholder={searchLabel} value={containerSearchQuery} onValueChange={onContainerSearchChange} className="mb-2 w-full" />
          {shownContainers.length > 0 ? (
            shownContainers.map((container) => (
              <ListItem
                key={container.name}
                selected={selectedContainer === container.name}
                suffix={selectedContainer === container.name ? <Check className="h-4 w-4 text-fg-brand" /> : undefined}
                onPress={() => {
                  onSelectContainer(container.name)
                  setIsContainerDropdownOpen(false)
                }}
              >
                <span className="break-all">{container.name}</span>
                {container.init && <span className="ml-2 text-xs text-fg-neutral-muted">{tr('clusterView.containers.initLabel', 'Init container')}</span>}
              </ListItem>
            ))
          ) : (
            <ResultSection size="small" title={containerSearchQuery ? tr('common.noSearchResults', 'No results found.') : tr('clusterView.logs.noContainers', 'No containers.')} />
          )}
        </Popover>
      )}
    </Fieldset>
  )

  return (
    <div className="flex flex-col h-full">
      {sources.length > 1 && (
        <div className="pb-3 shrink-0">
          <LogSourceToggle value={source} onChange={setSource} sources={sources} />
        </div>
      )}
      {showSearch ? (
        <div className="flex-1 min-h-0">
          <LogSearchView
            namespace={pod.namespace}
            pod={pod.name}
            container={selectedContainer}
            leading={containerPicker}
          />
        </div>
      ) : showFiles ? (
        <div className="flex-1 min-h-0">
          <LogFilesView
            namespace={pod.namespace}
            pod={pod.name}
            container={selectedContainer}
            leading={containerPicker}
          />
        </div>
      ) : (
        <div className="flex-1 min-h-0">
          <PodLogView
            namespace={pod.namespace}
            pod={pod.name}
            container={selectedContainer}
            leading={containerPicker}
            defaultMode="follow"
            onRead={setRead}
            onPin={(settings) => {
              if (openLogs(currentCluster, { namespace: pod.namespace, pod: pod.name, container: selectedContainer }, settings)) onPinned?.()
            }}
          />
        </div>
      )}
    </div>
  )
}
