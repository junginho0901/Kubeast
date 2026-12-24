import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight, Play, Plus, Square, Trash2 } from 'lucide-react'

import { NO_AI_CHANGES } from '../../ai/assist'
import { AiMark } from '../../ai/changedMarks'
import type { MetricInfo } from '../../api'
import type { Query } from '../../model'
import QueryEditor from '../../explore/QueryEditor'
import type { QueryStore } from '../../explore/completion'
import { storeChoices } from '../../explore/explorePanel'
import type { ObsSources } from '@/utils/obsSources'
import { sourceChoicesFor, sourceLabel, sourceShown, sourceToSave, storeChoicesFor, storeMissing } from './sourceChoices'
import { useCompletionSource } from '../../explore/useCompletionSource'
import PromQueryBuilder from '../builder/PromQueryBuilder'
import type { BuilderMode } from '../builder/builderLayer'
import type { BuilderSource } from '../builder/source'
import type { CompletionSource } from '../../explore/source'
import { moveToStore, nextRefId } from '../draft'
import { parseSpan } from '../../timeCompare'
import { legendLabel, readsSummary } from './auto'
import QueryCardStatus from './QueryCardStatus'
import AskNote from '../../ai/AskNote'
import { costNote } from '../../ai/notes'
import { autoInstant, type CardStatus } from './readModes'
import { FieldSelect, Segmented, Toggle } from '../controls'
import { Field } from '../fields'
import { areaClass, iconButtonClass, inputClass } from '../formText'
import { POINTS_CEILING, pointsCap } from '../../queryOptions'
import { costText, queryCostOf, takesPoints } from './queryCost'
import MaxPointsField from './MaxPointsField'
import { isImeKey } from '@/utils/ime'

const MIN_STEPS = ['', '15s', '30s', '1m', '2m', '5m', '10m', '15m', '30m', '1h']
const CODE_STORES = new Set(['loki', 'victorialogs', 'tempo'])

/** A card's key: its letter, so a card keeps its own builder state when another is removed; the place when a letter is twice in a document. */
function cardKey(queries: Query[], i: number): string {
  return queries.findIndex((x) => x.refId === queries[i].refId) === i && queries[i].refId ? queries[i].refId : `#${i}`
}

interface Props {
  queries: Query[]
  onChange: (queries: Query[]) => void
  cluster: string
  logStore: 'loki' | 'victorialogs'
  // the sources of the cluster (useObsSources): a new query picks only a store the cluster has; none = every store
  sources?: ObsSources
  source: BuilderSource
  completion: CompletionSource
  // the names a card that picks a store by its registered name reads from that store (none = every card reads the default store's)
  sourceFor?: (name: string) => { source: BuilderSource; completion: CompletionSource }
  modes: Record<string, BuilderMode>
  onMode: (refId: string, mode: BuilderMode) => void
  onMetric: (refId: string, info: MetricInfo | null) => void
  // the queries as the preview reads them (variables and the range's own written in), for the builder's step preview
  resolveQueries?: (queries: Query[]) => Query[]
  // the queries on screen are not those the preview was read for
  stale: boolean
  // reads the preview with the queries as they are now (Ctrl+Enter): nothing when they are those it holds
  onRun: () => void
  // a card was left: the editor reads then, within the reads it allows itself without being asked
  onLeave: () => void
  // the Run button: reads again even then
  onRefresh: () => void
  // a field problem of query i, in words
  problem: (field: string) => string | undefined
  // the fields the AI changed in this draft (query:<letter>): a card of one says so
  aiChanged?: ReadonlySet<string>
  // what a blank max data points and min interval stand for in the preview (queryReads); none until the preview is measured
  reads?: { maxDataPoints: number; interval: string } | null
  // the last read of each card (by letter), whether a read is on its way and the stop for it
  status?: Record<string, CardStatus>
  reading?: boolean
  onStop?: () => void
  // the panel's kind: a card whose "read as" is Auto (readAs: 'auto') reads instant for a table and a gauge, else a range
  kind?: string
  // the panel's own time (relative time and time shift): two fields under the cards while this is given
  time?: { from: string; shift: string }
  onTime?: (change: { timeFrom?: string; timeShift?: string }) => void
  // the pixels the panel's body is wide (the cap of a query's max data points) and the seconds of the range it reads (the cost line)
  widthPx?: number
  rangeSec?: number
  // the series of the store's heaviest metrics when "Why heavy" already read them (seriesCounts.ts): the builder's metric list may be ordered by it
  seriesCounts?: ReadonlyMap<string, number>
  // the panel's own max data points as typed (the panel's ext.maxDataPoints; all its queries share it)
  maxPoints?: string
  onMaxPoints?: (value: string) => void
}

