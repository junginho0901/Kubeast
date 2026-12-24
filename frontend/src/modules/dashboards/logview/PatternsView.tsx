import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { LinkButton } from '@/components/ui/LinkButton'
import { exploreHref } from '@/utils/signalLinks'
import type { LogSearchLine } from '@/services/api/types'
import { formatTime } from '../zoneTime'
import AskNote from '../ai/AskNote'
import { patternsNote } from '../ai/notes'
import { Toggle } from '../edit/controls'
import { denoise, detailOf, patternIsCut, patternQuery, patternsApi, patternsMore, patternsFailure, type LogPattern, type PatternStore, type PatternsAnswer, type PatternsFailure } from './patterns'
import { Divider } from '@/components/ui/Divider'

type State = { status: 'loading' } | { status: 'done'; answer: PatternsAnswer } | { status: 'failed'; why: PatternsFailure; detail?: string }

// The cut note says the whole count too where the server gave one larger than what is shown.
// The patterns screen: one read when it opens (it is mounted by the press that opens it), the shapes of the lines in the
// panel's range, most frequent first. Where the store's pattern ingester is off it says so and why, and draws no list.
export default function PatternsView({ range, namespace, cluster, selector, store, onClose }: { range: { start: string; end: string }; namespace?: string; cluster?: string; selector?: string; store?: PatternStore; onClose: () => void }) {
  const { t } = useTranslation()
  const [state, setState] = useState<State>({ status: 'loading' })
  const [quiet, setQuiet] = useState(false)
  useEffect(() => {
    const ctl = new AbortController()
    patternsApi.read(range, namespace, cluster, ctl.signal, selector).then(
      (answer) => setState({ status: 'done', answer }),
      (err: unknown) => {
        if (ctl.signal.aborted) return
        const detail = detailOf(err)
        setState({ status: 'failed', why: patternsFailure(detail), detail })
      },
    )
    return () => ctl.abort()
    // one read per opening: the range and selector it opened with
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return (
    <section className="min-h-0 flex-1 overflow-auto text-xs" data-testid="logs-patterns" aria-label={t('dashboards.logView.patterns')}>
      <div className="mb-1 flex items-center justify-between">
        <h4 className="font-bold">{t('dashboards.logView.patterns')}</h4>
        <LinkButton className="min-h-6" onClick={onClose}>{t('dashboards.logView.backToLines')}</LinkButton>
      </div>
      {state.status === 'loading' && <p className="text-fg-neutral-muted" data-fit-wait="">{t('dashboards.logView.loading')}</p>}
      {state.status === 'failed' && (
        <p className="text-fg-neutral-muted" data-testid="logs-patterns-off" role="status">
          {state.why === 'notServed' ? t('dashboards.logView.patternsOff') : t('dashboards.logView.patternsFailed', { detail: state.detail ?? '' })}
        </p>
      )}
      {state.status === 'done' && state.answer.patterns.length > 0 && (
        <div className="mb-1">
          <Toggle on={quiet} onChange={setQuiet} testId="logs-patterns-quiet" hint={quiet ? <span data-testid="logs-patterns-hidden">{t('dashboards.logView.patternsHidden', { count: state.answer.patterns.length - denoise(state.answer.patterns).length })}</span> : undefined}>
            {t('dashboards.logView.patternsQuiet')}
          </Toggle>
        </div>
      )}
      {state.status === 'done' && state.answer.patterns.length > 0 && (
        <div className="mb-1">
          <AskNote request={() => ({ task: 'summarize_patterns', note: patternsNote(state.answer.patterns, range, state.answer.truncated) })} label={t('dashboards.ai.cells.summarizePatterns')} testId="logs-patterns-ai" />
        </div>
      )}
      {state.status === 'done' && state.answer.patterns.length === 0 && <p className="text-fg-neutral-muted">{t('dashboards.logView.noPatterns')}</p>}
      {state.status === 'done' && state.answer.patterns.length > 0 && (
        <ol className="space-y-1 font-mono">
          {(quiet ? denoise(state.answer.patterns) : state.answer.patterns).map((p, i) => <PatternRow key={i} p={p} range={range} namespace={namespace} cluster={cluster} selector={selector ?? '{}'} store={store} />)}
        </ol>
      )}
      {state.status === 'done' && state.answer.truncated && <p className="mt-1 text-fg-neutral-muted">{patternsMore(state.answer)
        ? t('dashboards.logView.patternsTruncatedOf', patternsMore(state.answer) ?? {})
        : t('dashboards.logView.patternsTruncated', { count: state.answer.patterns.length })}</p>}
    </section>
  )
}

type LinesState = { status: 'loading' } | { status: 'done'; lines: LogSearchLine[]; cut: boolean } | { status: 'failed'; detail?: string } | { status: 'tooLong' }

// One pattern. Where every line is from one namespace, a button reads that pattern's lines once per press (at most
// PATTERN_LINES, the panel's stream selector and the pattern as a regular expression line filter, through the panel's
// own log read) and shows them under it; a query past the route's limit is not sent and the press says why.
function PatternRow({ p, range, namespace, cluster, selector, store }: { p: LogPattern; range: { start: string; end: string }; namespace?: string; cluster?: string; selector: string; store?: PatternStore }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [lines, setLines] = useState<LinesState | null>(null)
  const ctl = useRef<AbortController | null>(null)
  useEffect(() => () => ctl.current?.abort(), [])
  const toggle = () => {
    if (open) {
      ctl.current?.abort()
      setOpen(false)
      return
    }
    setOpen(true)
    if (!namespace || !cluster || lines?.status === 'done') return
    const query = patternQuery(selector, p.pattern, store)
    if ('tooLong' in query) {
      setLines({ status: 'tooLong' })
      return
    }
    const c = new AbortController()
    ctl.current = c
    setLines({ status: 'loading' })
    patternsApi.lines(cluster, namespace, range, query.q, c.signal).then(
      (a) => setLines({ status: 'done', lines: a.lines, cut: a.truncated }),
      (err: unknown) => {
        if (!c.signal.aborted) setLines({ status: 'failed', detail: detailOf(err) })
      },
    )
  }
  // the address only (no read here): Explore runs the same query, whole, when the link is followed
  const full = patternQuery(selector, p.pattern, store)
  const from = Date.parse(range.start)
  const to = Date.parse(range.end)
  const exploreTo = 'q' in full && Number.isFinite(from) && Number.isFinite(to)
    ? exploreHref({ store: store ?? 'loki', expr: full.q, kind: 'logs', from, to, cluster, namespace })
    : null
  return (
    <li data-testid="logs-pattern">
      <Divider className="mb-1 [li:first-child>&]:hidden" />
      <span className="mr-2 text-fg-neutral-muted">{p.count}</span>
      <span className="[overflow-wrap:anywhere]">{p.pattern}</span>
      <span className="ml-2 text-fg-neutral-subtle">{formatTime(p.first)} – {formatTime(p.last)}</span>
      {namespace && cluster && (
        <LinkButton className="ml-2 min-h-6" aria-expanded={open} data-testid="logs-pattern-lines-toggle" onClick={toggle}>
          {open ? t('dashboards.logView.hidePatternLines') : t('dashboards.logView.showPatternLines')}
        </LinkButton>
      )}
      {namespace && cluster && exploreTo && (
        <LinkButton to={exploreTo} className="ml-2" data-testid="logs-pattern-explore">{t('dashboards.logView.patternInExplore')}</LinkButton>
      )}
      {open && lines?.status === 'loading' && <p className="mt-1 text-fg-neutral-muted">{t('dashboards.logView.loading')}</p>}
      {open && lines?.status === 'tooLong' && <p className="mt-1 text-fg-neutral-muted" role="status" data-testid="logs-pattern-lines-toolong">{t('dashboards.logView.patternLinesTooLong')}</p>}
      {open && patternIsCut(p.pattern) && lines?.status !== 'tooLong' && <p className="mt-1 text-fg-neutral-muted">{t('dashboards.logView.patternLinesPrefix')}</p>}
      {open && lines?.status === 'failed' && <p className="mt-1 text-fg-neutral-muted" role="status">{t('dashboards.logView.patternLinesFailed', { detail: lines.detail ?? '' })}</p>}
      {open && lines?.status === 'done' && lines.lines.length === 0 && <p className="mt-1 text-fg-neutral-muted" data-testid="logs-pattern-lines-none">{t('dashboards.logView.patternLinesNone')}</p>}
      {open && lines?.status === 'done' && lines.lines.length > 0 && (
        <ul className="mt-1 space-y-0.5 pl-3" data-testid="logs-pattern-lines">
          {lines.lines.map((l, k) => (
            <li key={k} className="[overflow-wrap:anywhere]"><span className="mr-2 text-fg-neutral-subtle">{formatTime(l.ts)}</span>{l.line}</li>
          ))}
        </ul>
      )}
      {open && lines?.status === 'done' && lines.cut && <p className="mt-1 text-fg-neutral-muted">{t('dashboards.logView.patternLinesCut', { count: lines.lines.length })}</p>}
    </li>
  )
}
