// Log files inside a container (chart features.logFiles), shared by the
// cluster view's Logs tab and the Pod drawer. The server runs a fixed ls/tail
// through pods/exec; this lists the files, reads the last lines, or follows
// one file over Server-Sent Events.

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useStickyScroll } from '@/components/logs/useStickyScroll'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { RefreshCw, Radio } from 'lucide-react'
import CustomDropdown from '@/components/CustomDropdown'
import { api } from '@/services/api'
import { getCurrentClusterID } from '@/services/clusterRef'
import { liveSessionEndText } from '@/utils/liveSessionEnd'
import { SERVER_SHUTDOWN_EVENT, followLimitText } from '@/utils/serverShutdown'
import { followLogFile } from './logFileFollow'
import { useCluster } from '@/contexts/ClusterContext'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { useResultFor } from '@/hooks/useResultFor'

const LINE_OPTIONS = [100, 500, 1000, 2000]
// Following keeps this many lines on screen; older ones scroll away.
const FOLLOW_KEEP_LINES = 5000

export type LogSource = 'stdout' | 'files' | 'search'

export function LogSourceToggle({
  value,
  onChange,
  size = 'md',
  sources = ['stdout', 'files'],
}: {
  value: LogSource
  onChange: (v: LogSource) => void
  size?: 'sm' | 'md'
  sources?: LogSource[]
}) {
  const { t } = useTranslation()
  const item = size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-3 py-1.5 text-sm'
  const labels: Record<LogSource, string> = {
    stdout: t('clusterView.logFiles.sourceStdout', 'Container output'),
    files: t('clusterView.logFiles.sourceFiles', 'Log files'),
    search: t('clusterView.logSearch.source', 'Search history'),
  }
  const options = sources.map((v) => ({ v, label: labels[v] }))
  return (
    <div
      role="group"
      aria-label={t('clusterView.logFiles.sourceLabel', 'Log source')}
      className="inline-flex max-w-full flex-wrap gap-1 rounded-lg border border-control bg-slate-900 p-1"
    >
      {options.map((o) => (
        <button
          key={o.v}
          type="button"
          data-testid={`log-source-${o.v}`}
          aria-pressed={value === o.v}
          onClick={() => onChange(o.v)}
          className={`${item} rounded-lg whitespace-nowrap focus-visible:outline-2 focus-visible:outline-primary-400 transition-colors ${
            value === o.v ? 'bg-primary-600 text-white' : 'text-slate-400 hover:text-ink hover:bg-slate-800'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

function keepLastLines(text: string): string {
  let count = 0
  for (let i = text.length - 1; i >= 0; i--) {
    if (text.charCodeAt(i) === 10 && ++count > FOLLOW_KEEP_LINES) return text.slice(i + 1)
  }
  return text
}

interface Props {
  namespace: string
  pod: string
  container: string
  size?: 'sm' | 'md'
  // Rendered first in the controls row (the container picker).
  leading?: ReactNode
}

export function LogFilesView({ namespace, pod, container, size = 'md', leading }: Props) {
  const { t } = useTranslation()
  const { currentCluster } = useCluster()
  const { data: features } = useClusterFeatures()
  const maxLines = features?.logFiles?.maxLines || 2000
  const lineOptions = LINE_OPTIONS.filter((n) => n <= maxLines)
  if (lineOptions.length === 0) lineOptions.push(maxLines)

  const [path, setPath] = useState('')
  const [lines, setLines] = useState(lineOptions[0])
  const [follow, setFollow] = useState(false)
  const [streamText, setStreamText] = useState('')
  // why following stopped, said only for the file it followed (another container, pod or file has no such line)
  const [streamNote, setStreamNote] = useResultFor<string>([currentCluster, namespace, pod, container, path])
  const [reconnecting, setReconnecting] = useState(false)
  const outputRef = useRef<HTMLDivElement>(null)

  const errorText = (err: any): string => {
    const reason: string | undefined = err?.response?.data?.reason
    const detail: string = err?.response?.data?.detail || err?.message || ''
    if (reason && reason !== 'failed' && reason !== 'lines') {
      return t(`clusterView.logFiles.errors.${reason}`, detail)
    }
    return t('clusterView.logFiles.errors.generic', 'Could not read the file: {{detail}}', { detail })
  }

  const list = useQuery({
    queryKey: ['log-files', currentCluster, namespace, pod, container],
    queryFn: () => api.listLogFiles(namespace, pod, container),
    enabled: !!container,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const files = list.data?.files ?? []

  // Keep the chosen file while it is still listed; otherwise take the first.
  useEffect(() => {
    const listed = list.data?.files ?? []
    if (listed.length === 0) {
      setPath('')
      setFollow(false)
    } else if (!listed.some((f) => f.path === path)) {
      setPath(listed[0].path)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.data])

  // Every read is an audited exec: no refetch on focus or remount, only on a
  // change of file or line count, or the Refresh button.
  const content = useQuery({
    queryKey: ['log-file-content', currentCluster, namespace, pod, container, path, lines],
    queryFn: () => api.getLogFileContent(namespace, pod, container, path, lines),
    enabled: !!container && !!path && !follow,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  })

  useEffect(() => {
    if (!follow || !path || !container) return
    setStreamText('')
    setStreamNote(null)
    setReconnecting(false)
    // EventSource bypasses the axios cluster interceptor — add ?cluster=.
    const clusterId = getCurrentClusterID()
    const url =
      `/api/v1/cluster/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(pod)}/logfiles/stream` +
      `?container=${encodeURIComponent(container)}&path=${encodeURIComponent(path)}&lines=${lines}` +
      (clusterId ? `&cluster=${encodeURIComponent(clusterId)}` : '')
    const es = new EventSource(url, { withCredentials: true })
    // A dropped connection reconnects and goes on after the last line shown (logFileFollow). After a stop the
    // content view re-reads the file, which also shows why it failed.
    followLogFile(es, {
      line: (text) => setStreamText((prev) => keepLastLines(prev + text + '\n')),
      notice: (text) => setStreamText((prev) => keepLastLines(prev + '» ' + text + '\n')),
      reconnecting: setReconnecting,
      stopped: (why) => {
        setFollow(false)
        if (why.kind === 'end') setStreamNote(t('clusterView.logFiles.streamEnded', 'Following stopped.'))
        else if (why.kind === 'session') setStreamNote(liveSessionEndText(t, why.code))
        else if (why.kind === 'limit') setStreamNote(followLimitText(t, why.reason))
        else {
          const reason = why.reason || t('clusterView.logs.streamError', 'An error occurred while streaming logs.')
          setStreamNote(t('clusterView.logFiles.streamFailed', 'Following stopped: {{reason}}', { reason }))
        }
      },
    })
    // The server was replaced (the drain's event): the browser connects again after its retry time and goes on after
    // the last line shown, as for any dropped connection.
    es.addEventListener(SERVER_SHUTDOWN_EVENT, () => setReconnecting(true))
    return () => {
      es.close()
      setReconnecting(false)
    }
  }, [follow, path, lines, container, namespace, pod, currentCluster, t, setStreamNote])

  // The newest lines are at the end, kept in view only while the box is at its end: scrolling up stops it, and it goes on
  // when the box is at its end again (a box the person has moved is never pulled down by each line).
  const [paused, setPaused] = useState(false)
  const pause = useCallback(() => setPaused(true), [])
  const resume = useCallback(() => setPaused(false), [])
  useStickyScroll(outputRef, `${streamText.length}:${follow}:${content.data?.content?.length ?? 0}`, { paused, pause, resume })

  const sm = size === 'sm'
  const buttonSize = sm ? 'h-8 px-3 text-xs' : 'h-10 px-4 text-sm'
  const labelFor = (text: string) => (sm ? undefined : text)

  let body: string
  if (list.isLoading) body = t('clusterView.logFiles.loadingList', 'Loading files...')
  else if (list.isError) body = errorText(list.error)
  else if (files.length === 0)
    body = t('clusterView.logFiles.noFiles', 'No files at the configured paths: {{patterns}}', {
      patterns: (list.data?.patterns ?? []).join(', '),
    })
  else if (follow) body = streamText || t('clusterView.logFiles.waiting', 'Waiting for new lines...')
  else if (content.isFetching) body = t('clusterView.logFiles.loadingContent', 'Reading file...')
  else if (content.isError) body = errorText(content.error)
  else body = content.data?.content || t('clusterView.logFiles.emptyFile', 'The file is empty.')

  return (
    <div className={sm ? 'min-w-0 space-y-2' : 'flex min-h-0 min-w-0 flex-col h-full'}>
      <div className={sm ? 'flex flex-wrap items-center gap-2' : 'flex flex-wrap items-end gap-4 pb-4 shrink-0 border-b border-slate-700'}>
        {leading}
        <CustomDropdown
          size={sm ? 'sm' : 'md'}
          className={sm ? 'w-56' : 'w-[320px] max-w-full'}
          label={labelFor(t('clusterView.logFiles.fileLabel', 'File'))}
          testId="logfile-select"
          value={path}
          onChange={(v) => setPath(v)}
          disabled={files.length === 0}
          placeholder="—"
          options={files.map((f) => ({ value: f.path, label: f.path }))}
        />
        <CustomDropdown
          size={sm ? 'sm' : 'md'}
          className={sm ? 'w-28' : 'min-w-[130px]'}
          label={labelFor(t('clusterView.logFiles.linesLabel', 'Lines'))}
          testId="logfile-lines"
          value={String(lines)}
          onChange={(v) => setLines(Number(v))}
          options={lineOptions.map((n) => ({
            value: String(n),
            label: t('clusterView.logs.linesCount', '{{count}} lines', { count: n }),
          }))}
        />
        <div>
          {!sm && <span className="block text-xs font-semibold text-slate-400 mb-1 invisible">.</span>}
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="logfile-follow"
              aria-pressed={follow}
              disabled={!path}
              onClick={() => {
                setStreamNote(null)
                setFollow((f) => !f)
              }}
              className={`${buttonSize} rounded-lg border whitespace-nowrap flex items-center gap-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                follow
                  ? 'bg-primary-600 border-primary-500 text-white hover:bg-primary-700'
                  : 'bg-slate-800 border-control text-ink hover:bg-slate-700'
              }`}
            >
              <Radio className={`${sm ? 'w-3 h-3' : 'w-4 h-4'} ${follow ? 'animate-pulse motion-reduce:animate-none' : ''}`} />
              {t('clusterView.logFiles.follow', 'Follow')}
            </button>
            <button
              type="button"
              data-testid="logfile-refresh"
              disabled={!path || follow || content.isFetching}
              onClick={() => {
                setStreamNote(null)
                void list.refetch()
                void content.refetch()
              }}
              className={`${buttonSize} rounded-lg border border-control bg-slate-800 text-ink hover:bg-slate-700 whitespace-nowrap flex items-center gap-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 transition-colors disabled:opacity-50 disabled:cursor-not-allowed`}
            >
              <RefreshCw className={`${sm ? 'w-3 h-3' : 'w-4 h-4'} ${content.isFetching ? 'animate-spin' : ''}`} />
              {t('clusterView.logFiles.refresh', 'Refresh')}
            </button>
          </div>
        </div>
      </div>
      <p className={`text-xs text-slate-500 ${sm ? '' : 'mt-3'}`}>
        {t('clusterView.logFiles.notice', 'File contents are shown as they are, without masking. Each read is recorded in the audit log.')}
        {!follow && content.data?.truncated ? ` ${t('clusterView.logFiles.truncated', 'The output is large; only its end is shown.')}` : ''}
        {streamNote ? ` ${streamNote}` : ''}
        {follow && reconnecting ? (
          <span data-testid="logfile-reconnecting" className="text-notice-text-reconnecting">{` ${t('clusterView.logFiles.reconnecting', 'The connection dropped; reconnecting and going on after the last line shown...')}`}</span>
        ) : null}
      </p>
      <div
        ref={outputRef}
        data-testid="logfile-output"
        // in the Tab order, so the keys scroll it inside a drawer or window, whose Tab cycle counts only controls and tabindex
        tabIndex={0}
        className={`${
          sm
            ? 'bg-slate-900 border border-hairline rounded-lg p-3 font-mono text-xs text-slate-300 max-h-[400px] overflow-auto'
            : 'flex-1 min-h-0 bg-slate-900 border border-hairline rounded-lg p-4 mt-3 font-mono text-sm text-slate-300 overflow-x-auto overflow-y-auto'
        } focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-400`}
      >
        <pre className={sm ? 'whitespace-pre-wrap break-all' : 'whitespace-pre-wrap wrap-break-word'}>{body}</pre>
      </div>
    </div>
  )
}