// The panel's queries as cards A, B, …: for a Prometheus query the builder (pick a metric, pick labels, pick an
// operation) beside its code, for another store the code box with its suggestions, then the options that change how it
// is read. Typing and picking read nothing: the preview reads when a card is left, on Ctrl+Enter and on Run.
export default function QueryCards({ queries, onChange, cluster, logStore, sources, source, completion, sourceFor, modes, onMode, onMetric, resolveQueries, stale, onRun, onLeave, onRefresh, problem, aiChanged = NO_AI_CHANGES, reads = null, status, reading = false, onStop, kind = '', time, onTime, widthPx = 0, rangeSec = 0, seriesCounts, maxPoints = '', onMaxPoints }: Props) {
  const { t } = useTranslation()
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set())
  // what a store change left in a card, said under its head until the store is changed again
  const [moved, setMoved] = useState<Record<string, { from: string; to: string; kept: boolean; dropped: string[] } | undefined>>({})
  // the Panel time box opens by what the panel holds when the cards first draw, then follows the person (a value emptied while typing does not fold it)
  const [timeOpen, setTimeOpen] = useState(!!time && (time.from !== '' || time.shift !== ''))
  const toggleShut = (key: string) => setShut((s) => { const n = new Set(s); if (!n.delete(key)) n.add(key); return n })
  const set = (i: number, change: Partial<Query>) => onChange(queries.map((q, j) => (j === i ? { ...q, ...change } : q)))
  return (
    <section className="flex flex-col gap-3" aria-label={t('dashboards.edit.panel.queries')} data-testid="panel-queries">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-ink">{t('dashboards.edit.panel.queries')}</h3>
        <div className="flex items-center gap-2">
          {reading && onStop && (
            <button type="button" className="btn-row" onClick={onStop} data-testid="panel-stop">
              <Square aria-hidden className="h-3.5 w-3.5" />
              {t('dashboards.edit.qcard.stop')}
            </button>
          )}
          <button type="button" className="btn-row" onClick={onRefresh} data-testid="panel-run">
            <Play aria-hidden className="h-3.5 w-3.5" />
            {t('dashboards.edit.wb.run')}
          </button>
        </div>
      </div>
      {stale && <p className="text-xs text-notice-text-waiting" data-testid="panel-stale">{t('dashboards.edit.wb.stale')}</p>}
      {queries.length === 0 && <p className="text-xs text-slate-400">{t('common.none', 'None')}</p>}
      {queries.map((q, i) => {
        const store = q.store || 'prometheus'
        // the stores of the signal the cluster lists by name: no picker while it lists one
        const pickable = sources ? sourceChoicesFor(sources, store, q.source) : []
        const named = q.source && sourceFor ? sourceFor(q.source) : null
        const key = cardKey(queries, i)
        const closed = shut.has(key)
        const auto = q.readAs === 'auto'
        const cost = queryCostOf(q, status?.[q.refId], rangeSec, reads?.maxDataPoints)
        return (
          // leaving a card reads the preview; moving inside it does not
          <div
            key={key}
            className="flex flex-col gap-3 rounded-xl border border-hairline bg-slate-800 p-3"
            data-testid="panel-query"
            data-ai-changed={aiChanged.has(`query:${q.refId}`) ? 'true' : undefined}
            onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onLeave() }}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !isImeKey(e)) { e.preventDefault(); onRun() } }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={iconButtonClass} aria-expanded={!closed} aria-label={t(closed ? 'dashboards.edit.qcard.expand' : 'dashboards.edit.qcard.collapse', { refId: q.refId || i + 1 })} onClick={() => toggleShut(key)} data-testid="panel-query-collapse">
                {closed ? <ChevronRight aria-hidden className="h-3.5 w-3.5" /> : <ChevronDown aria-hidden className="h-3.5 w-3.5" />}
              </button>
              <span className="flex h-6 min-w-6 items-center justify-center rounded-md bg-slate-700 px-1.5 text-xs font-semibold text-ink" data-testid="panel-query-id">{q.refId || i + 1}</span>
            {aiChanged.has(`query:${q.refId}`) && <AiMark />}
              <div className="w-40">
                <FieldSelect
                  value={store}
                  onChange={(s) => {
                    const moved = moveToStore(q, s)
                    set(i, moved.query)
                    setMoved((m) => ({ ...m, [key]: moved.kept || moved.dropped.length > 0 ? { from: store, to: s, kept: moved.kept, dropped: moved.dropped } : undefined }))
                  }}
                  options={(sources ? storeChoicesFor(sources, store) : storeChoices(logStore, q.store)).map((s) => ({ value: s, label: s }))}
                  testId="panel-query-store"
                  ariaLabel={t('dashboards.edit.panel.store')}
                />
              </div>
              {pickable.length > 0 && (
                <div className="w-40">
                  <FieldSelect
                    value={sourceShown(pickable, q.source)}
                    onChange={(v) => set(i, { source: sourceToSave(pickable, v) })}
                    options={pickable.map((c) => ({ value: c.name, label: sourceLabel(c) }))}
                    testId="panel-query-source"
                    ariaLabel={t('dashboards.edit.panel.source')}
                  />
                </div>
              )}
              {sources && storeMissing(sources, store) && (
                <span className="text-xs text-slate-400" data-testid="panel-query-store-missing">{t(`dashboards.edit.panel.storeMissing.${storeMissing(sources, store)}`)}</span>
              )}
              <QueryCardStatus status={status?.[q.refId]} />
              <span className="flex-1" />
              <Toggle on={!!q.hide} onChange={(on) => set(i, { hide: on })} testId="panel-query-hide">{t('dashboards.edit.panel.hideQuery')}</Toggle>
              {queries.length > 1 && (
                <button type="button" className={iconButtonClass} aria-label={t('dashboards.edit.panel.removeQuery', { refId: q.refId || i + 1 })} onClick={() => { setMoved((m) => ({ ...m, [key]: undefined })); onChange(queries.filter((_, j) => j !== i)) }} data-testid="panel-query-remove">
                  <Trash2 aria-hidden className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {moved[key] && (
              <p className="text-xs text-notice-text-waiting" data-testid="panel-query-store-moved">
                {t('dashboards.edit.qcard.storeMoved', { from: moved[key]?.from, to: moved[key]?.to })}
                {moved[key]?.kept ? ` ${t('dashboards.edit.qcard.storeMovedText')}` : ''}
                {moved[key]?.dropped.length ? ` ${t('dashboards.edit.qcard.storeMovedDropped', { what: moved[key]?.dropped.map((d) => t(`dashboards.edit.qcard.dropped.${d}`)).join(', ') })}` : ''}
              </p>
            )}

            <div className={closed ? 'hidden' : 'flex flex-col gap-3'} data-testid="panel-query-body">
            {store === 'prometheus' ? (
              <PromQueryBuilder
                value={q.expr ?? ''}
                onChange={(expr) => set(i, { expr })}
                onRun={onRun}
                source={named?.source ?? source}
                completion={named?.completion ?? completion}
                mode={modes[q.refId] ?? 'builder'}
                onModeChange={(m) => onMode(q.refId, m)}
                onMetric={(info) => onMetric(q.refId, info)}
                resolve={resolveQueries ? (expr) => resolveQueries([{ ...q, expr }])[0]?.expr ?? '' : undefined}
                seriesCounts={seriesCounts}
                disabled={!cluster}
                testId={`panel-builder-${i}`}
              />
            ) : (
              <CodeQuery store={store} value={q.expr ?? ''} onChange={(expr) => set(i, { expr })} onRun={onRun} cluster={cluster} source={q.source} />
            )}
            {problem(`queries.${i}.expr`) && <p className="text-xs text-notice-text-failed" data-testid="field-problem">{problem(`queries.${i}.expr`)}</p>}

            <details className="group" data-testid="panel-query-options">
              <summary className="min-h-6 cursor-pointer rounded-sm text-xs text-slate-400 hover:text-ink focus-visible:outline-2 focus-visible:outline-primary-400">
                {t('dashboards.edit.wb.queryOptions')}
                {reads && <span className="ml-2" data-testid="panel-query-reads">{readsSummary(reads, { points: t('dashboards.edit.wb.maxPoints'), interval: t('dashboards.edit.wb.interval') })}</span>}
                {cost && <span className={`ml-2 ${cost.heavy ? 'text-notice-text-warning' : ''}`} data-testid="panel-query-cost" data-heavy={cost.heavy ? 'true' : undefined}>{costText(t, cost)}</span>}
              </summary>
              <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
                <Field label={t('dashboards.edit.wb.readAs')} hint={auto ? t('dashboards.edit.qcard.readAsAuto', { mode: t(autoInstant(kind) ? 'dashboards.edit.wb.instant' : 'dashboards.edit.wb.range') }) : q.instant ? t('dashboards.edit.wb.readAsInstant') : t('dashboards.edit.wb.readAsRange')}>
                  {() => (
                    <Segmented
                      label={t('dashboards.edit.wb.readAs')}
                      value={auto ? 'auto' : q.instant ? 'instant' : 'range'}
                      onChange={(v) => {
                        set(i, { instant: v === 'auto' ? autoInstant(kind) : v === 'instant', readAs: v === 'auto' ? 'auto' : undefined })
                      }}
                      options={[
                        { value: 'auto', label: t('dashboards.edit.wb.auto'), testId: 'panel-query-auto' },
                        { value: 'range', label: t('dashboards.edit.wb.range'), testId: 'panel-query-range' },
                        { value: 'instant', label: t('dashboards.edit.wb.instant'), testId: 'panel-query-instant' },
                      ]}
                    />
                  )}
                </Field>
                <Field label={t('dashboards.edit.wb.minStep')} hint={t('dashboards.edit.wb.minStepHint')}>
                  {(ids) => (
                    <FieldSelect
                      ids={ids}
                      value={q.minStep ?? ''}
                      onChange={(v) => set(i, { minStep: v })}
                      options={[...new Set([...MIN_STEPS, q.minStep ?? ''])].map((s) => ({ value: s, label: s || (reads ? t('dashboards.edit.wb.autoValue', { value: reads.interval }) : t('dashboards.edit.wb.auto')) }))}
                      testId="panel-query-minstep"
                    />
                  )}
                </Field>
                <Field label={t('dashboards.edit.panel.legend')} hint={q.legend ? undefined : t('dashboards.edit.wb.legendAuto')}>
                  {(ids) => (
                    <div className="flex items-center gap-2">
                      <Segmented
                        label={t('dashboards.edit.panel.legend')}
                        value={q.legend === undefined || q.legend === '' ? 'auto' : 'custom'}
                        onChange={(v) => set(i, { legend: v === 'auto' ? '' : `{{${legendLabel(q.expr ?? '')}}}` })}
                        options={[{ value: 'auto', label: t('dashboards.edit.wb.auto') }, { value: 'custom', label: t('dashboards.edit.wb.custom') }]}
                      />
                      {q.legend ? <input {...ids} type="text" value={q.legend} onChange={(e) => set(i, { legend: e.target.value })} className={inputClass} data-testid="panel-query-legend" /> : null}
                    </div>
                  )}
                </Field>
                {store === 'prometheus' && (q.expr ?? '').trim() !== '' && (
                  <div className="md:col-span-2">
                    <AskNote
                      request={() => {
                        const s = status?.[q.refId]
                        const read = s && s.tookMs !== undefined && s.series !== undefined && cost
                          ? { refId: q.refId, ms: s.tookMs, points: cost.points, series: s.series, ...(s.samples != null ? { samples: s.samples } : {}) }
                          : undefined
                        return { task: 'suggest_cost', note: costNote({ cost: read, expr: q.expr ?? '', stepSeconds: s?.stepSec, rangeSeconds: rangeSec || undefined, minStep: q.minStep, maxDataPoints: reads?.maxDataPoints }) }
                      }}
                      label={t('dashboards.ai.cells.suggestCost')} testId={`panel-query-ai-${i}`}
                    />
                  </div>
                )}
                {store === 'prometheus' && (
                  <Toggle on={!!q.exemplar} onChange={(on) => set(i, { exemplar: on })} hint={q.instant ? t('dashboards.edit.panel.exemplarInstant') : t('dashboards.edit.panel.exemplarHint')} testId="panel-query-exemplar">
                    {t('dashboards.edit.panel.exemplar')}
                  </Toggle>
                )}
              </div>
            </details>
            </div>
          </div>
        )
      })}
      {onMaxPoints && takesPoints(queries, kind) && (
        <div className="rounded-xl border border-hairline bg-slate-800 p-3" data-testid="panel-points-options">
          <MaxPointsField value={maxPoints} onCommit={onMaxPoints} placeholder={reads ? String(reads.maxDataPoints) : ''} cap={pointsCap(widthPx > 0 ? widthPx : POINTS_CEILING / 2)} />
        </div>
      )}
      {time && onTime && (
        <details className="rounded-xl border border-hairline bg-slate-800 p-3" open={timeOpen} onToggle={(e) => setTimeOpen(e.currentTarget.open)} data-testid="panel-time-options">
          <summary className="min-h-6 cursor-pointer rounded-sm text-xs text-slate-400 hover:text-ink focus-visible:outline-2 focus-visible:outline-primary-400">{t('dashboards.edit.qcard.panelTime')}</summary>
          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
            <Field label={t('dashboards.edit.qcard.relativeTime')} hint={t('dashboards.edit.qcard.relativeTimeHint')} problem={problem('timeFrom')}>
              {(ids) => <input {...ids} type="text" value={time.from} onChange={(e) => onTime({ timeFrom: e.target.value })} placeholder="1h" className={inputClass} spellCheck={false} data-testid="panel-time-from" />}
            </Field>
            <Field label={t('dashboards.edit.qcard.timeShift')} hint={time.shift.trim() !== '' && parseSpan(time.shift.trim()) === null ? t('dashboards.edit.qcard.timeShiftUnread') : t('dashboards.edit.qcard.timeShiftHint')} problem={problem('timeShift')}>
              {(ids) => <input {...ids} type="text" value={time.shift} onChange={(e) => onTime({ timeShift: e.target.value })} placeholder="1d" className={inputClass} spellCheck={false} data-testid="panel-time-shift" />}
            </Field>
          </div>
        </details>
      )}
      <div>
        <button type="button" className="btn-row" onClick={() => { const refId = nextRefId(queries); setMoved((m) => ({ ...m, [refId]: undefined })); onChange([...queries, { refId, store: 'prometheus', expr: '' }]) }} data-testid="panel-query-add">
          <Plus aria-hidden className="h-3.5 w-3.5" />
          {t('dashboards.edit.panel.addQuery')}
        </button>
      </div>
    </section>
  )
}

// A log or trace query: the code box with the store's own suggestions (the builders for these are not made yet).
function CodeQuery({ store, value, onChange, onRun, cluster, source }: { store: string; value: string; onChange: (v: string) => void; onRun: () => void; cluster: string; source?: string }) {
  const { t } = useTranslation()
  const known = CODE_STORES.has(store)
  const completion = useCompletionSource((known ? store : 'loki') as QueryStore, cluster, undefined, undefined, source)
  if (!known) return <textarea value={value} onChange={(e) => onChange(e.target.value)} rows={3} className={areaClass} spellCheck={false} aria-label={t('dashboards.edit.panel.expr')} data-testid="panel-query-expr" />
  return (
    <QueryEditor
      store={store as QueryStore} value={value} onChange={onChange} onRun={onRun} source={completion} label={t('dashboards.explore.query')}
      placeholderLead={t(`dashboards.explore.queryLead.${store}`)} placeholderExample={t(`dashboards.explore.queryExample.${store}`)}
      hint={t('dashboards.explore.keys')} testId="panel-query-expr" minLines={2}
    />
  )
}
