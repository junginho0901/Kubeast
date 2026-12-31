import { useContext, memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronUp, Download, Radio } from '@/components/ui/icons'
import { api } from '@/services/api'
import { ActionButton } from '@/components/ui/ActionButton'
import { Checkbox } from '@/components/ui/Checkbox'
import { Chip } from '@/components/ui/Chip'
import { LinkButton } from '@/components/ui/LinkButton'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ProgressCircle } from '@/components/ui/ProgressCircle'
import { SearchInput } from '@/components/ui/SearchInput'
import Select from '@/components/ui/Select'
import { failureText } from '@/utils/failureText'
import { prettyLine } from '@/utils/logLines/logLines'
import { stepMatch } from '@/utils/logLines/logLines'
import { useResultFor } from '@/hooks/useResultFor'
import { LINE_CHOICES, LOG_KEPT, SINCE_CHOICES, byLevel, matchesIn, rowText, shownPart, shownTail, LINE_SHOWN_CHARS, type LevelChoice, type LogRow } from './logRows'
import { useLogView, type LogMode } from './useLogView'
import { useStickyScroll } from './useStickyScroll'
import type { LogKeep, LogSettings } from './logKeep'
import { LOG_REQUEST_EVENT, LogScopeContext, type LogRequest, type LogScope } from './logRequest'
import type { PodLogRead } from './logLayer'
import { isImeKey } from '@/utils/ime'

interface Props {
  namespace: string
  /** One pod's log. */
  pod?: string
  /** Or the pods of a workload together (a followed log only). */
  workload?: { kind: string; name: string }
  container: string
  /** The container picker of the host, put first in the first row. */
  leading?: ReactNode
  size?: 'sm' | 'md'
  /** Nothing is read until the person presses Load logs (the drawers); else the view opens as it is shown. */
  manual?: boolean
  defaultMode: LogMode
  /** Told what the view shows, for the chat layer of the screen it is on. */
  onRead?: (read: PodLogRead) => void
  /** Listens to the diagnosis' "Logs" action (the Pod drawer's one view). */
  listenForRequests?: boolean
  onContainer?: (container: string) => void
  /** Puts this log in a Dock window, set as it is here. Without it there is no Pin button. */
  onPin?: (settings: LogSettings) => void
  /** A Dock window's cluster: the reads go to it, whichever is selected. */
  clusterId?: string
  /** A Dock window's kept lines and settings. */
  keep?: LogKeep
}

const SINCE_LABEL: Record<number, [string, string]> = {
  0: ['logs.since.all', 'All'],
  300: ['logs.since.5m', '5m'],
  900: ['logs.since.15m', '15m'],
  3600: ['logs.since.1h', '1h'],
  21600: ['logs.since.6h', '6h'],
  86400: ['logs.since.24h', '24h'],
}

/** The text of a line as shown: colour codes off, the stamp before it when times are shown, a JSON line written out. */
function lineText(r: LogRow, timestamps: boolean, json: boolean): string {
  const plain = rowText(r, timestamps)
  return json ? prettyLine(plain) : plain
}

interface LineProps {
  row: LogRow
  timestamps: boolean
  json: boolean
  tag: string | null
  current: boolean
  whole: boolean
  onWhole: (key: number) => void
  showWhole: string
}

// Every prop is a value or a function that stays the same between batches, so a line already drawn is not drawn again,
// and its text (a JSON line parsed and written out) is made once for as long as the row, timestamps and JSON hold.
const LogLine = memo(function LogLine({ row, timestamps, json, tag, current, whole, onWhole, showWhole }: LineProps) {
  const text = useMemo(() => lineText(row, timestamps, json), [row, timestamps, json])
  const long = text.length > LINE_SHOWN_CHARS
  return (
    <div data-row={row.key} className={current ? 'bg-bg-brand-solid/30 text-fg-neutral' : row.pod < 0 ? 'text-fg-neutral-subtle' : ''}>
      {tag && <span className="mr-2 select-none text-fg-neutral-subtle">{tag}</span>}
      {shownPart(text, whole)}
      {long && !whole && (
        <LinkButton onClick={() => onWhole(row.key)} className="ml-2">
          {showWhole}
        </LinkButton>
      )}
    </div>
  )
})

/** The part of a pod's name its siblings do not share, so a line's tag stays short. */
function shortName(name: string, all: string[]): string {
  if (all.length < 2) return name
  let n = 0
  while (all.every((p) => p[n] !== undefined && p[n] === all[0][n])) n++
  const cut = name.lastIndexOf('-', n)
  return cut > 0 ? name.slice(cut + 1) : name
}

