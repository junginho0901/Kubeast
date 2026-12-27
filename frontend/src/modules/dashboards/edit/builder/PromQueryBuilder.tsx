import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, Plus, X } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { Chip } from '@/components/ui/Chip'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import Select from '@/components/ui/Select'
import { Switch } from '@/components/ui/Switch'
import { TextField } from '@/components/ui/TextField'
import type { MetricInfo } from '../../api'
import QueryEditor from '../../explore/QueryEditor'
import type { CompletionSource } from '../../explore/source'
import SearchPicker from '../SearchPicker'
import type { PickerItem } from '../pickerList'
import { EXPR_SETTLE_MS, useDebounced } from '../useDebounced'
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

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-label-title text-fg-neutral-muted">{title}</h4>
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
  const names = useRead(`names:${source.at}:${state.metric}`, () => source.labelNames(state.metric), NO_NAMES)
  const others = state.labels.filter((_, i) => i !== index)
  const othersKey = others.map((l) => `${l.label}${l.op}${l.value}`).join(',')
  const values = useRead(`values:${source.at}:${state.metric}:${filter.label}:${othersKey}`, () => source.labelValues(filter.label, state.metric, others), NO_NAMES)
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
      <Select
        options={MATCH_OPS.map((o) => ({ value: o, label: o, listHint: t(`dashboards.builder.matchOp.${o === '=' ? 'eq' : o === '!=' ? 'ne' : o === '=~' ? 're' : 'nre'}`) }))}
        value={filter.op} onChange={(v) => set({ op: v as MatchOp })} size="small" disabled={disabled} className="w-20" testId={`${testId}-label-op`} ariaLabel={t('dashboards.builder.matcher')}
      />
      <SearchPicker
        items={valueItems} value={filter.value} onPick={(v) => set({ value: v })}
        placeholder={t('dashboards.builder.labelValue')} searchPlaceholder={t('dashboards.builder.search')} ariaLabel={t('dashboards.builder.labelValue')}
        emptyText={values.answer.failed ? t('dashboards.builder.readFailed', { reason: values.answer.failed }) : t('dashboards.builder.noValues')}
        note={listNote(t, values.answer)}
        custom={(text) => ({ value: text, label: text, hint: t('dashboards.builder.useTyped') })}
        onOpen={() => { if (filter.label) values.request() }} loading={values.loading} disabled={disabled || !filter.label} className="w-48" testId={`${testId}-label-value`}
      />
      <ActionButton size="xsmall" onClick={() => onChange(removeLabel(state, index))} disabled={disabled} aria-label={t('dashboards.builder.removeLabel')} data-testid={`${testId}-label-remove`}>
        <X className="h-3.5 w-3.5" />
      </ActionButton>
    </div>
  )
}

