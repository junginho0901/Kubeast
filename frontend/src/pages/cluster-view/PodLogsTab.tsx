// Pod 상세 모달의 Logs 탭. 로그 보기는 공용 부품 PodLogView (components/logs) 가 맡는다:
// SSE (EventSource) 로 따라가거나 한 번 읽고, 최근 5,000줄만 두며, 위로 올리면 멈춘다.
// 이 탭은 컨테이너 고르기와 로그 출처(stdout · 파일 · 로그 저장소) 고르기만 가진다.

import { useMemo, useRef, useState } from 'react'
import { useAIContext } from '@/hooks/useAIContext'
import { podLogTail, type PodLogRead } from '@/components/resource-detail/podLogTail'
import { Search, X, ChevronDown, Check } from 'lucide-react'
import { LogFilesView, LogSourceToggle, type LogSource } from '@/components/LogFilesView'
import { LogSearchView } from '@/components/LogSearchView'
import PodLogView from '@/components/logs/PodLogView'
import { useLogSearchAvailable } from '@/hooks/useLogSearchAvailable'
import { useLogFilesAvailable } from '@/hooks/useLogFilesAvailable'
import { useDismiss } from '@/hooks/useDismiss'

interface PodLike {
  name: string
  namespace: string
  containers: Array<{ name: string }>
}

interface Props {
  pod: PodLike
  selectedContainer: string
  onSelectContainer: (name: string) => void
  containerSearchQuery: string
  onContainerSearchChange: (q: string) => void
  tr: (key: string, fallback: string, options?: Record<string, any>) => string
}

export function PodLogsTab({
  pod,
  selectedContainer,
  onSelectContainer,
  containerSearchQuery,
  onContainerSearchChange,
  tr,
}: Props) {
  const [isContainerDropdownOpen, setIsContainerDropdownOpen] = useState(false)
  const logFilesAvailable = useLogFilesAvailable(pod.namespace)
  const logSearchAvailable = useLogSearchAvailable()
  const [source, setSource] = useState<LogSource>('stdout')
  const showFiles = logFilesAvailable && source === 'files'
  const showSearch = logSearchAvailable && source === 'search'
  const sources: LogSource[] = ['stdout', ...(logFilesAvailable ? (['files'] as const) : []), ...(logSearchAvailable ? (['search'] as const) : [])]

  const containerDropdownRef = useRef<HTMLDivElement>(null)

  // the chat is told how the log is set and its last 1,500 characters, once lines are shown (as the drawers' views do)
  const [read, setRead] = useState<PodLogRead>({ shown: false, data: undefined })
  const layer = useMemo(
    () => (read.shown && read.view ? { source: 'PodLogsTab', part: true, summary: `${pod.name} logs (${selectedContainer})`, data: { pod: `${pod.namespace}/${pod.name}`, ...podLogTail(read) } } : null),
    [read, pod.name, pod.namespace, selectedContainer],
  )
  useAIContext(layer, [layer])

  // 컨테이너 드롭다운 외부 클릭
  useDismiss(isContainerDropdownOpen, containerDropdownRef, setIsContainerDropdownOpen)

  // 컨테이너 선택 - 커스텀 드롭다운 (컨테이너 출력·로그 파일 공용)
  const containerPicker = (
        <div className={showFiles || showSearch ? 'relative min-w-0 w-full sm:w-[200px]' : 'flex-1 min-w-[160px] relative'} ref={containerDropdownRef}>
          <label className="block text-xs font-semibold text-slate-400 mb-1">
            {tr('clusterView.logs.containerLabel', 'Container')}
          </label>
          <button
            onClick={() => setIsContainerDropdownOpen(!isContainerDropdownOpen)}
            aria-expanded={isContainerDropdownOpen}
            className="field w-full flex items-center gap-2 justify-between"
          >
            <span className="text-sm min-w-0 truncate font-medium" title={selectedContainer}>
              {selectedContainer || tr('clusterView.logs.selectContainer', 'Select container')}
            </span>
            <ChevronDown
              className={`w-4 h-4 text-slate-400 transition-transform motion-reduce:transition-none ${
                isContainerDropdownOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {isContainerDropdownOpen && (
            <div className="menu absolute top-full left-0 mt-2 w-full z-50 max-h-[300px] overflow-y-auto">
              {/* 컨테이너 드롭다운 검색창 */}
              <div className="p-2 border-b border-hairline sticky top-0 bg-slate-800">
                <div className="relative">
                  <Search className="absolute left-2 top-1/2 transform -translate-y-1/2 w-4 h-4 text-slate-400" />
                  <input
                    type="text"
                    placeholder={tr('clusterView.logs.containerSearchPlaceholder', 'Search containers...')}
                    value={containerSearchQuery}
                    onChange={(e) => onContainerSearchChange(e.target.value)}
                    onClick={(e) => e.stopPropagation()}
                    className="field w-full pl-8 pr-8 h-8"
                  />
                  {containerSearchQuery && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation()
                        onContainerSearchChange('')
                      }}
                      className="btn-icon absolute right-2 top-1/2 -translate-y-1/2 h-7 w-7"
                      aria-label={tr('common.clearSearch', 'Clear the search')}
                    >
                      <X className="w-3 h-3 text-slate-400" />
                    </button>
                  )}
                </div>
              </div>
              {pod.containers &&
              pod.containers.filter((container) => {
                if (!containerSearchQuery.trim()) return true
                const query = containerSearchQuery.toLowerCase()
                return container.name.toLowerCase().includes(query)
              }).length > 0 ? (
                pod.containers
                  .filter((container) => {
                    if (!containerSearchQuery.trim()) return true
                    const query = containerSearchQuery.toLowerCase()
                    return container.name.toLowerCase().includes(query)
                  })
                  .map((container) => (
                    <button
                      key={container.name}
                      onClick={() => {
                        onSelectContainer(container.name)
                        setIsContainerDropdownOpen(false)
                      }}
                      className="menu-item"
                    >
                      <span className={selectedContainer === container.name ? 'font-bold break-all' : 'font-normal break-all'}>
                        {container.name}
                      </span>
                      {selectedContainer === container.name && <Check className="ml-auto h-4 w-4 shrink-0 text-primary-400" />}
                    </button>
                  ))
              ) : (
                <div className="p-4 text-center text-sm text-slate-400">
                  {containerSearchQuery
                    ? tr('common.noSearchResults', 'No results found.')
                    : tr('clusterView.logs.noContainers', 'No containers')}
                </div>
              )}
            </div>
          )}
        </div>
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
          />
        </div>
      )}
    </div>
  )
}
