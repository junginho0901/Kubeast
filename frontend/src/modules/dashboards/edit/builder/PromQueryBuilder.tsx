import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'

import CustomDropdown from '@/components/CustomDropdown'
import type { MetricInfo } from '../../api'
import QueryEditor from '../../explore/QueryEditor'
import type { CompletionSource } from '../../explore/source'
import SearchPicker from '../SearchPicker'
import type { PickerItem } from '../pickerList'
import { useDebounced } from '../useDebounced'
import { explain, metricKind, stepQueries, suggestOperations, swapChoices, swapOperation, warnings, type MetricKind } from './hints'
import { START_PATTERNS } from './patterns'
import {
  MATCH_OPS, OPERATIONS, SCALAR_OPERATORS, addLabel, addOperation, emptyState, isRangeOperation, moveOperation, removeLabel, removeOperation,
  setLabel, setOperation, specOf, type BuilderState, type LabelFilter, type MatchOp, type Operation,
} from './model'
import AskNote from '../../ai/AskNote'
import { explainMoreNote } from '../../ai/notes'
import { analyze, isComplete, render } from './promql'
import type { BuilderMode } from './builderLayer'
import { listNote, type BuilderSource, type MetricsAnswer, type NamesAnswer, type PreviewAnswer } from './source'
import { useRead } from './useRead'
import { Toggle } from '../controls'
import { orderBySeries } from '../../seriesCounts'

const RANGE_CHOICES = ['$__rate_interval', '$__interval', '1m', '5m', '10m', '15m', '30m', '1h', '6h', '1d']
const RANGE_TEXT = /^(?:\d+(?:ms|s|m|h|d|w|y))+$|^\$\S+$/
const NUMBER_TEXT = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$|^\$\S+$/
const NO_METRICS: MetricsAnswer = { items: [], truncated: false }
const NO_NAMES: NamesAnswer = { items: [], truncated: false }
// a pause in typing before the metric list is asked for the words typed
const SEARCH_DEBOUNCE_MS = 250

interface Props {
  value: string
  onChange: (query: string) => void
  // Ctrl+Enter or the run button of the code box
  onRun: () => void
  source: BuilderSource
  completion: CompletionSource
  // the mode shown; the editor may keep it (and tell the chat), else the builder does
  mode?: BuilderMode
  onModeChange?: (mode: BuilderMode) => void
  // the metric the query is of with what the store keeps for it, for the unit and the chart suggestions
  onMetric?: (info: MetricInfo | null) => void
  // the query as the panel's read sends it ($namespace and the range's own variables written in); the preview of a step reads that
  resolve?: (expr: string) => string
  // the series the store keeps of its heaviest metrics, when "Why heavy" already read them (seriesCounts.ts): the metric list may then be ordered by it
  seriesCounts?: ReadonlyMap<string, number>
  disabled?: boolean
  testId?: string
}

const inputClass = 'h-8 rounded-lg border border-control bg-slate-700 px-2 text-xs text-ink placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-primary-500'

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-xs font-semibold text-slate-400">{title}</h4>
        {action}
      </div>
      {children}
    </section>
  )
}

interface EditorProps {
  state: BuilderState
  onChange: (next: BuilderState) => void
  source: BuilderSource
  // 0 for the query itself, 1 for the query on the other side of an operator, which takes no further one
  depth: number
  onMetric?: (info: MetricInfo | null) => void
  seriesCounts?: ReadonlyMap<string, number>
  disabled?: boolean
  testId: string
}

