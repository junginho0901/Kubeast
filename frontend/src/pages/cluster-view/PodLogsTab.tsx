// Pod 상세 모달의 Logs 탭. SSE (EventSource) 로 logs streaming.
//
// 이전 WebSocket 구현엔 cancelled flag / currentWs / detachAndClose / FileReader
// binary path / 401 close-code 분기 등 retry-style race 코드가 ~80줄 있었음.
// SSE 는 browser EventSource 가 자동 reconnect 처리하므로:
//  - es.close() 한 줄로 cleanup 끝
//  - 401 / 일시적 끊김 / proxy idle 다 EventSource 가 자동 재시도
//  - backend 의 retry 도 정상 위치 defer 로 inotify watcher 누적 해결
//
// 이전 README 의 "여러 logs 왔다갔다 했더니 stuck" 회귀가 이 한 번의 전환으로
// 거의 모든 race 표면 제거.

import { useEffect, useRef, useState } from 'react'
import { Search, X, ChevronDown, CheckCircle, Download } from 'lucide-react'
import { api } from '@/services/api'
import { getCurrentClusterID } from '@/services/clusterRef'
import { SESSION_ENDED_EVENT } from '@/services/auth'
import { liveSessionEndText } from '@/utils/liveSessionEnd'
import { STREAM_LIMIT_EVENT, followLimitText } from '@/utils/serverShutdown'
import { LogFilesView, LogSourceToggle, type LogSource } from '@/components/LogFilesView'
import { LogSearchView } from '@/components/LogSearchView'
import { useLogSearchAvailable } from '@/hooks/useLogSearchAvailable'
import { useLogFilesAvailable } from '@/hooks/useLogFilesAvailable'
import { takeLogLine, type ShownLine } from './podLogLines'
import { failureText } from '@/utils/failureText'
import { useDismiss } from '@/hooks/useDismiss'
import { useResultFor } from '@/hooks/useResultFor'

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
  const [logs, setLogs] = useState<string>('')
  const [isStreamingLogs, setIsStreamingLogs] = useState(false)
  const [isContainerDropdownOpen, setIsContainerDropdownOpen] = useState(false)
  const [isTailLinesDropdownOpen, setIsTailLinesDropdownOpen] = useState(false)
  const [downloadTailLines, setDownloadTailLines] = useState<number>(1000)
  const [isDownloading, setIsDownloading] = useState(false)
  // why the last download of this container failed (none while it has not, or for another container)
  const [downloadFailed, setDownloadFailed] = useResultFor<string>([pod.namespace, pod.name, selectedContainer])
  const logFilesAvailable = useLogFilesAvailable(pod.namespace)
  const logSearchAvailable = useLogSearchAvailable()
  const [source, setSource] = useState<LogSource>('stdout')
  const showFiles = logFilesAvailable && source === 'files'
  const showSearch = logSearchAvailable && source === 'search'
  const sources: LogSource[] = ['stdout', ...(logFilesAvailable ? (['files'] as const) : []), ...(logSearchAvailable ? (['search'] as const) : [])]

  const logsEndRef = useRef<HTMLDivElement>(null)
  const containerDropdownRef = useRef<HTMLDivElement>(null)
  const tailLinesDropdownRef = useRef<HTMLDivElement>(null)
  // read through a ref: a language change must not reopen the stream
  const trRef = useRef(tr)
  useEffect(() => {
    trRef.current = tr
  })

  // 로그 스트리밍 (Server-Sent Events).
  //
  // 한 EventSource = 한 container 의 log stream. container/pod 가 바뀌면
  // close + 새 EventSource. EventSource 가 자동 reconnect 처리하므로
  // ws 시절의 cancelled flag / detachAndClose / FileReader 분기 다 제거.
  useEffect(() => {
    if (!selectedContainer || showFiles || showSearch) {
      setLogs('')
      setIsStreamingLogs(false)
      return
    }

    setIsStreamingLogs(true)
    setLogs('')

    // EventSource bypasses the axios cluster interceptor — inject ?cluster=
    // so logs stream from the selected cluster, not the server default.
    const clusterId = getCurrentClusterID()
    const url = `/api/v1/cluster/namespaces/${pod.namespace}/pods/${pod.name}` +
      `/logs/stream?container=${encodeURIComponent(selectedContainer)}&tail_lines=100` +
      (clusterId ? `&cluster=${encodeURIComponent(clusterId)}` : '')

    const es = new EventSource(url, { withCredentials: true })

    // Connected: a container that prints nothing shows "No logs" instead of
    // loading forever.
    es.onopen = () => setIsStreamingLogs(false)

    // The last line shown: after a reconnect the server goes on after it (Last-Event-ID), and one that starts over shows nothing twice.
    let last: ShownLine | null = null
    es.onmessage = (e) => {
      // SSE 한 메시지 = 로그 한 줄. backend bufio.Scanner 가 split.
      const next = takeLogLine(last, e.lastEventId, e.data)
      if (!next) return
      last = next
      setLogs((prev) => prev + e.data + '\n')
    }

    es.addEventListener('error', () => {
      // CLOSED 상태는 영구 실패 (e.g. 401, backend error 이벤트 후 close).
      // CONNECTING 상태는 browser 가 자동 재시도 중 — 우리가 할 일 없음.
      if (es.readyState === EventSource.CLOSED) {
        setIsStreamingLogs(false)
        // Refused before the first line: not "No logs".
        setLogs((prev) => prev || '» ' + trRef.current('clusterView.logs.streamError', 'An error occurred while streaming logs.') + '\n')
      }
    })

    // Reopening would be refused: the lines stay on screen and say why they stopped.
    es.addEventListener(SESSION_ENDED_EVENT, (e) => {
      es.close()
      setIsStreamingLogs(false)
      const reason = liveSessionEndText(trRef.current, (e as MessageEvent).data)
      setLogs((prev) => prev + '» ' + reason + '\n')
    })

    // Refused at the account's cap or the server's: nothing was opened, and reopening would be refused until another one ends.
    es.addEventListener(STREAM_LIMIT_EVENT, (e) => {
      es.close()
      setIsStreamingLogs(false)
      setLogs((prev) => prev + '» ' + followLimitText(trRef.current, (e as MessageEvent).data) + '\n')
    })

    // backend 가 startup 실패 시 보내는 named 'error' 이벤트
    es.addEventListener('error' as any, (e: any) => {
      if (e?.data) {
        console.warn('pod logs sse error frame', e.data)
      }
    })

    return () => {
      es.close()
      setIsStreamingLogs(false)
    }
  }, [pod, selectedContainer, showFiles, showSearch])

  // 자동 스크롤
  useEffect(() => {
    if (logsEndRef.current) {
      logsEndRef.current.scrollIntoView({ behavior: 'auto', block: 'end' })
    }
  }, [logs])

  // 컨테이너 드롭다운 외부 클릭
  useDismiss(isContainerDropdownOpen, containerDropdownRef, setIsContainerDropdownOpen)

  // 줄 수 드롭다운 외부 클릭
  useDismiss(isTailLinesDropdownOpen, tailLinesDropdownRef, setIsTailLinesDropdownOpen)

  const handleDownloadLogs = async () => {
    if (!selectedContainer) return
    setIsDownloading(true)
    setDownloadFailed(null)
    try {
      const downloadedLogs = await api.getPodLogs(
        pod.namespace,
        pod.name,
        selectedContainer,
        downloadTailLines,
      )
      const now = new Date()
      const year = now.getFullYear()
      const month = String(now.getMonth() + 1).padStart(2, '0')
      const day = String(now.getDate()).padStart(2, '0')
      const hours = String(now.getHours()).padStart(2, '0')
      const minutes = String(now.getMinutes()).padStart(2, '0')
      const seconds = String(now.getSeconds()).padStart(2, '0')
      const dateTime = `${year}${month}${day}-${hours}${minutes}${seconds}`

      const blob = new Blob([downloadedLogs], { type: 'text/plain' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${pod.name}-${selectedContainer}-logs-${dateTime}.txt`
      a.click()
      URL.revokeObjectURL(url)
    } catch (error) {
      console.error('Log download failed:', error)
      setDownloadFailed(failureText(error))
    } finally {
      setIsDownloading(false)
    }
  }

  // 컨테이너 선택 - 커스텀 드롭다운 (컨테이너 출력·로그 파일 공용)
  const containerPicker = (
        <div className={showFiles || showSearch ? 'relative min-w-0 w-full sm:w-[200px]' : 'flex-1 min-w-[160px] relative'} ref={containerDropdownRef}>
          <label className="block text-xs font-semibold text-slate-400 mb-1">
            {tr('clusterView.logs.containerLabel', 'Container')}
          </label>
          <button
            onClick={() => setIsContainerDropdownOpen(!isContainerDropdownOpen)}
            aria-expanded={isContainerDropdownOpen}
            className="w-full h-10 px-4 bg-slate-700 hover:bg-slate-600 text-ink rounded-lg border border-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 focus:border-primary-500 transition-colors flex items-center gap-2 justify-between"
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
            <div className="absolute top-full left-0 mt-2 w-full bg-slate-700 border border-slate-600 rounded-lg shadow-xl z-50 max-h-[300px] overflow-y-auto">
              {/* 컨테이너 드롭다운 검색창 */}
              <div className="p-2 border-b border-slate-600 sticky top-0 bg-slate-700">
                <div className="relative">
                  <Search className="absolute left-2 top-1/2 transform -translate-y-1/2 w-4 h-4 text-slate-400" />
                  <input
                    type="text"
                    placeholder={tr('clusterView.logs.containerSearchPlaceholder', 'Search containers...')}
                    value={containerSearchQuery}
                    onChange={(e) => onContainerSearchChange(e.target.value)}
                    onClick={(e) => e.stopPropagation()}
                    className="w-full h-8 pl-8 pr-8 bg-slate-600 text-ink rounded-lg text-sm border border-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 focus:border-primary-500 transition-colors"
                  />
                  {containerSearchQuery && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation()
                        onContainerSearchChange('')
                      }}
                      className="absolute right-2 top-1/2 transform -translate-y-1/2 p-0.5 hover:bg-slate-500 rounded-lg transition-colors"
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
                      className="w-full px-4 py-2.5 text-left text-sm text-ink hover:bg-slate-600 transition-colors flex items-center gap-2 first:rounded-t-lg last:rounded-b-lg"
                    >
                      {selectedContainer === container.name && (
                        <CheckCircle className="w-4 h-4 text-primary-400 shrink-0" />
                      )}
                      <span className={selectedContainer === container.name ? 'font-medium break-all' : 'break-all'}>
                        {container.name}
                      </span>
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
      <>
      {/* 컨테이너 선택 및 다운로드 - 고정 */}
      <div className="flex flex-wrap items-end gap-4 pb-4 shrink-0 border-b border-hairline">
        {containerPicker}

        {/* 다운로드 줄 수 선택 - 커스텀 드롭다운 */}
        <div className="relative" ref={tailLinesDropdownRef}>
          <label className="block text-xs font-semibold text-slate-400 mb-1">
            {tr('clusterView.logs.downloadLines', 'Log download lines')}
          </label>
          <button
            onClick={() => setIsTailLinesDropdownOpen(!isTailLinesDropdownOpen)}
            aria-expanded={isTailLinesDropdownOpen}
            className="h-10 px-4 bg-slate-700 hover:bg-slate-600 text-ink rounded-lg border border-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 focus:border-primary-500 transition-colors flex items-center gap-2 justify-between min-w-[150px]"
          >
            <span className="text-sm min-w-0 break-all font-medium">
              {tr('clusterView.logs.linesCount', '{{count}} lines', { count: downloadTailLines })}
            </span>
            <ChevronDown
              className={`w-4 h-4 text-slate-400 transition-transform motion-reduce:transition-none ${
                isTailLinesDropdownOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {isTailLinesDropdownOpen && (
            <div className="absolute top-full left-0 mt-2 w-full bg-slate-700 border border-slate-600 rounded-lg shadow-xl z-50">
              {[100, 500, 1000, 5000, 10000].map((lines) => (
                <button
                  key={lines}
                  onClick={() => {
                    setDownloadTailLines(lines)
                    setIsTailLinesDropdownOpen(false)
                  }}
                  className="w-full px-4 py-2.5 text-left text-sm text-ink hover:bg-slate-600 transition-colors flex items-center gap-2 first:rounded-t-lg last:rounded-b-lg"
                >
                  {downloadTailLines === lines && (
                    <CheckCircle className="w-4 h-4 text-primary-400 shrink-0" />
                  )}
                  <span className={downloadTailLines === lines ? 'font-medium break-all' : 'break-all'}>
                    {tr('clusterView.logs.linesCount', '{{count}} lines', { count: lines })}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* 다운로드 버튼 */}
        <div>
          <label className="block text-xs font-semibold text-slate-400 mb-1 invisible">
            {tr('clusterView.logs.download', 'Download')}
          </label>
          <button
            onClick={handleDownloadLogs}
            disabled={isDownloading}
            className="h-10 px-4 bg-primary-600 hover:bg-primary-700 disabled:bg-slate-600 disabled:cursor-not-allowed text-white rounded-lg border border-primary-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 focus:border-primary-400 transition-colors flex items-center gap-2"
          >
            <Download className="w-4 h-4" />
            {isDownloading
              ? tr('clusterView.logs.downloading', 'Downloading...')
              : tr('clusterView.logs.download', 'Download')}
          </button>
          {downloadFailed && (
            <span className="text-xs text-notice-text-failed break-words" role="alert" data-testid="pod-logs-download-error">{tr('clusterView.logs.downloadError', 'Logs not downloaded: {{reason}}', { reason: downloadFailed })}</span>
          )}
        </div>
      </div>

      {/* 로그 - 스크롤 가능 */}
      {/* in the Tab order, so the keys scroll it: the pod window's Tab cycle counts only controls and tabindex */}
      <div tabIndex={0} className="flex-1 bg-slate-900 rounded-lg p-4 mt-4 font-mono text-sm text-slate-300 overflow-x-auto overflow-y-auto focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-400">
        <pre className="whitespace-pre-wrap wrap-break-word">
          {logs
            ? logs
            : isStreamingLogs
              ? tr('clusterView.logs.loading', 'Loading logs...')
              : tr('clusterView.logs.empty', 'No logs available.')}
        </pre>
        <div ref={logsEndRef} />
      </div>
      </>
      )}
    </div>
  )
}
