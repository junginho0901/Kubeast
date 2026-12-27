import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link2, Link2Off, Play, X } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { useObsSources } from '@/hooks/useObsSources'
import '../../strings'
import { resolveRange } from '../../timeRange'
import TimeRangePicker from '../../TimeRangePicker'
import { panelRequests } from '../../queries'
import { usePanelResult } from '../../usePanelResult'
import { useWidth } from '../../screenHooks'
import { utcOffsetSec } from '../../layout'
import ChoicePicker from '../../ChoicePicker'
import PanelFrame from '../../PanelFrame'
import { useLogStore } from '../../useLogStore'
import { useTraceStore } from '../../useTraceStore'
import QueryBox from '../QueryBox'
import { useCompletionSource } from '../useCompletionSource'
import { KINDS, kindFor, kindForQuery, kindsFor, panelOf, storeStanding, viewOf } from '../explorePanel'
import type { QueryStore } from '../completion'
import { paneBlock } from './paneBlock'
import { paneRange, type SplitState } from './splitAddress'

interface Props {
  state: SplitState
  onChange: (next: SplitState) => void
  onClose: () => void
  // the first pane's range as written in the address, and its zone
  pageRange: { from: string; to: string }
  timezone: string
  onTimezone: (zone: string) => void
  cluster: string
  // the stores the page offers (the install's log store in the place of the other)
  offered: QueryStore[]
  // a log or trace read of one namespace goes through that namespace's route, as the first pane's does
  namespace: string
  shown: boolean
}

const NAME: Record<QueryStore, string> = {
  prometheus: 'dashboards.explore.storePrometheus',
  loki: 'dashboards.explore.storeLoki',
  victorialogs: 'dashboards.explore.storeVictoriaLogs',
  tempo: 'dashboards.explore.storeTempo',
}
const PLACEHOLDER: Record<QueryStore, string> = {
  prometheus: 'dashboards.explore.placeholderPrometheus',
  loki: 'dashboards.explore.placeholderLoki',
  victorialogs: 'dashboards.explore.placeholderVictoriaLogs',
  tempo: 'dashboards.explore.placeholderTempo',
}

interface Ran {
  store: QueryStore
  expr: string
  kind: string
  from: string
  to: string
  fromMs: number
  toMs: number
  maxDataPoints: number
}