function LabelRow({ filter, state, index, onChange, source, disabled, testId }: { filter: LabelFilter; state: BuilderState; index: number; onChange: (next: BuilderState) => void; source: BuilderSource; disabled?: boolean; testId: string }) {
  const { t } = useTranslation()
  const names = useRead(`names:${state.metric}`, () => source.labelNames(state.metric), NO_NAMES)
  const others = state.labels.filter((_, i) => i !== index)
  const othersKey = others.map((l) => `${l.label}${l.op}${l.value}`).join(',')
  const values = useRead(`values:${state.metric}:${filter.label}:${othersKey}`, () => source.labelValues(filter.label, state.metric, others), NO_NAMES)
  const set = (patch: Partial<LabelFilter>) => onChange(setLabel(state, index, { ...filter, ...patch }))
  const usedNames = new Set(others.map((l) => l.label))
  const nameItems: PickerItem[] = names.answer.items.filter((n) => !usedNames.has(n)).map((n) => ({ value: n, label: n }))
  const valueItems: PickerItem[] = values.answer.items.map((v) => ({ value: v, label: v }))
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid={`${testId}-label`}>
      <SearchPicker
        items={nameItems} value={filter.label} onPick={(v) => set({ label: v, value: v === filter.label ? filter.value : '' })}
        placeholder={t('dashboards.builder.labelName')} searchPlaceholder={t('dashboards.builder.search')} ariaLabel={t('dashboards.builder.labelName')}
        emptyText={names.answer.failed ? t('dashboards.builder.readFailed', { reason: names.answer.failed }) : t('dashboards.builder.noNames')}
        custom={(text) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(text) ? { value: text, label: text, hint: t('dashboards.builder.useTyped') } : null)}
        note={listNote(t, names.answer)}
        onOpen={names.request} loading={names.loading} disabled={disabled} className="w-40" testId={`${testId}-label-name`}
      />
      <CustomDropdown
        options={MATCH_OPS.map((o) => ({ value: o, label: o, listHint: t(`dashboards.builder.matchOp.${o === '=' ? 'eq' : o === '!=' ? 'ne' : o === '=~' ? 're' : 'nre'}`) }))}
        value={filter.op} onChange={(v) => set({ op: v as MatchOp })} size="sm" disabled={disabled} className="w-20" testId={`${testId}-label-op`} ariaLabel={t('dashboards.builder.matcher')}
      />
      <SearchPicker
        items={valueItems} value={filter.value} onPick={(v) => set({ value: v })}
        placeholder={t('dashboards.builder.labelValue')} searchPlaceholder={t('dashboards.builder.search')} ariaLabel={t('dashboards.builder.labelValue')}
        emptyText={values.answer.failed ? t('dashboards.builder.readFailed', { reason: values.answer.failed }) : t('dashboards.builder.noValues')}
        note={listNote(t, values.answer)}
        custom={(text) => ({ value: text, label: text, hint: t('dashboards.builder.useTyped') })}
        onOpen={() => { if (filter.label) values.request() }} loading={values.loading} disabled={disabled || !filter.label} className="w-48" testId={`${testId}-label-value`}
      />
      <button type="button" onClick={() => onChange(removeLabel(state, index))} disabled={disabled} className="btn-row" aria-label={t('dashboards.builder.removeLabel')} data-testid={`${testId}-label-remove`}>
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}