function ParamField({ spec, value, onChange, disabled }: { spec: { name: string; type: 'range' | 'number' | 'operator' }; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const { t } = useTranslation()
  const label = t(`dashboards.builder.param.${spec.name}`)
  if (spec.type === 'operator') {
    return <Select options={SCALAR_OPERATORS.map((o) => ({ value: o, label: o }))} value={value} onChange={onChange} size="small" disabled={disabled} className="w-20" ariaLabel={label} />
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
    <TextField
      size="small" value={value} onChange={(e) => onChange(e.target.value)} placeholder={label} aria-label={label} invalid={bad} disabled={disabled} spellCheck={false}
      className="w-24"
    />
  )
}

function OperationCard({ op, index, count, state, onChange, source, disabled, testId }: { op: Operation; index: number; count: number; state: BuilderState; onChange: (next: BuilderState) => void; source: BuilderSource; disabled?: boolean; testId: string }) {
  const { t } = useTranslation()
  const spec = specOf(op.id)
  const names = useRead(`names:${source.at}:${state.metric}`, () => source.labelNames(state.metric), NO_NAMES)
  if (!spec) return null
  const set = (next: Operation) => onChange(setOperation(state, index, next))
  const grouping = spec.kind === 'aggregation' || !!spec.grouped
  const title = spec.kind === 'scalar' ? t('dashboards.builder.op.scalar') : spec.kind === 'query' ? t('dashboards.builder.op.query') : op.id
  const groupLabels = op.labels ?? []
  const swaps = swapChoices(op.id)
  return (
    <Card padding="sm" className="space-y-2" data-testid={`${testId}-op`} data-op={op.id}>
      <div className="flex items-center justify-between gap-2">
        {swaps.length > 1 ? (
          <Select
            options={swaps.map((id) => ({ value: id, label: id }))} value={op.id} onChange={(v) => set(swapOperation(op, v))} size="small" disabled={disabled}
            className="w-52" ariaLabel={t('dashboards.builder.swapOperation', { name: op.id })} testId={`${testId}-op-swap`}
          />
        ) : (
          <span className="font-mono text-xs font-semibold text-fg-neutral">{title}</span>
        )}
        <span className="flex items-center gap-1">
          <ActionButton size="xsmall" disabled={disabled || index === 0} onClick={() => onChange(moveOperation(state, index, -1))} aria-label={t('dashboards.builder.moveUp')}><ArrowUp className="h-3.5 w-3.5" /></ActionButton>
          <ActionButton size="xsmall" disabled={disabled || index === count - 1} onClick={() => onChange(moveOperation(state, index, 1))} aria-label={t('dashboards.builder.moveDown')}><ArrowDown className="h-3.5 w-3.5" /></ActionButton>
          <ActionButton size="xsmall" disabled={disabled} onClick={() => onChange(removeOperation(state, index))} aria-label={t('dashboards.builder.removeOperation', { name: title })} data-testid={`${testId}-op-remove`}><X className="h-3.5 w-3.5" /></ActionButton>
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
          <Select
            options={[{ value: 'by', label: 'by' }, { value: 'without', label: 'without' }]} value={op.without ? 'without' : 'by'} size="small" disabled={disabled} className="w-28" ariaLabel={t('dashboards.builder.grouping')}
            onChange={(v) => set({ ...op, without: v === 'without' ? true : undefined })}
          />
          {groupLabels.map((l) => (
            <Chip key={l} className="font-mono" disabled={disabled} onRemove={() => set({ ...op, labels: groupLabels.filter((x) => x !== l) })} removeLabel={t('dashboards.builder.removeGroupLabel', { label: l })}>
              {l}
            </Chip>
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
        <div className="border-l-2 border-stroke-neutral-muted pl-3">
          <StateEditor state={op.nested} onChange={(nested) => set({ ...op, nested })} source={source} depth={1} disabled={disabled} testId={`${testId}-nested`} />
        </div>
      )}
    </Card>
  )
}

function StateEditor({ state, onChange, source, depth, onMetric, seriesCounts, disabled, testId }: EditorProps) {
  const { t } = useTranslation()
  const [search, setSearch] = useState('')
  const [bySeries, setBySeries] = useState(false)
  const settled = useDebounced(search, SEARCH_DEBOUNCE_MS)
  const list = useRead(`metrics:${source.at}:${settled}`, () => source.metrics(settled), NO_METRICS)
  const own = useRead(`metric:${source.at}:${state.metric}`, () => source.metrics(state.metric), NO_METRICS)
  useEffect(() => {
    if (state.metric) own.request()
    // the read is of the metric named, asked again when another is picked
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.metric])
  const info = [...list.answer.items, ...own.answer.items].find((m) => m.name === state.metric) ?? null
  const kind: MetricKind = metricKind(state.metric, info?.types_differ ? undefined : info?.type)
  useEffect(() => {
    onMetric?.(state.metric ? info ?? { name: state.metric } : null)
    // told again when the metric or what the store keeps of it changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.metric, info?.type, info?.types_differ, info?.unit])

  const counted = !!seriesCounts && seriesCounts.size > 0
  const metricItems: PickerItem[] = orderBySeries(list.answer.items, counted && bySeries ? seriesCounts : undefined)
    .map((m) => ({ value: m.name, label: m.name, hint: counted && bySeries && seriesCounts?.has(m.name) ? t('dashboards.builder.seriesCount', { count: seriesCounts.get(m.name) }) : m.types_differ ? t('dashboards.builder.typesDiffer') : m.type, detail: m.help }))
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
          <p className="text-xs text-fg-neutral-muted" data-testid={`${testId}-metric-info`}>{[info?.types_differ ? t('dashboards.builder.typesDiffer') : info?.type ? t(`dashboards.builder.kind.${kind}`) : '', info?.help].filter(Boolean).join(' · ')}</p>
        )}
      </Section>

      <Section
        title={t('dashboards.builder.labels')}
        action={<ActionButton size="xsmall" disabled={disabled || !state.metric} onClick={() => onChange(addLabel(state))} data-testid={`${testId}-add-label`}><Plus className="h-3.5 w-3.5" />{t('dashboards.builder.addLabel')}</ActionButton>}
      >
        {state.labels.length === 0 && <p className="text-xs text-fg-neutral-muted">{t('dashboards.builder.noLabels')}</p>}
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
        {state.operations.length === 0 && <p className="text-xs text-fg-neutral-muted">{t('dashboards.builder.noOperationsYet')}</p>}
        {state.operations.map((op, i) => <OperationCard key={`${i}:${op.id}`} op={op} index={i} count={state.operations.length} state={state} onChange={onChange} source={source} disabled={disabled} testId={testId} />)}
      </Section>

      {warns.length > 0 && (
        <ul className="space-y-1" data-testid={`${testId}-warnings`}>
          {warns.map((w, i) => <li key={i} className="text-xs text-fg-warning-contrast">{t(`dashboards.builder.warning.${w.code}`)}</li>)}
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
  // the store's type of the metric, for the note to the AI: read here, as the code box has no form beside it
  // a name typed in the code box is read once the typing stops, not on each letter
  const named = useDebounced(state.metric, EXPR_SETTLE_MS)
  const at = source?.at ?? ''
  const own = useRead(`metric:${at}:${named}`, () => (source && named ? source.metrics(named) : Promise.resolve(NO_METRICS)), NO_METRICS)
  useEffect(() => {
    if (named) own.request()
    // the read is of the metric named, asked again when another is picked, or another cluster or store
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [named, at])
  // an answer of an earlier key says nothing of this one
  const info = own.loading ? undefined : own.answer.items.find((m) => m.name === state.metric)
  const kind = metricKind(state.metric, info?.types_differ ? undefined : info?.type)
  // the note says only what the store says of the metric, never a type taken from how its name ends
  const stored = !info?.types_differ && !['', 'unknown', 'untyped'].includes((info?.type ?? '').toLowerCase())
  const noteKind = info?.types_differ ? 'differs between targets' : stored ? kind : undefined
  const steps = explain(state)
  if (!steps.length) return <p className="text-xs text-fg-neutral-muted">{t('dashboards.builder.explainEmpty')}</p>
  const sends = stepQueries(state, resolve)
  const preview = source?.preview
  const ask = (query: string) => {
    if (!preview) return
    setAnswers((a) => ({ ...a, [query]: 'loading' }))
    void preview.call(source, query).then((answer) => setAnswers((a) => ({ ...a, [query]: answer })))
  }
  return (
    <>
    <ol className="list-decimal space-y-1 pl-5 text-xs text-fg-neutral" data-testid="prom-builder-explain">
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
                  <span className="text-fg-neutral-muted" role="status">{t('dashboards.builder.previewLoading')}</span>
                ) : (
                  <ActionButton size="xsmall" onClick={() => ask(query)} data-testid={`prom-builder-explain-preview-${i}`}>{t('dashboards.builder.previewStep')}</ActionButton>
                )}
                {answer && answer !== 'loading' && <span className="text-fg-neutral" role="status" data-testid={`prom-builder-explain-answer-${i}`}>{previewText(answer, t as never)}</span>}
              </span>
            )}
          </li>
        )
      })}
    </ol>
    <div className="mt-1">
      <AskNote
        request={() => ({ task: 'explain_more', note: explainMoreNote({ query: isComplete(state) ? render(state) : '', steps, metricKind: noteKind, warnings: warnings(state, stored ? kind : 'unknown').map((w) => w.code) }) })}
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

  return (
    <div className="space-y-3" data-testid={testId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl<BuilderMode>
          activation="manual"
          aria-label={t('dashboards.builder.mode')}
          value={effective}
          onValueChange={setMode}
          options={[
            { value: 'builder', label: t('dashboards.builder.modeBuilder'), disabled: disabled || !held, title: !held ? t('dashboards.builder.cannotBuild') : undefined, testId: `${testId}-mode-builder` },
            { value: 'code', label: t('dashboards.builder.modeCode'), disabled, testId: `${testId}-mode-code` },
          ]}
        />
        {held && (
          <Switch checked={explaining} onCheckedChange={setExplaining} label={t('dashboards.builder.explainToggle')} data-testid={`${testId}-explain-toggle`} />
        )}
      </div>

      {reason && (
        <p role="note" className="text-xs text-fg-neutral" data-testid={`${testId}-unsupported`} data-code={reason.code}>
          {t(`dashboards.builder.unsupported.${reason.code}`, { detail: reason.detail ?? '' })}
        </p>
      )}

      {effective === 'builder' && held ? (
        <>
          <StateEditor state={held} onChange={edit} source={source} depth={0} onMetric={onMetric} seriesCounts={seriesCounts} disabled={disabled} testId={`${testId}-form`} />
          <Card padding="sm">
            <div className="mb-1 text-xs font-semibold text-fg-neutral-muted">{t('dashboards.builder.query')}</div>
            <code className="block break-all font-mono text-xs text-fg-neutral" data-testid={`${testId}-query`}>{isComplete(held) ? render(held) || '—' : value || '—'}</code>
          </Card>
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
