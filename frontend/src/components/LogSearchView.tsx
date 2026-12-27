// Log store search (chart features.logSearch), shared by the Pod drawer, the cluster view's
// Logs tab and the workload drawers. Lines stay searchable after their pod is gone. Every
// search is one audited read of the store, so it runs when the view opens and on Search /
// Load older, never while typing.

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Search, History, Waypoints } from '@/components/ui/icons'
import { ActionButton } from '@/components/ui/ActionButton'
import { LinkButton } from '@/components/ui/LinkButton'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { SearchInput } from '@/components/ui/SearchInput'
import Select from '@/components/ui/Select'
import { Textarea } from '@/components/ui/TextField'
import { ToggleButton } from '@/components/ui/ToggleButton'
import { api } from '@/services/api'
import type { LogSearchLine } from '@/services/api/types'
import { useCluster } from '@/contexts/ClusterContext'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { formatBytes, highlightParts, keepsLines, logSearchRead, rangeOptions, filtersNothing } from '@/utils/logSearch'
import { useLocation } from 'react-router-dom'
import { moduleOn, traceStoreEnabledFor, traceTemplates } from '@/utils/features'
import { useTraceReadsServed } from '@/hooks/useTraceReadsServed'
import { consoleLineTraceId, withTraceId } from '@/utils/signalLinks'
import { fillTraceTemplate } from '@/utils/traceLinks'
import { absoluteTitle, formatTime } from '@/utils/time'

interface Props {
  namespace: string
  // One pod, or the pods a workload's controller makes.
  pod?: string
  workload?: { kind: string; name: string }
  container?: string
  size?: 'sm' | 'md'
  // Rendered first in the controls row (the container picker).
  leading?: ReactNode
}

interface Submitted {
  q: string
  regex: boolean
  ignoreCase: boolean
  start: string
  end: string
  // the range picked when it was searched: the picker may have moved since
  minutes: number
  // LogQL written by hand (features.logSearch.logql): the server adds the scope matchers.
  logql?: string
  // what it reads (logSearchRead): the lines on screen stay only for the same read
  read: string
}