function ParamField({ spec, value, onChange, disabled }: { spec: { name: string; type: 'range' | 'number' | 'operator' }; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const { t } = useTranslation()
  const label = t(`dashboards.builder.param.${spec.name}`)
  if (spec.type === 'operator') {
    return <CustomDropdown options={SCALAR_OPERATORS.map((o) => ({ value: o, label: o }))} value={value} onChange={onChange} size="sm" disabled={disabled} className="w-20" ariaLabel={label} />
  }
  if (spec.type === 'range') {
    return (
      <SearchPicker
        items={RANGE_CHOICES.map((r) => ({ value: r, label: r, detail: r.startsWith('$') ? t(`dashboards.builder.rangeVar.${r.slice(3)}`) : undefined }))}
        value={value} onPick={onChange} placeholder={label} searchPlaceholder={t('dashboards.builder.rangePlaceholder')} ariaLabel={label}
        emptyText={t('dashboards.builder.rangeEmpty')} custom={(text) => (RANGE_TEXT.test(text) ? { value: text, label: text, hint: t('dashboards.builder.useTyped') } : null)}
        disabled={disabled} className="w-40"
      />
    )
  }
  const bad = value !== '' && !NUMBER_TEXT.test(value)
  return (
    <input
      value={value} onChange={(e) => onChange(e.target.value)} placeholder={label} aria-label={label} aria-invalid={bad || undefined} disabled={disabled} spellCheck={false}
      className={`${inputClass} w-24 ${bad ? 'border-notice-text-failed' : ''}`}
    />
  )
}

function OperationCard({ op, index, count, state, onChange, source, disabled, testId }: { op: Operation; index: number; count: number; state: BuilderState; onChange: (next: BuilderState) => void; source: BuilderSource; disabled?: boolean; testId: string }) {
  const { t } = useTranslation()
  const spec = specOf(op.id)
  const names = useRead(`names:${state.metric}`, () => source.labelNames(state.metric), NO_NAMES)
  if (!spec) return null
  const set = (next: Operation) => onChange(setOperation(state, index, next))
  const grouping = spec.kind === 'aggregation' || !!spec.grouped
  const title = spec.kind === 'scalar' ? t('dashboards.builder.op.scalar') : spec.kind === 'query' ? t('dashboards.builder.op.query') : op.id
  const groupLabels = op.labels ?? []
  const swaps = swapChoices(op.id)
  return (
    <div className="space-y-2 rounded-lg border border-hairline bg-slate-800 p-3" data-testid={`${testId}-op`} data-op={op.id}>
      <div className="flex items-center justify-between gap-2">
        {swaps.length > 1 ? (
          <CustomDropdown
            options={swaps.map((id) => ({ value: id, label: id }))} value={op.id} onChange={(v) => set(swapOperation(op, v))} size="sm" disabled={disabled}
            className="w-52" ariaLabel={t('dashboards.builder.swapOperation', { name: op.id })} testId={`${testId}-op-swap`}
          />
        ) : (
          <span className="font-mono text-xs font-semibold text-ink">{title}</span>
        )}
        <span className="flex items-center gap-1">
          <button type="button" className="btn-row" disabled={disabled || index === 0} onClick={() => onChange(moveOperation(state, index, -1))} aria-label={t('dashboards.builder.moveUp')}><ArrowUp className="h-3.5 w-3.5" /></button>
          <button type="button" className="btn-row" disabled={disabled || index === count - 1} onClick={() => onChange(moveOperation(state, index, 1))} aria-label={t('dashboards.builder.moveDown')}><ArrowDown className="h-3.5 w-3.5" /></button>
          <button type="button" className="btn-row" disabled={disabled} onClick={() => onChange(removeOperation(state, index))} aria-label={t('dashboards.builder.removeOperation', { name: title })} data-testid={`${testId}-op-remove`}><X className="h-3.5 w-3.5" /></button>
        </span>
      </div>
      {spec.params.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {spec.params.map((p, i) => (
            <ParamField key={p.name} spec={p} value={op.params[i] ?? p.default} disabled={disabled} onChange={(v) => { const params = spec.params.map((q, j) => op.params[j] ?? q.default); params[i] = v; set({ ...op, params }) }} />
          ))}
        </div>
      )}
      {grouping && (
        <div className="flex flex-wrap items-center gap-2">
          <CustomDropdown
            options={[{ value: 'by', label: 'by' }, { value: 'without', label: 'without' }]} value={op.without ? 'without' : 'by'} size="sm" disabled={disabled} className="w-28" ariaLabel={t('dashboards.builder.grouping')}
            onChange={(v) => set({ ...op, without: v === 'without' ? true : undefined })}
          />
          {groupLabels.map((l) => (
            <span key={l} className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-slate-700 pl-2 font-mono text-xs text-ink">
              {l}
              <button type="button" className="px-1 text-slate-400 hover:text-ink" disabled={disabled} onClick={() => set({ ...op, labels: groupLabels.filter((x) => x !== l) })} aria-label={t('dashboards.builder.removeGroupLabel', { label: l })}><X className="h-3 w-3" /></button>
            </span>
          ))}
          <SearchPicker
            items={names.answer.items.filter((n) => !groupLabels.includes(n)).map((n) => ({ value: n, label: n }))} value="" onPick={(v) => set({ ...op, labels: [...groupLabels, v] })}
            placeholder={t('dashboards.builder.addGroupLabel')} searchPlaceholder={t('dashboards.builder.search')} ariaLabel={t('dashboards.builder.addGroupLabel')}
            emptyText={names.answer.failed ? t('dashboards.builder.readFailed', { reason: names.answer.failed }) : t('dashboards.builder.noNames')}
            custom={(text) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(text) && !groupLabels.includes(text) ? { value: text, label: text, hint: t('dashboards.builder.useTyped') } : null)}
            note={listNote(t, names.answer)}
            onOpen={names.request} loading={names.loading} disabled={disabled} className="w-40"
          />
        </div>
      )}
      {spec.kind === 'query' && op.nested && (
        <div className="border-l-2 border-hairline pl-3">
          <StateEditor state={op.nested} onChange={(nested) => set({ ...op, nested })} source={source} depth={1} disabled={disabled} testId={`${testId}-nested`} />
        </div>
      )}
    </div>
  )
}