/**
 * The console's one log view: a pod's followed or one-time log, or a workload's pods merged (Cluster View's Logs tab, the
 * Pod drawer, the workload drawer). Keeps the last 5,000 lines, stops following when the box is scrolled up and holds the
 * new lines apart, filters what it holds by level and text, and says what it could not read, which pod and why.
 */
export default function PodLogView({ namespace, pod, workload, container, leading, size = 'md', manual = false, defaultMode, onRead, listenForRequests = false, onContainer, onPin, clusterId, keep }: Props) {
  const { t } = useTranslation()
  const tr = (k: string, fb: string, o?: Record<string, unknown>) => t(k, { defaultValue: fb, ...o })
  const merged = !!workload
  // a Dock window drawn again is set as it was left
  const kept = keep?.view
  const [mode, setMode] = useState<LogMode>(kept?.mode ?? (merged ? 'follow' : defaultMode))
  const [previous, setPrevious] = useState(kept?.previous ?? false)
  const [lines, setLines] = useState(kept?.lines ?? 100)
  const [since, setSince] = useState(kept?.since ?? 0)
  const [level, setLevel] = useState<LevelChoice>(kept?.level ?? 'all')
  const [find, setFind] = useState(kept?.find ?? '')
  const [atKey, setAtKey] = useState<number | null>(null)
  const [stamps, setStamps] = useState(kept?.stamps ?? true)
  const [wrap, setWrap] = useState(kept?.wrap ?? true)
  const [json, setJson] = useState(kept?.json ?? false)
  const [started, setStarted] = useState(!manual)
  const [again, setAgain] = useState(kept?.again ?? 0)
  const [chosen, setChosen] = useState<string[]>(kept?.chosen ?? [])
  const [choosing, setChoosing] = useState(false)
  const [whole, setWhole] = useState<ReadonlySet<number>>(new Set())
  const [downloadLines, setDownloadLines] = useState(1000)
  const [downloading, setDownloading] = useState(false)
  const [downloadFailed, setDownloadFailed] = useResultFor<string>([namespace, pod, workload?.name, container])
  const [copyFailed, setCopyFailed] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  const effectiveMode: LogMode = merged ? 'follow' : previous ? 'once' : mode
  const view = useLogView({
    namespace,
    pod,
    workload,
    container,
    mode: effectiveMode,
    previous,
    tailLines: lines,
    sinceSeconds: since,
    pods: chosen,
    enabled: started && !!container,
    again,
    tr: (k, fb, o) => tr(k, fb, o),
    clusterId,
    keep,
  })

  useEffect(() => {
    if (keep) keep.view = { mode, previous, lines, since, level, find, stamps, wrap, json, chosen, again }
  }, [keep, mode, previous, lines, since, level, find, stamps, wrap, json, chosen, again])

  // a request of the diagnosis: this container, the one before its last restart where it says so
  const scope = useContext(LogScopeContext)
  useEffect(() => {
    if (!listenForRequests) return
    const on = (e: Event) => {
      const r = (e as CustomEvent<LogRequest & { scope?: LogScope }>).detail ?? {}
      if ((r.scope ?? 'drawer') !== scope) return
      if (r.container) onContainer?.(r.container)
      setPrevious(!!r.previous)
      setStarted(true)
      setAgain((n) => n + 1)
    }
    window.addEventListener(LOG_REQUEST_EVENT, on)
    return () => window.removeEventListener(LOG_REQUEST_EVENT, on)
  }, [listenForRequests, onContainer, scope])

  const held = view.store.rows
  const shown = useMemo(() => byLevel(held, level), [held, level])
  const matches = useMemo(() => matchesIn(shown, find), [shown, find])
  // the match the person is on is held by its row's key: its place in the list moves as lines come and go
  const atIndex = atKey === null ? -1 : shown.findIndex((r) => r.key === atKey)
  const current = atIndex >= 0 && matches.includes(atIndex) ? atIndex : null
  useEffect(() => {
    if (atKey === null) return
    box.current?.querySelector(`[data-row="${atKey}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [atKey])

  useStickyScroll(box, held, view)

  // a line of a merged log carries the pod that wrote it, by the name kept with the line
  const tagOf = useCallback((r: LogRow): string | null => (merged && r.pod >= 0 && r.name ? `[${shortName(r.name, view.podNames)}]` : null), [merged, view.podNames])
  // the one line a copy, a download and what the chat is told are made of: the pod's tag, then the line as shown
  const fullLine = (r: LogRow): string => `${tagOf(r) ? `${tagOf(r)} ` : ''}${lineText(r, stamps, json)}`

  const tail = useMemo(() => shownTail(shown, stamps, tagOf), [shown, stamps, tagOf])
  useEffect(() => {
    onRead?.({
      shown: started && shown.length > 0,
      data: tail,
      view: {
        mode: effectiveMode,
        paused: view.paused,
        container,
        previous,
        since,
        level,
        find,
        lines_kept: held.length,
        lines_dropped: view.store.dropped,
        ...(merged ? { pods: view.podNames } : {}),
      },
    })
  }, [onRead, started, shown.length, tail, effectiveMode, view.paused, container, previous, since, level, find, held.length, view.store.dropped, merged, view.podNames])

  const sm = size === 'sm'
  // on is solid neutral, off is outlined: the one filled accent button stays the screen's
  const toggle = (label: string, value: boolean, set: (v: boolean) => void, testId: string) => (
    <Chip size="medium" data-testid={testId} selected={value} onClick={() => set(!value)} className="whitespace-nowrap">
      {label}
    </Chip>
  )

  const copy = async () => {
    setCopyFailed(false)
    try {
      await navigator.clipboard.writeText(shown.filter((r) => r.pod >= 0).map(fullLine).join('\n'))
    } catch {
      setCopyFailed(true)
    }
  }

  const save = (text: string) => {
    const d = new Date()
    const p = (n: number) => String(n).padStart(2, '0')
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `${pod ?? workload?.name ?? 'logs'}-${container}-logs-${stamp}.txt`
    a.click()
    URL.revokeObjectURL(url)
  }
  const download = async () => {
    if (!container) return
    if (!pod) {
      save(shown.filter((r) => r.pod >= 0).map(fullLine).join('\n'))
      return
    }
    setDownloading(true)
    setDownloadFailed(null)
    try {
      const options = since || clusterId ? { ...(since ? { sinceSeconds: since } : {}), ...(clusterId ? { cluster: clusterId } : {}) } : undefined
      save(await api.getPodLogs(namespace, pod, container, downloadLines, previous, options))
    } catch (error) {
      setDownloadFailed(failureText(error))
    } finally {
      setDownloading(false)
    }
  }

  // going to a match stops the follow, as scrolling up does: the next batch would otherwise carry the box to its end
  const stepFind = (dir: 1 | -1) => {
    view.pause()
    const next = stepMatch(matches, current, dir)
    setAtKey(next === null ? null : shown[next].key)
  }
  const onWhole = useCallback((k: number) => setWhole((w) => new Set(w).add(k)), [])
  const showWholeText = tr('logs.showWhole', 'Show the whole line')
  // every pod that is not followed now, by its name: the ones that failed or were not joined, and the ones that ended
  const ends = Object.entries(view.podEnds)
  // a pod listed twice (it came back under its name) is one pod, and one whose log is being opened again is still followed
  const podNames = [...new Set(view.podNames)]
  const following = Math.max(0, podNames.length - ends.filter(([, e]) => e.state !== 'retry').length)
  // a followed log that ended, or could not be read, is opened again from here: nothing else would, the browser leaves a
  // stream the server closed with a word closed. So is one that waits for its pods with none to read
  const noneLeft = merged && view.phase === 'open' && podNames.length > 0 && following === 0
  const followOver = effectiveMode === 'follow' && started && (noneLeft || view.phase === 'ended' || view.phase === 'failed' || view.phase === 'refused')
  const reopen = () => {
    // a refused choice would be refused again: that stream starts over with the server's choice. A failed one keeps the
    // choice (the server leaves out a pod that is gone), and one that ended keeps the chosen pods that are still there
    if (merged && view.phase !== 'failed') setChosen((c) => (view.phase === 'refused' ? [] : c.filter((n) => view.allPods.includes(n))))
    setStarted(true)
    setAgain((n) => n + 1)
  }

  // said under the loading mark, or under the lines kept from before
  const unopened = view.phase === 'reading' && view.waiting
    ? tr('logs.unopened', 'The log has not opened yet. Over HTTP/1.1 a browser keeps only six connections to one address: if other logs are open here or in other tabs, close or minimize one.')
    : null
  let body: ReactNode = null
  if (!started) body = tr('logs.notLoaded', 'Press Load logs to read the log.')
  else if (view.phase === 'reading' && held.length === 0) body = <LoadingSection size={24} label={tr('clusterView.logs.loading', 'Loading logs…')} />
  else if (view.reason && held.length === 0) body = null
  else if (view.phase === 'failed' && held.length === 0) body = null
  else if (view.phase === 'refused') body = null
  // a stream the server did not open (too many followed logs) or ended with the sign-in read nothing: no word on the log
  else if (view.stopped && held.length === 0) body = null
  else if (held.length === 0) body = tr('clusterView.logs.empty', 'No logs available.')
  else if (shown.length === 0) body = tr('logs.noMatch', 'No line here matches. {{hidden}} lines are hidden by the level filter.', { hidden: held.length.toLocaleString(), count: held.length })

  // a reason is told whatever the phase: a stream that could not start (a container waiting, an image not pulled) stays
  // "open" for the browser, and "No logs" would say it is only quiet
  const reasonText = view.reason
    ? view.phase === 'refused'
      ? tr('logs.podsRefused', 'Could not read the pods of this workload: {{reason}}', { reason: view.reason })
      : tr('common.logsReadFailed', 'Could not read the logs: {{reason}}', { reason: view.reason })
    : null

  return (
    <div className={sm ? 'min-w-0 space-y-2' : 'flex min-h-0 min-w-0 flex-col h-full gap-3'} data-testid="pod-log-view">
      <div className="flex flex-wrap items-end gap-2">
        {leading}
        {!merged && (
          <div className="flex items-center gap-2">
            <Chip
              size="medium"
              data-testid="log-follow"
              selected={effectiveMode === 'follow'}
              disabled={previous}
              onClick={() => (followOver ? reopen() : setMode('follow'))}
              className="whitespace-nowrap"
              prefixIcon={<Radio className={`${sm ? 'w-3 h-3' : 'w-4 h-4'} ${effectiveMode === 'follow' && view.phase === 'open' ? 'animate-pulse motion-reduce:animate-none' : ''}`} />}
            >
              {tr('logs.follow', 'Follow')}
            </Chip>
            <Chip size="medium" data-testid="log-once" selected={effectiveMode === 'once'} onClick={() => setMode('once')} className="whitespace-nowrap">
              {tr('logs.once', 'Once')}
            </Chip>
          </div>
        )}
        <Select
          size="small"
          className="min-w-[7rem]"
          testId="pod-logs-lines"
          ariaLabel={tr('logs.linesName', 'Lines')}
          value={String(lines)}
          onChange={(v) => setLines(Number(v))}
          options={LINE_CHOICES.map((n) => ({ value: String(n), label: tr('clusterView.logs.linesCount', '{{count}} lines', { count: n }) }))}
        />
        <Select
          size="small"
          className="min-w-24"
          testId="pod-logs-since"
          ariaLabel={tr('logs.sinceName', 'Time range')}
          value={String(since)}
          onChange={(v) => setSince(Number(v))}
          options={SINCE_CHOICES.map((s) => ({ value: String(s), label: tr(SINCE_LABEL[s][0], SINCE_LABEL[s][1]) }))}
        />
        {!merged && (
          <Checkbox className="h-9" data-testid="log-previous" checked={previous} onCheckedChange={setPrevious} label={tr('logs.previous', 'Previous container')} />
        )}
        {(manual || effectiveMode === 'once' || followOver) && (
          <ActionButton size="small" data-testid="log-load" onClick={reopen} prefixIcon={view.phase === 'reading' ? <ProgressCircle size={14} /> : <Download className="w-3 h-3" />}>
            {followOver ? tr('logs.followAgain', 'Follow again') : started ? tr('logs.refresh', 'Refresh') : tr('logs.load', 'Load logs')}
          </ActionButton>
        )}
        {onPin && !!container && (
          <ActionButton size="small" data-testid="log-pin" onClick={() => onPin({ mode: 'follow', previous, lines, since, level, find, stamps, wrap, json, chosen, again: 0 })}>
            {tr('dock.pin', 'Pin to Dock')}
          </ActionButton>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <SearchInput
          size="small"
          data-testid="log-find"
          value={find}
          placeholder={tr('logs.find', 'Find')}
          aria-label={tr('logs.find', 'Find')}
          onValueChange={(v) => {
            setFind(v)
            setAtKey(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isImeKey(e)) stepFind(e.shiftKey ? -1 : 1)
          }}
          className="w-44"
        />
        <ActionButton size="small" aria-label={tr('logs.previousMatch', 'Previous match')} disabled={matches.length === 0} onClick={() => stepFind(-1)} className="w-9 px-0">
          <ChevronUp className="w-3 h-3" />
        </ActionButton>
        <ActionButton size="small" aria-label={tr('logs.nextMatch', 'Next match')} disabled={matches.length === 0} onClick={() => stepFind(1)} className="w-9 px-0">
          <ChevronDown className="w-3 h-3" />
        </ActionButton>
        {find.trim() !== '' && (
          <span data-testid="log-match-count" className="flex h-9 items-center text-xs text-fg-neutral-muted">
            {matches.length === 0 ? tr('logs.noMatches', 'No match') : tr('logs.matchOf', '{{n}} of {{total}}', { n: current === null ? 0 : matches.indexOf(current) + 1, total: matches.length })}
          </span>
        )}
        <Select
          size="small"
          className="min-w-28"
          testId="pod-logs-level"
          ariaLabel={tr('logs.levelName', 'Level')}
          value={level}
          onChange={(v) => setLevel(v as LevelChoice)}
          options={[
            { value: 'all', label: tr('logs.level.all', 'All') },
            { value: 'warn', label: tr('logs.level.warn', 'Warnings') },
            { value: 'error', label: tr('logs.level.error', 'Errors') },
          ]}
        />
        {toggle(tr('logs.timestamps', 'Timestamps'), stamps, setStamps, 'log-timestamps')}
        {toggle(tr('logs.wrap', 'Wrap'), wrap, setWrap, 'log-wrap')}
        {toggle(tr('logs.json', 'JSON'), json, setJson, 'log-json')}
        <ActionButton size="small" data-testid="log-copy" disabled={shown.length === 0} onClick={() => void copy()}>
          {tr('logs.copy', 'Copy')}
        </ActionButton>
        <ActionButton size="small" data-testid="log-clear" disabled={held.length === 0} onClick={view.clear}>
          {tr('logs.clear', 'Clear')}
        </ActionButton>
        {pod && (
          <Select
            size="small"
            className="min-w-28"
            testId="pod-logs-download-lines"
            ariaLabel={tr('logs.downloadLinesName', 'Download lines')}
            value={String(downloadLines)}
            onChange={(v) => setDownloadLines(Number(v))}
            options={[100, 500, 1000, 5000, 10000].map((n) => ({ value: String(n), label: tr('clusterView.logs.linesCount', '{{count}} lines', { count: n }) }))}
          />
        )}
        <ActionButton
          size="small"
          data-testid="log-download"
          loading={downloading}
          disabled={!container || downloading || (!pod && shown.length === 0)}
          onClick={() => void download()}
          prefixIcon={<Download className={sm ? 'w-3 h-3' : 'w-4 h-4'} />}
        >
          {tr('clusterView.logs.download', 'Download')}
        </ActionButton>
        {downloadFailed && (
          <span className="text-xs text-fg-critical break-words" role="alert" data-testid="pod-logs-download-error">
            {tr('clusterView.logs.downloadError', 'Logs not downloaded: {{reason}}', { reason: downloadFailed })}
          </span>
        )}
        {copyFailed && (
          <span className="text-xs text-fg-critical" role="alert">
            {tr('logs.copyFailed', 'The browser did not allow copying.')}
          </span>
        )}
      </div>

      {merged && view.total > 0 && (
        <div className="space-y-1 text-xs text-fg-neutral-muted" data-testid="log-pods">
          {view.total > following && (
            <p>
              {tr('logs.podsCut', 'Following {{shown}} of {{total}} pods. Choose which ones.', { shown: following, total: view.total })}{' '}
              <LinkButton onClick={() => setChoosing((c) => !c)}>
                {tr('logs.choosePods', 'Choose pods')}
              </LinkButton>
            </p>
          )}
          {view.total <= following && view.allPods.length > 1 && (
            <LinkButton onClick={() => setChoosing((c) => !c)}>
              {tr('logs.choosePods', 'Choose pods')}
            </LinkButton>
          )}
          {choosing && (
            <ul className="max-h-40 overflow-auto rounded-xl border border-stroke-neutral-muted p-2" data-testid="log-pod-choice">
              {view.allPods.map((n) => {
                // a chosen pod that is gone is not sent again
                const base = (chosen.length > 0 ? chosen : podNames).filter((x) => view.allPods.includes(x))
                const picked = base.includes(n)
                return (
                  <li key={n}>
                    <Checkbox
                      checked={picked}
                      // the last pod stays: with none chosen the server would follow its own choice, all of them
                      disabled={(!picked && base.length >= 10) || (picked && base.length <= 1)}
                      onCheckedChange={(on) => setChosen(on ? [...base, n] : base.filter((x) => x !== n))}
                      label={<span className="break-all">{n}</span>}
                    />
                  </li>
                )
              })}
            </ul>
          )}
          {podNames.length > 1 && <p>{tr('logs.order', 'Lines of several pods come in the order they arrive.')}</p>}
        </div>
      )}

      {view.store.dropped > 0 && (
        <p className="text-xs text-fg-neutral-subtle" data-testid="log-dropped">
          {tr('logs.dropped', 'Only the last {{kept}} lines are kept here. {{dropped}} earlier lines were dropped.', { kept: LOG_KEPT.toLocaleString(), dropped: view.store.dropped.toLocaleString() })}
        </p>
      )}
      {ends.map(([podName, e]) =>
        e.state === 'ended' ? (
          <p key={podName} className="text-xs text-fg-neutral-muted break-words" data-testid="log-pod-ended">
            {view.looking.includes(podName)
              ? tr('logs.podEndedLooking', 'Pod {{pod}} ended. Its next run is looked for, for up to 6 minutes.', { pod: podName })
              : tr('logs.podEnded', 'Pod {{pod}} ended: its log writes no more.', { pod: podName })}
          </p>
        ) : e.state === 'retry' ? (
          <p key={podName} role="status" className="text-xs text-fg-neutral-subtle break-words" data-testid="log-pod-retry">
            {tr('logs.podRetry', 'The log of pod {{pod}} cannot be opened for now and is tried again, for up to 6 minutes: {{reason}}', { pod: podName, reason: e.reason })}
          </p>
        ) : (
          <p key={podName} role="alert" className="text-xs text-fg-critical break-words" data-testid="log-pod-problem">
            {e.state === 'limit'
              ? tr('logs.podLimit', 'Pod {{pod}} is not followed: {{reason}}', { pod: podName, reason: e.reason })
              : tr('logs.podFailed', 'Pod {{pod}} stopped: {{reason}}', { pod: podName, reason: e.reason })}
            {view.looking.includes(podName) && ` ${tr('logs.podLooking', 'It is looked for again, for up to 6 minutes.')}`}
          </p>
        ),
      )}
      {view.note && (
        <p className="text-xs text-fg-neutral-muted break-words" data-testid="log-ended">
          {view.note}
        </p>
      )}
      {view.stopped && (
        <p role="alert" className="text-xs text-fg-critical break-words" data-testid="log-stopped">
          {view.stopped}
        </p>
      )}
      {view.paused && (
        <div>
          <ActionButton variant="brandSolid" size={sm ? 'xsmall' : 'small'} data-testid="log-resume" onClick={() => { view.resume(); if (box.current) box.current.scrollTop = box.current.scrollHeight }}>
            {tr('logs.resume', 'Resume (+{{count}} lines)', { count: view.store.pending.length })}
          </ActionButton>
        </div>
      )}

      {reasonText && (
        <p role="alert" data-testid="pod-logs-error" className="text-xs text-fg-critical break-words">
          {reasonText}
        </p>
      )}
      {unopened && (
        <p role="status" data-testid="log-unopened" className="text-xs text-fg-neutral-muted break-words">
          {unopened}
        </p>
      )}
      {/* in the Tab order, so the keys scroll it: a window's or drawer's Tab cycle counts only controls and tabindex */}
      <div
        ref={box}
        tabIndex={0}
        data-testid="pod-log-box"
        // a Dock window is 320px high: its log keeps some height, and the window scrolls
        className={`${sm ? 'max-h-[400px] p-3 text-xs' : `flex-1 ${keep ? 'min-h-[8rem]' : 'min-h-0'} p-4 text-sm`} bg-bg-layer-basement border border-stroke-neutral-muted rounded-xl font-mono text-fg-neutral overflow-auto focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-stroke-focus-ring ${wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'}`}
      >
        {body && <div>{body}</div>}
        {shown.map((r) => (
          <LogLine
            key={r.key}
            row={r}
            timestamps={stamps}
            json={json}
            tag={tagOf(r)}
            current={atKey === r.key && current !== null}
            whole={whole.has(r.key)}
            onWhole={onWhole}
            showWhole={showWholeText}
          />
        ))}
      </div>
    </div>
  )
}