// The second pane of a split Explore: one query of its own, read on the same cluster and drawn as the first pane draws
// it (PanelFrame, the same query routes), so a grant limited to namespaces reads what it reads there. It reads when its
// query runs or, while linked, when the first pane's range changes; opened with nothing written it reads nothing.
export default function SplitPane({ state, onChange, onClose, pageRange, timezone, onTimezone, cluster, offered, namespace, shown }: Props) {
  const { t } = useTranslation()
  const obs = useObsSources()
  const logStore = useLogStore()
  const traceStore = useTraceStore()
  const [resultRef, width] = useWidth<HTMLDivElement>()
  const range = paneRange(state, pageRange)
  const [draft, setDraft] = useState(state.expr)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [notice, setNotice] = useState('')
  const block = paneBlock(state.store, draft, { standing: storeStanding(obs, state.store), logStore, traceStore })
  const ns = state.store === 'prometheus' ? '' : namespace

  const readAt = (expr: string, store: QueryStore, kind: string, r: { from: string; to: string }): Ran | null => {
    const q = expr.trim()
    if (!q || !cluster) return null
    const res = resolveRange(r, Date.now(), timezone)
    if (!res) return null
    return { store, expr: q, kind: kindForQuery(store, q, kind), from: r.from, to: r.to, fromMs: res.fromMs, toMs: res.toMs, maxDataPoints: width || 1000 }
  }

  // a pane opened on a query (a correlation, a link) runs it once the store's kind is known
  const [ran, setRan] = useState<Ran | null>(null)
  const started = useRef(false)
  useEffect(() => {
    if (started.current || block) return
    started.current = true
    if (state.expr.trim()) setRan(readAt(state.expr, state.store, state.kind, range))
    // the first run reads what this render holds
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [block])

  // a query handed to the pane after it opened (another correlation) replaces the box and runs
  const handed = useRef(`${state.store}\u0000${state.expr}`)
  useEffect(() => {
    const key = `${state.store}\u0000${state.expr}`
    if (key === handed.current) return
    handed.current = key
    setDraft(state.expr)
    if (!block) setRan(readAt(state.expr, state.store, state.kind, range))
    // a new query arrives through the address; the range it reads is the one of this render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.store, state.expr])

  // linked: the first pane's range moved, so this one reads the query on screen again over it (no run before the first)
  const rangeKey = `${range.from}\u0000${range.to}`
  const keyOfRan = useRef(rangeKey)
  useEffect(() => {
    if (keyOfRan.current === rangeKey) return
    keyOfRan.current = rangeKey
    setNowMs(Date.now())
    if (ran && !block) setRan(readAt(ran.expr, ran.store, ran.kind, range))
    // only a changed range reads again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeKey])

  const run = () => {
    if (block) return
    const next = readAt(draft, state.store, state.kind, range)
    if (!next) return setNotice(t(draft.trim() ? 'dashboards.view.rangeInvalid' : 'dashboards.explore.emptyQuery', { from: range.from, to: range.to }))
    setNotice('')
    setNowMs(Date.now())
    setRan(next)
    onChange({ ...state, expr: next.expr, kind: next.kind })
  }

  const chooseStore = (v: string) => {
    const s = v as QueryStore
    if (s === state.store) return
    setRan(null)
    setDraft('')
    handed.current = `${s}\u0000`
    onChange({ ...state, store: s, expr: '', kind: KINDS[s][0] })
  }
  const chooseKind = (k: string) => {
    onChange({ ...state, kind: k })
    if (ran) setRan({ ...ran, kind: k })
  }
  const link = () => onChange(state.linked ? { ...state, linked: false, from: range.from, to: range.to } : { ...state, linked: true })

  const panel = useMemo(() => (ran ? panelOf({ store: ran.store, expr: ran.expr, kind: ran.kind }, t('dashboards.explore.split.resultTitle'), ran.maxDataPoints) : null), [ran, t])
  const ranLog = useLogStore(cluster)
  const ranTrace = useTraceStore(cluster)
  const ranScrape = useObsSources(cluster, { metrics: false }).scrapeIntervals
  const ctx = useMemo(() => (ran ? {
    cluster, fromMs: ran.fromMs, toMs: ran.toMs,
    scope: { variables: [], fromMs: ran.fromMs, toMs: ran.toMs }, utcOffsetSec: utcOffsetSec(timezone, ran.toMs),
    logStore: ranLog ?? undefined, traceStore: ranTrace ?? undefined, scrapeIntervals: ranScrape,
    ...(ns ? { namespace: ns } : {}),
  } : null), [ran, cluster, ranLog, ranTrace, ranScrape, timezone, ns])
  const requests = useMemo(() => (panel && ctx ? panelRequests(panel, { ...ctx, screen: 'explore', widthPx: ran?.maxDataPoints ?? 1000 }) : []), [panel, ctx, ran?.maxDataPoints])
  const view = ran ? viewOf({ ...ran, cluster }) : ''
  usePanelResult(requests, !!ran && shown && !block, view)

  const source = useCompletionSource(state.store, cluster, range, ns || undefined)
  const kinds = kindsFor(state.store, ran?.expr ?? draft)
  const shownKind = kindForQuery(state.store, ran?.expr ?? draft, ran?.kind ?? kindFor(state.store, state.kind))

  return (
    <section className="flex min-w-0 flex-col gap-2" aria-label={t('dashboards.explore.split.pane')} data-testid="explore-split-pane">
      <div className="flex flex-wrap items-center gap-2">
        <ChoicePicker
          label={t('dashboards.explore.store')}
          options={offered.map((s) => ({ value: s, text: t(NAME[s]) }))}
          value={[state.store]}
          onChange={([v]) => chooseStore(v)}
          testId="explore-split-store"
        />
        <ChoicePicker
          label={t('dashboards.explore.panelKind')}
          options={kinds.map((k) => ({ value: k, text: k }))}
          value={[shownKind]}
          onChange={([v]) => chooseKind(v)}
          disabled={kinds.length < 2}
          testId="explore-split-kind"
        />
        <ActionButton size="xsmall" pressed={state.linked} onClick={link} data-testid="explore-split-link">
          {state.linked ? <Link2 aria-hidden className="h-3.5 w-3.5" /> : <Link2Off aria-hidden className="h-3.5 w-3.5" />}
          {t(state.linked ? 'dashboards.explore.split.linked' : 'dashboards.explore.split.unlinked')}
        </ActionButton>
        {!state.linked && (
          <TimeRangePicker range={range} timezone={timezone} nowMs={nowMs} onRange={({ from, to }) => onChange({ ...state, from, to })} onTimezone={onTimezone} />
        )}
        <div className="ml-auto flex items-center gap-2">
          <ActionButton size="xsmall" prefixIcon={<Play aria-hidden className="h-3.5 w-3.5" />} onClick={run} disabled={!!block} data-testid="explore-split-run">
            {t('dashboards.explore.run')}
          </ActionButton>
          <ActionButton size="xsmall" prefixIcon={<X aria-hidden className="h-3.5 w-3.5" />} onClick={onClose} data-testid="explore-split-close">
            {t('dashboards.explore.split.close')}
          </ActionButton>
        </div>
      </div>
      {block ? (
        <p className="text-sm text-fg-neutral-muted" role="status" data-testid="explore-split-block">{t(`dashboards.explore.split.block.${block}`, { store: t(NAME[state.store]) })}</p>
      ) : (
        <QueryBox
          store={state.store}
          value={draft}
          onChange={setDraft}
          onRun={run}
          source={source}
          label={t('dashboards.explore.split.query')}
          placeholder={state.store !== 'loki' && state.store !== 'victorialogs' ? t(PLACEHOLDER[state.store]) : obs.logs.names.namespace ? t(PLACEHOLDER[state.store], { selector: `{${obs.logs.names.namespace}="web"}`, interpolation: { escapeValue: false } }) : ''}
          hint={t('dashboards.explore.keys')}
          minLines={1}
          testId="explore-split-query"
        />
      )}
      {notice && <p className="text-sm text-fg-critical" role="alert" data-testid="explore-split-notice">{notice}</p>}
      <div ref={resultRef} className="flex min-w-0 flex-col gap-2" data-testid="explore-split-result">
        {ran && panel && ctx && !block ? (
          <div className={ran.kind === 'logs' || ran.kind === 'timeseries' || ran.kind === 'table' || ran.kind === 'traces' ? 'h-[420px]' : 'h-[240px]'}>
            <PanelFrame key={view} name="explore-split" panel={panel} title={panel.title ?? ''} ctx={ctx} marksInfos />
          </div>
        ) : (
          !block && <p className="text-sm text-fg-neutral-muted" data-testid="explore-split-not-run">{t('dashboards.explore.notRun')}</p>
        )}
      </div>
    </section>
  )
}