function StateEditor({ state, onChange, source, depth, onMetric, seriesCounts, disabled, testId }: EditorProps) {
  const { t } = useTranslation()
  const [search, setSearch] = useState('')
  const [bySeries, setBySeries] = useState(false)
  const settled = useDebounced(search, SEARCH_DEBOUNCE_MS)
  const list = useRead(`metrics:${settled}`, () => source.metrics(settled), NO_METRICS)
  const own = useRead(`metric:${state.metric}`, () => source.metrics(state.metric), NO_METRICS)
  useEffect(() => {
    if (state.metric) own.request()
    // the read is of the metric named, asked again when another is picked
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.metric])
  const info = [...list.answer.items, ...own.answer.items].find((m) => m.name === state.metric) ?? null
  const kind: MetricKind = metricKind(state.metric, info?.type)
  useEffect(() => {
    onMetric?.(state.metric ? info ?? { name: state.metric } : null)
    // told again when the metric or what the store keeps of it changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.metric, info?.type, info?.unit])

  const counted = !!seriesCounts && seriesCounts.size > 0
  const metricItems: PickerItem[] = orderBySeries(list.answer.items, counted && bySeries ? seriesCounts : undefined)
    .map((m) => ({ value: m.name, label: m.name, hint: counted && bySeries && seriesCounts?.has(m.name) ? t('dashboards.builder.seriesCount', { count: seriesCounts.get(m.name) }) : m.type, detail: m.help }))
  const hints = suggestOperations(kind, state)
  const rangeAtFront = !!state.operations[0] && isRangeOperation(state.operations[0])
  const addable = OPERATIONS.filter((s) => !(s.kind === 'range' && rangeAtFront) && !(s.kind === 'query' && (depth > 0 || !state.metric)) && !hints.some((h) => h.id === s.id))
  const opItems: PickerItem[] = [
    ...hints.filter((h) => !(specOf(h.id)?.kind === 'range' && rangeAtFront) && !(h.id === 'query' && depth > 0)).map((h): PickerItem => ({ value: h.id, label: h.id === 'query' ? t('dashboards.builder.op.query') : h.id, detail: t(`dashboards.builder.hint.${h.reason}`), group: 'recommended', recommended: true })),
    ...addable.map((s): PickerItem => ({ value: s.id, label: s.id === 'scalar' ? t('dashboards.builder.op.scalar') : s.id === 'query' ? t('dashboards.builder.op.query') : s.id, group: s.group })),
  ]
  const pickOperation = (id: string) => {
    let next = addOperation(state, id)
    const preset = hints.find((h) => h.id === id)?.labels
    if (preset && next.operations.length) {
      const at = next.operations.length - 1
      next = setOperation(next, at, { ...next.operations[at], labels: preset })
    }
    onChange(next)
  }
  const warns = warnings(state, kind)
  const startable = depth === 0 && !state.metric && state.labels.length === 0 && state.operations.length === 0
  const startWith = (expr: string) => {
    const read = analyze(expr)
    if (read.ok) onChange(read.state)
  }

  return (
    <div className="space-y-4" data-testid={testId}>
      <Section
        title={t('dashboards.builder.metric')}
        action={startable ? (
          <SearchPicker
            items={START_PATTERNS.map((p): PickerItem => ({ value: p.id, label: t(`dashboards.builder.pattern.${p.id}.name`), detail: t(`dashboards.builder.pattern.${p.id}.hint`) }))}
            value="" onPick={(id) => { const p = START_PATTERNS.find((x) => x.id === id); if (p) startWith(p.expr) }}
            placeholder={t('dashboards.builder.startPattern')} searchPlaceholder={t('dashboards.builder.search')} ariaLabel={t('dashboards.builder.startPattern')}
            emptyText={t('dashboards.builder.noOperations')} disabled={disabled} className="w-48" testId={`${testId}-start-pattern`}
          />
        ) : undefined}
      >
        <SearchPicker
          items={metricItems} remote value={state.metric} onPick={(v) => onChange({ ...state, metric: v })}
          placeholder={t('dashboards.builder.pickMetric')} searchPlaceholder={t('dashboards.builder.searchMetric')} ariaLabel={t('dashboards.builder.metric')}
          onSearch={setSearch} onOpen={list.request} loading={list.loading || search !== settled}
          emptyText={list.answer.failed ? t('dashboards.builder.readFailed', { reason: list.answer.failed }) : t('dashboards.builder.noMetrics')}
          note={listNote(t, list.answer, 'dashboards.builder.metricsCut')}
          custom={(text) => (/^[A-Za-z_:][A-Za-z0-9_:]*$/.test(text) && !list.answer.items.some((m) => m.name === text) ? { value: text, label: text, hint: t('dashboards.builder.useTyped') } : null)}
          disabled={disabled} testId={`${testId}-metric`} className="max-w-xl"
        />
        {counted && (
          <Toggle on={bySeries} onChange={setBySeries} hint={t('dashboards.builder.bySeriesHint')} testId={`${testId}-by-series`}>{t('dashboards.builder.bySeries')}</Toggle>
        )}
        {state.metric && (info?.help || info?.type) && (
          <p className="text-xs text-slate-400" data-testid={`${testId}-metric-info`}>{[info?.type ? t(`dashboards.builder.kind.${kind}`) : '', info?.help].filter(Boolean).join(' · ')}</p>
        )}
      </Section>

      <Section
        title={t('dashboards.builder.labels')}
        action={<button type="button" className="btn-row" disabled={disabled || !state.metric} onClick={() => onChange(addLabel(state))} data-testid={`${testId}-add-label`}><Plus className="mr-1 inline h-3.5 w-3.5" />{t('dashboards.builder.addLabel')}</button>}
      >
        {state.labels.length === 0 && <p className="text-xs text-slate-400">{t('dashboards.builder.noLabels')}</p>}
        {state.labels.map((l, i) => <LabelRow key={i} filter={l} state={state} index={i} onChange={onChange} source={source} disabled={disabled} testId={testId} />)}
      </Section>

      <Section
        title={t('dashboards.builder.operations')}
        action={
          <SearchPicker
            items={opItems} value="" onPick={pickOperation} placeholder={t('dashboards.builder.addOperation')} searchPlaceholder={t('dashboards.builder.searchOperation')}
            ariaLabel={t('dashboards.builder.addOperation')} groupLabel={(g) => t(`dashboards.builder.group.${g}`)} emptyText={t('dashboards.builder.noOperations')}
            disabled={disabled || !state.metric} className="w-48" testId={`${testId}-add-operation`}
          />
        }
      >
        {state.operations.length === 0 && <p className="text-xs text-slate-400">{t('dashboards.builder.noOperationsYet')}</p>}
        {state.operations.map((op, i) => <OperationCard key={`${i}:${op.id}`} op={op} index={i} count={state.operations.length} state={state} onChange={onChange} source={source} disabled={disabled} testId={testId} />)}
      </Section>

      {warns.length > 0 && (
        <ul className="space-y-1" data-testid={`${testId}-warnings`}>
          {warns.map((w, i) => <li key={i} className="text-xs text-notice-text-warning">{t(`dashboards.builder.warning.${w.code}`)}</li>)}
        </ul>
      )}
    </div>
  )
}

function previewText(a: PreviewAnswer, t: (key: string, o?: Record<string, unknown>) => string): string {
  if (a.failed) return t(a.failed === 'budget' ? 'dashboards.builder.previewBudget' : 'dashboards.builder.previewFailed', { reason: a.failed })
  const first = typeof a.sample === 'number' ? ` · ${a.sample}` : ''
  return `${t('dashboards.builder.previewSeries', { count: a.series })}${first}`
}

function Explain({ state, source, resolve }: { state: BuilderState; source?: BuilderSource; resolve?: (expr: string) => string }) {
  const { t } = useTranslation()
  // each answer is of the query text it was asked for, asked only by the step's button; a query that changes asks nothing
  const [answers, setAnswers] = useState<Record<string, PreviewAnswer | 'loading'>>({})
  const steps = explain(state)
  if (!steps.length) return <p className="text-xs text-slate-400">{t('dashboards.builder.explainEmpty')}</p>
  const sends = stepQueries(state, resolve)
  const preview = source?.preview
  const ask = (query: string) => {
    if (!preview) return
    setAnswers((a) => ({ ...a, [query]: 'loading' }))
    void preview.call(source, query).then((answer) => setAnswers((a) => ({ ...a, [query]: answer })))
  }
  return (
    <>
    <ol className="list-decimal space-y-1 pl-5 text-xs text-ink" data-testid="prom-builder-explain">
      {steps.map((s, i) => {
        const query = preview ? sends[i] ?? '' : ''
        const answer = query ? answers[query] : undefined
        return (
          <li key={i}>
            {t(`dashboards.builder.explain.${s.key}`, s.params)}
            {s.group && ` ${t(`dashboards.builder.explain.group.${s.group.key}`, { labels: s.group.labels })}`}
            {query && (
              <span className="ml-2 inline-flex items-center gap-2">
                {answer === 'loading' ? (
                  <span className="text-slate-400" role="status">{t('dashboards.builder.previewLoading')}</span>
                ) : (
                  <button type="button" className="btn-row" onClick={() => ask(query)} data-testid={`prom-builder-explain-preview-${i}`}>{t('dashboards.builder.previewStep')}</button>
                )}
                {answer && answer !== 'loading' && <span className="text-slate-300" role="status" data-testid={`prom-builder-explain-answer-${i}`}>{previewText(answer, t as never)}</span>}
              </span>
            )}
          </li>
        )
      })}
    </ol>
    <div className="mt-1">
      <AskNote
        request={() => ({ task: 'explain_more', note: explainMoreNote({ query: isComplete(state) ? render(state) : '', steps, metricKind: metricKind(state.metric), warnings: warnings(state, metricKind(state.metric)).map((w) => w.code) }) })}
        label={t('dashboards.ai.cells.explainMore')} testId="prom-builder-explain-ai"
      />
    </div>
    </>
  )
}

/**
 * The Prometheus query as a form — a metric from the store's list with its type and help, label names and values from
 * dropdowns, operations suited to the metric's kind — beside the same query as code. The text is the one truth: the
 * form reads it, and writes it again only after an edit in the form, so switching to code and back never changes a
 * query nobody edited. A query the form cannot hold stays code, with the reason beside it.
 */
export default function PromQueryBuilder({ value, onChange, onRun, source, completion, mode, onModeChange, onMetric, resolve, seriesCounts, disabled, testId = 'prom-builder' }: Props) {
  const { t } = useTranslation()
  const [ownMode, setOwnMode] = useState<BuilderMode>('builder')
  const [explaining, setExplaining] = useState(false)
  // what the form holds that the text cannot yet: no metric picked, or a second query still being made
  const [draft, setDraft] = useState<BuilderState | null>(null)
  const written = useRef(value)
  useEffect(() => {
    if (value !== written.current) {
      written.current = value
      setDraft(null)
    }
  }, [value])

  const chosen = mode ?? ownMode
  const analysis = useMemo(() => analyze(value), [value])
  const held: BuilderState | null = draft ?? (analysis.ok ? analysis.state : analysis.reason.code === 'empty' ? emptyState() : null)
  const reason = analysis.ok || draft ? null : analysis.reason.code === 'empty' ? null : analysis.reason
  const effective: BuilderMode = chosen === 'builder' && held ? 'builder' : 'code'

  const setMode = (m: BuilderMode) => {
    if (onModeChange) onModeChange(m)
    else setOwnMode(m)
  }
  const edit = (next: BuilderState) => {
    if (isComplete(next)) {
      const text = render(next)
      written.current = text
      // a state the text holds whole is read back from the text; one it cannot (no metric yet, a number being typed) is kept as it is
      setDraft(analyze(text).ok ? null : next)
      onChange(text)
    } else {
      setDraft(next)
    }
  }

  const switchClass = (on: boolean) => `h-8 px-3 text-xs font-medium transition-colors border-b-2 ${on ? 'border-primary-400 bg-slate-600 text-ink' : 'border-transparent text-slate-400 hover:text-ink'}`
  return (
    <div className="space-y-3" data-testid={testId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label={t('dashboards.builder.mode')} className="inline-flex overflow-hidden rounded-lg border border-control bg-slate-700">
          <button type="button" aria-pressed={effective === 'builder'} disabled={disabled || !held} title={!held ? t('dashboards.builder.cannotBuild') : undefined} onClick={() => setMode('builder')} className={`${switchClass(effective === 'builder')} disabled:cursor-not-allowed disabled:opacity-50`} data-testid={`${testId}-mode-builder`}>
            {t('dashboards.builder.modeBuilder')}
          </button>
          <button type="button" aria-pressed={effective === 'code'} disabled={disabled} onClick={() => setMode('code')} className={switchClass(effective === 'code')} data-testid={`${testId}-mode-code`}>
            {t('dashboards.builder.modeCode')}
          </button>
        </div>
        {held && (
          <button type="button" role="switch" aria-checked={explaining} onClick={() => setExplaining(!explaining)} className="inline-flex items-center gap-2 text-xs text-ink" data-testid={`${testId}-explain-toggle`}>
            <span className={`inline-flex h-5 w-9 items-center rounded-full border border-control px-0.5 transition-colors ${explaining ? 'bg-primary-500' : 'bg-slate-700'}`}>
              <span className={`h-3.5 w-3.5 rounded-full bg-white transition-transform motion-reduce:transition-none ${explaining ? 'translate-x-4' : ''}`} />
            </span>
            {t('dashboards.builder.explainToggle')}
          </button>
        )}
      </div>

      {reason && (
        <p role="note" className="text-xs text-ink" data-testid={`${testId}-unsupported`} data-code={reason.code}>
          {t(`dashboards.builder.unsupported.${reason.code}`, { detail: reason.detail ?? '' })}
        </p>
      )}

      {effective === 'builder' && held ? (
        <>
          <StateEditor state={held} onChange={edit} source={source} depth={0} onMetric={onMetric} seriesCounts={seriesCounts} disabled={disabled} testId={`${testId}-form`} />
          <div className="rounded-lg border border-hairline bg-slate-800 px-3 py-2">
            <div className="mb-1 text-xs font-semibold text-slate-400">{t('dashboards.builder.query')}</div>
            <code className="block break-all font-mono text-xs text-ink" data-testid={`${testId}-query`}>{isComplete(held) ? render(held) || '—' : value || '—'}</code>
          </div>
          {explaining && <Explain state={held} source={source} resolve={resolve} />}
        </>
      ) : (
        <>
          <QueryEditor
            store="prometheus" value={value} onChange={onChange} onRun={onRun} source={completion} label={t('dashboards.explore.query')}
            placeholderLead={t('dashboards.explore.queryLead.prometheus')} placeholderExample={t('dashboards.explore.queryExample.prometheus')}
            hint={t('dashboards.explore.keys')} testId={`${testId}-code`} minLines={2}
          />
          {explaining && held && <Explain state={held} source={source} resolve={resolve} />}
        </>
      )}
    </div>
  )
}