export function LogSearchView({ namespace, pod, workload, container, size = 'md', leading }: Props) {
  const { t } = useTranslation()
  const { currentCluster } = useCluster()
  const { data: features } = useClusterFeatures()
  const logqlAllowed = !!features?.logSearch?.logql
  const vl = features?.logSearch?.backend === 'victorialogs'
  const maxMinutes = features?.logSearch?.maxRangeMinutes || 1440
  const location = useLocation()
  const traceUrl = traceTemplates(features)?.traceUrl
  // With the dashboards module on and a trace store on this cluster, a line's trace opens in Kubeast's trace view
  // (?trace=, over this screen, the cluster selected in the console); off, the configured trace backend as before.
  const traceHref = (l: LogSearchLine) =>
    l.traceId ? fillTraceTemplate(traceUrl, { traceId: l.traceId, cluster: currentCluster, namespace: l.namespace, pod: l.pod, container: l.container, service: l.service }) : null
  // a grant the pool does not read traces for keeps the configured backend's link
  const traceReadsServed = useTraceReadsServed(moduleOn(features, 'dashboards') && traceStoreEnabledFor(features, currentCluster))
  const kubeastTraceId = (l: LogSearchLine) => consoleLineTraceId(features, currentCluster, l.traceId, traceReadsServed)
  const ranges = rangeOptions(maxMinutes)
  const defaultRange = ranges.includes(features?.logSearch?.defaultRangeMinutes ?? 60) ? (features?.logSearch?.defaultRangeMinutes ?? 60) : ranges[0]

  const [text, setText] = useState('')
  const [regex, setRegex] = useState(false)
  const [ignoreCase, setIgnoreCase] = useState(true)
  const [minutes, setMinutes] = useState(defaultRange)
  const [submitted, setSubmitted] = useState<Submitted | null>(null)
  const [lines, setLines] = useState<LogSearchLine[]>([])
  const [truncated, setTruncated] = useState(false)
  const [oldest, setOldest] = useState<string | undefined>()
  const [bytes, setBytes] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [logql, setLogql] = useState(false)
  const [query, setQuery] = useState('{}')
  const [effective, setEffective] = useState<string | undefined>()
  // what the store said about the reads on screen: lines may be missing
  const [warnings, setWarnings] = useState<string[]>([])
  const seq = useRef(0)
  // the read the lines on screen answer
  const linesRead = useRef<string | null>(null)

  const errorText = useCallback(
    (err: any): string => {
      const status: number | undefined = err?.response?.status
      const detail: string = err?.response?.data?.detail || err?.message || ''
      if (status === 400) return t('clusterView.logSearch.errors.rejected', 'Rejected: {{detail}}', { detail })
      if (status === 429) return t('clusterView.logSearch.errors.tooMany', 'Too many searches in a minute. Try again shortly.')
      if (status === 403) return t('clusterView.logSearch.errors.forbidden', 'Not allowed: {{detail}}', { detail })
      if (status === 504) return t('clusterView.logSearch.errors.timeout', 'The log store did not answer in time. Narrow the range or the filters.')
      return t('clusterView.logSearch.errors.generic', 'Search failed: {{detail}}', { detail })
    },
    [t],
  )

  const run = useCallback(
    async (s: Submitted, older: string | undefined) => {
      const mine = ++seq.current
      setBusy(true)
      setError(null)
      if (!keepsLines(linesRead.current, s.read, older !== undefined)) {
        linesRead.current = null
        setLines([])
        setTruncated(false)
        setOldest(undefined)
        setBytes(0)
        setEffective(undefined)
        setWarnings([])
      }
      try {
        const res =
          s.logql !== undefined
            ? await api.queryLogQL({ namespace, q: s.logql, start: s.start, end: older ?? s.end })
            : await api.searchLogs({
                namespace,
                pod,
                container: container || undefined,
                workload_kind: workload?.kind,
                workload_name: workload?.name,
                q: s.q || undefined,
                match: s.regex ? 'regex' : 'contains',
                ignore_case: s.ignoreCase,
                start: s.start,
                end: older ?? s.end,
              })
        if (mine !== seq.current) return
        linesRead.current = s.read
        setEffective(res.effectiveQuery)
        setWarnings((prev) => [...new Set([...(older ? prev : []), ...(res.warnings ?? [])])].slice(0, 5))
        setLines((prev) => (older ? [...prev, ...res.lines] : res.lines))
        setTruncated(res.truncated)
        setOldest(res.oldest)
        setBytes((prev) => (older ? prev + res.bytes : res.bytes))
      } catch (err) {
        if (mine === seq.current) setError(errorText(err))
      } finally {
        if (mine === seq.current) setBusy(false)
      }
    },
    [namespace, pod, container, workload?.kind, workload?.name, errorText],
  )

  const search = useCallback(() => {
    const end = new Date()
    const filter = { q: logql ? '' : text.trim(), regex, ignoreCase, minutes, logql: logql ? query.trim() : undefined }
    const s: Submitted = {
      q: filter.q,
      regex,
      ignoreCase,
      minutes,
      start: new Date(end.getTime() - minutes * 60_000).toISOString(),
      end: end.toISOString(),
      logql: filter.logql,
      read: logSearchRead({ cluster: currentCluster, namespace, pod, container, kind: workload?.kind, name: workload?.name }, filter),
    }
    setSubmitted(s)
    void run(s, undefined)
  }, [text, regex, ignoreCase, minutes, logql, query, run, currentCluster, namespace, pod, container, workload?.kind, workload?.name])

  // Opening the view, or a different pod / container / workload, searches once.
  useEffect(() => {
    search()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentCluster, namespace, pod, container, workload?.kind, workload?.name])

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    search()
  }

  const sm = size === 'sm'
  const buttonSize = sm ? 'xsmall' : 'small'
  const showPod = !pod
  const showContainer = !container
  const rangeLabel = (m: number) =>
    m < 60 ? t('clusterView.logSearch.minutes', '{{count}} min', { count: m }) : t('clusterView.logSearch.hours', '{{count}} h', { count: m / 60 })

  return (
    <div className={sm ? 'min-w-0 space-y-2' : 'flex min-h-0 min-w-0 flex-col h-full'} data-testid="logsearch-view">
      <form
        onSubmit={onSubmit}
        className={sm ? 'flex flex-wrap items-center gap-2' : 'flex flex-wrap items-end gap-4 pb-4 shrink-0 border-b border-stroke-neutral-subtle'}
      >
        {leading}
        {logql ? (
          <Textarea
            mono
            data-testid="logsearch-logql-query"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            maxLength={4096}
            rows={sm ? 2 : 3}
            spellCheck={false}
            placeholder={vl ? t('clusterView.logSearch.logsqlPlaceholder', 'timeout') : t('clusterView.logSearch.logqlPlaceholder', '{} |= "timeout" | json')}
            aria-label={vl ? t('clusterView.logSearch.logsqlLabel', 'LogsQL query') : t('clusterView.logSearch.logqlLabel', 'LogQL query')}
            className={`${sm ? 'min-w-[140px]' : 'min-w-[260px]'} flex-1`}
          />
        ) : (
          <SearchInput
            size="small"
            data-testid="logsearch-text"
            value={text}
            onValueChange={setText}
            maxLength={256}
            placeholder={regex ? t('clusterView.logSearch.regexPlaceholder', 'Regular expression (RE2)') : t('clusterView.logSearch.placeholder', 'Text in the line')}
            aria-label={t('clusterView.logSearch.textLabel', 'Search text')}
            className={`${sm ? 'min-w-[140px]' : 'min-w-[260px]'} flex-1`}
          />
        )}
        <Select
          size={buttonSize}
          className={sm ? 'w-24' : 'min-w-[110px]'}
          testId="logsearch-range"
          value={String(minutes)}
          onChange={(v) => setMinutes(Number(v))}
          options={ranges.map((m) => ({ value: String(m), label: rangeLabel(m) }))}
        />
        <div className="flex items-center gap-1">
          {logqlAllowed && (
            <ToggleButton
              size={buttonSize}
              data-testid="logsearch-logql"
              pressed={logql}
              onPressedChange={setLogql}
              title={vl
                ? t('clusterView.logSearch.logsqlTitle', 'Write the query yourself in LogsQL (VictoriaLogs). The cluster and namespace filter is added to the query and its subqueries.')
                : t('clusterView.logSearch.logqlTitle', 'Write the query yourself. The cluster and namespace matchers are added to every selector.')}
              className="font-mono"
            >
              {vl ? t('clusterView.logSearch.logsql', 'LogsQL') : t('clusterView.logSearch.logql', 'LogQL')}
            </ToggleButton>
          )}
          {!logql && (
          <ToggleButton
            size={buttonSize}
            data-testid="logsearch-regex"
            pressed={regex}
            onPressedChange={setRegex}
            title={t('clusterView.logSearch.regex', 'Regular expression')}
            aria-label={t('clusterView.logSearch.regex', 'Regular expression')}
            className="font-mono"
          >
            .*
          </ToggleButton>
          )}
          {!logql && (
          <ToggleButton
            size={buttonSize}
            data-testid="logsearch-match-case"
            pressed={!ignoreCase}
            onPressedChange={(on) => setIgnoreCase(!on)}
            title={t('clusterView.logSearch.matchCase', 'Match case')}
            aria-label={t('clusterView.logSearch.matchCase', 'Match case')}
            className="font-mono"
          >
            Aa
          </ToggleButton>
          )}
        </div>
        <ActionButton
          type="submit"
          variant="brandSolid"
          size={buttonSize}
          data-testid="logsearch-submit"
          disabled={busy}
          loading={busy}
          prefixIcon={<Search className={sm ? 'w-3 h-3' : 'w-4 h-4'} />}
        >
          {t('clusterView.logSearch.search', 'Search')}
        </ActionButton>
      </form>
      <p className={`text-xs text-fg-neutral-subtle ${sm ? '' : 'mt-3'}`} data-testid="logsearch-summary">
        {submitted && !busy && !error
          ? (vl
              ? t('clusterView.logSearch.summaryNoBytes', '{{count}} lines from the last {{range}}.', {
                  count: lines.length,
                  range: rangeLabel(submitted.minutes),
                })
              : t('clusterView.logSearch.summary', '{{count}} lines from the last {{range}} · {{bytes}} scanned.', {
                  count: lines.length,
                  range: rangeLabel(submitted.minutes),
                  bytes: formatBytes(bytes),
                })) + ' '
          : ''}
        {t('clusterView.logSearch.notice', 'Lines come from the log store, including pods that are gone. Each search is recorded in the audit log.')}
      </p>
      {effective && !error && (
        <p className="mt-1 font-mono text-t1 text-fg-neutral-muted break-all" data-testid="logsearch-effective">
          {t('clusterView.logSearch.effective', 'Sent: {{query}}', { query: effective })}
        </p>
      )}
      {warnings.length > 0 && !error && (
        <p className="mt-1 text-xs text-fg-warning-contrast whitespace-pre-wrap" data-testid="logsearch-warnings">
          {t('clusterView.logSearch.warnings', 'The store warned about this read:\n{{warnings}}', { warnings: warnings.join('\n') })}
        </p>
      )}
      <div
        data-testid="logsearch-output"
        // in the Tab order, so the keys scroll it inside a drawer or window, whose Tab cycle counts only controls and tabindex
        tabIndex={0}
        className={`${
          sm
            ? 'bg-bg-layer-basement border border-stroke-neutral-muted rounded-xl p-3 font-mono text-xs text-fg-neutral max-h-[400px] overflow-auto'
            : 'flex-1 min-h-0 bg-bg-layer-basement border border-stroke-neutral-muted rounded-xl p-4 mt-3 font-mono text-sm text-fg-neutral overflow-x-auto overflow-y-auto'
        } focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-stroke-focus-ring`}
      >
        {error ? (
          <ResultSection size="small" tone="critical" data-testid="logsearch-error" title={<span className="whitespace-pre-wrap">{error}</span>} />
        ) : busy && lines.length === 0 ? (
          <LoadingSection size={24} label={t('clusterView.logSearch.searching', 'Searching…')} />
        ) : lines.length === 0 ? (
          // a search of words or of a written query that found nothing says nothing of the other lines of the range
          <ResultSection
            size="small"
            data-testid="logsearch-empty"
            title={submitted && (submitted.q || (submitted.logql !== undefined && !filtersNothing(submitted.logql)))
              ? t('clusterView.logSearch.noMatch', 'No line matches this search in this range.')
              : t('clusterView.logSearch.noLines', 'No lines in this range.')}
          />
        ) : (
          <ul className="space-y-0.5">
            {lines.map((l, i) => {
              const href = traceHref(l)
              const inKubeast = kubeastTraceId(l)
              return (
                <li key={`${l.ts}-${i}`} data-testid="logsearch-line" className="flex gap-3">
                  <span className="shrink-0 text-fg-neutral-subtle tabular-nums" title={absoluteTitle(l.ts)}>{formatTime(l.ts)}</span>
                  {showPod && <span className="shrink-0 text-fg-neutral" data-testid="logsearch-line-pod">{l.pod}</span>}
                  {showContainer && <span className="shrink-0 text-fg-neutral-muted">{l.container}</span>}
                  <span className="min-w-0 whitespace-pre-wrap wrap-break-word" data-testid="logsearch-line-text">
                    {highlightParts(l.line, submitted?.q ?? '', submitted?.regex ?? false, submitted?.ignoreCase ?? false).map((p, j) =>
                      p.match ? (
                        <mark key={j} className="bg-bg-warning-solid/30 text-fg-warning-strong rounded-sm">{p.text}</mark>
                      ) : (
                        <span key={j}>{p.text}</span>
                      ),
                    )}
                  </span>
                  {inKubeast ? (
                    <LinkButton
                      size="xs"
                      to={{ pathname: location.pathname, search: withTraceId(location.search, inKubeast), hash: location.hash }}
                      data-testid="logsearch-line-trace"
                      title={t('clusterView.logSearch.traceKubeastTitle', 'Open trace {{id}} in Kubeast', { id: inKubeast })}
                      className="shrink-0 self-start ml-auto inline-flex items-center gap-1"
                    >
                      <Waypoints className="w-3 h-3" />
                      {t('clusterView.logSearch.trace', 'Trace')}
                    </LinkButton>
                  ) : href && (
                    <LinkButton
                      size="xs"
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="logsearch-line-trace"
                      title={t('clusterView.logSearch.traceTitle', 'Open trace {{id}} in a new tab', { id: l.traceId })}
                      className="shrink-0 self-start ml-auto inline-flex items-center gap-1"
                    >
                      <Waypoints className="w-3 h-3" />
                      {t('clusterView.logSearch.trace', 'Trace')}
                    </LinkButton>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>
      {truncated && !error && submitted && oldest && (
        <ActionButton
          size={buttonSize}
          data-testid="logsearch-older"
          disabled={busy}
          loading={busy}
          onClick={() => void run(submitted, oldest)}
          prefixIcon={<History className={sm ? 'w-3 h-3' : 'w-4 h-4'} />}
        >
          {t('clusterView.logSearch.older', 'Load older')}
        </ActionButton>
      )}
    </div>
  )
}
