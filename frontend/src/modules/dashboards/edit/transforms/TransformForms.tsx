import { useTranslation } from 'react-i18next'
import { Plus, X } from 'lucide-react'

import { REDUCER_IDS } from '../../transforms/reducers'
import { stringToJsRegex } from '../../transforms/pattern'
import { APPLY_TO_IDS } from '../../transforms/configFromData'
import { fieldName, type Table } from '../../transforms/types'
import type { TransformRow } from '../draft'
import { FieldSelect, Segmented, Toggle } from '../controls'
import { iconButtonClass, inputClass } from '../formText'
import { useSettledText } from './useSettledText'
import { COMMON_REDUCERS, FILTER_CONDITIONS, MAX_CONDITIONS, MAX_SORTS, optionsOf, organizedOrder, patchOptions } from './transformEdit'

// The six transformations with a form of their own, each over the options the engine reads. A form writes only its own
// keys (`patchOptions`), so keys it does not know stay as an imported dashboard had them.

export interface FormProps {
  row: TransformRow
  onChange: (row: TransformRow) => void
  // the field names of the tables this step is given; none while the panel has read nothing
  fields: string[]
  // the tables themselves and the panel's query letters, for the two forms that name a query
  input?: Table[]
  refIds?: string[]
}

type Opts = Record<string, unknown>
const rec = (v: unknown): Opts => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Opts) : {})
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : '')


/** A text box that writes its text to the form 300 ms after the typing stops, so a key does not run the step again. */
function DebouncedText({ value, onCommit, label, placeholder, testId }: { value: string; onCommit: (text: string) => void; label: string; placeholder?: string; testId?: string }) {
  const { text, setText, flush } = useSettledText(value, onCommit)
  return <input type="text" aria-label={label} value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} onBlur={flush} className={inputClass} data-testid={testId} />
}

/** A field of the tables, chosen from the names they hold; a text box while none are known. */
function FieldPick({ value, fields, onChange, label, testId }: { value: string; fields: string[]; onChange: (name: string) => void; label: string; testId?: string }) {
  if (fields.length === 0) return <DebouncedText value={value} onCommit={onChange} label={label} testId={testId} />
  const names = value && !fields.includes(value) ? [value, ...fields] : fields
  return <FieldSelect value={value} onChange={onChange} ariaLabel={label} testId={testId} placeholder={label} options={names.map((n) => ({ value: n, label: n }))} />
}

const Line = ({ children }: { children: React.ReactNode }) => <div className="flex flex-wrap items-center gap-2">{children}</div>

function Label({ children }: { children: React.ReactNode }) {
  return <p className="text-xs font-semibold text-ink">{children}</p>
}

export function ReduceForm({ row, onChange }: FormProps) {
  const { t } = useTranslation()
  const o = optionsOf(row) ?? {}
  const mode = o.mode === 'reduceFields' ? 'reduceFields' : 'seriesToRows'
  const reducers = list(o.reducers).filter((r): r is string => typeof r === 'string')
  const patternKey = 'pattern' in rec(o.fields) && !('options' in rec(o.fields)) ? 'pattern' : 'options'
  const pattern = str(rec(o.fields)[patternKey])
  const bad = pattern !== '' && stringToJsRegex(pattern) === null
  const toggle = (id: string) => onChange(patchOptions(row, { reducers: reducers.includes(id) ? reducers.filter((r) => r !== id) : [...reducers, id] }))
  const more = REDUCER_IDS.filter((r) => !COMMON_REDUCERS.includes(r) && !reducers.includes(r))
  return (
    <div className="flex flex-col gap-2" data-testid="xform-reduce">
      <Segmented label={t('dashboards.edit.xform.mode')} value={mode} onChange={(v) => onChange(patchOptions(row, { mode: v }))} options={[{ value: 'seriesToRows', label: t('dashboards.edit.xform.seriesToRows') }, { value: 'reduceFields', label: t('dashboards.edit.xform.reduceFields') }]} />
      <Label>{t('dashboards.edit.xform.calculations')}</Label>
      <Line>
        {[...COMMON_REDUCERS, ...reducers.filter((r) => !COMMON_REDUCERS.includes(r))].map((id) => (
          <button key={id} type="button" aria-pressed={reducers.includes(id)} onClick={() => toggle(id)} className="h-8 rounded-lg border border-control bg-slate-700 px-2.5 text-xs text-slate-400 hover:text-ink focus-visible:outline-2 focus-visible:outline-primary-400 aria-pressed:bg-slate-600 aria-pressed:text-ink aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-primary-400" data-testid={`xform-reducer-${id}`}>{id}</button>
        ))}
        <FieldSelect value="" onChange={(v) => v && toggle(v)} ariaLabel={t('dashboards.edit.xform.moreCalculations')} placeholder={t('dashboards.edit.xform.moreCalculations')} options={more.map((r) => ({ value: r, label: r }))} />
      </Line>
      <Label>{t('dashboards.edit.xform.fieldsPattern')}</Label>
      <DebouncedText value={pattern} onCommit={(v) => onChange(patchOptions(row, { fields: v ? { ...rec(o.fields), [patternKey]: v } : undefined }))} label={t('dashboards.edit.xform.fieldsPattern')} placeholder={t('dashboards.edit.xform.fieldsPatternHint')} testId="xform-reduce-fields" />
      {bad && <p className="text-xs text-notice-text-failed" data-testid="xform-reduce-regexp">{t('dashboards.edit.problem.regexp')}</p>}
      {mode === 'reduceFields'
        ? <Toggle on={o.includeTimeField === true} onChange={(on) => onChange(patchOptions(row, { includeTimeField: on ? true : undefined }))}>{t('dashboards.edit.xform.includeTime')}</Toggle>
        : <Toggle on={o.labelsToFields === true} onChange={(on) => onChange(patchOptions(row, { labelsToFields: on ? true : undefined }))}>{t('dashboards.edit.xform.labelsToFields')}</Toggle>}
    </div>
  )
}

export function OrganizeForm({ row, onChange, fields }: FormProps) {
  const { t } = useTranslation()
  const o = optionsOf(row) ?? {}
  const exclude = rec(o.excludeByName)
  const names = rec(o.renameByName)
  const index = rec(o.indexByName)
  const shown = organizedOrder(fields, index)
  const gone = [...new Set([...Object.keys(exclude), ...Object.keys(names), ...Object.keys(index)])].filter((n) => !fields.includes(n))
  const setName = (n: string, v: string) => onChange(patchOptions(row, { renameByName: { ...Object.fromEntries(Object.entries(names).filter(([k]) => k !== n)), ...(v ? { [n]: v } : {}) } }))
  const setShown = (n: string, on: boolean) => onChange(patchOptions(row, { excludeByName: { ...Object.fromEntries(Object.entries(exclude).filter(([k]) => k !== n)), ...(on ? {} : { [n]: true }) } }))
  const move = (n: string, by: -1 | 1) => {
    const at = shown.indexOf(n)
    const to = at + by
    if (to < 0 || to >= shown.length) return
    const next = [...shown]
    ;[next[at], next[to]] = [next[to], next[at]]
    onChange(patchOptions(row, { indexByName: { ...index, ...Object.fromEntries(next.map((x, i) => [x, i])) } }))
  }
  if (fields.length === 0 && gone.length === 0) return <p className="text-xs text-slate-400" data-testid="xform-organize-empty">{t('dashboards.edit.xform.noFields')}</p>
  return (
    <ul className="flex flex-col gap-1" data-testid="xform-organize">
      {shown.map((n, i) => (
        <li key={n} className="flex items-center gap-2" data-testid="xform-organize-row">
          <Toggle on={exclude[n] !== true} onChange={(on) => setShown(n, on)}><span className="sr-only">{t('dashboards.edit.xform.show', { name: n })}</span></Toggle>
          <span className="w-40 min-w-0 shrink-0 truncate text-xs text-ink" title={n}>{n}</span>
          <DebouncedText value={str(names[n])} onCommit={(v) => setName(n, v)} label={t('dashboards.edit.xform.renameTo', { name: n })} placeholder={t('dashboards.edit.xform.renamePlaceholder')} />
          {i > 0 && <button type="button" className={iconButtonClass} aria-label={t('dashboards.edit.xform.up', { name: n })} onClick={() => move(n, -1)}>↑</button>}
          {i < shown.length - 1 && <button type="button" className={iconButtonClass} aria-label={t('dashboards.edit.xform.down', { name: n })} onClick={() => move(n, 1)}>↓</button>}
        </li>
      ))}
      {gone.map((n) => (
        <li key={`gone-${n}`} className="text-xs text-slate-400" data-testid="xform-organize-gone">{n} ({t('dashboards.edit.xform.notInInput')})</li>
      ))}
    </ul>
  )
}

export function MergeForm() {
  const { t } = useTranslation()
  return <p className="text-xs text-slate-400" data-testid="xform-merge">{t('dashboards.edit.xform.mergeText')}</p>
}

const CALC_MODES = ['reduceRow', 'binary', 'unary', 'index']
const BINARY_OPS = ['+', '-', '*', '/', '%', '^']
const UNARY_OPS = ['abs', 'exp', 'ln', 'floor', 'ceil']
const NUMBER = '\u0000number'

function Operand({ spec, fields, onChange, label }: { spec: unknown; fields: string[]; onChange: (spec: Opts) => void; label: string }) {
  const { t } = useTranslation()
  const s = rec(spec)
  const name = str(rec(s.matcher).options)
  const isNumber = name === '' && 'fixed' in s
  const fieldSpec = (n: string) => ({ matcher: { id: 'byName', options: n } })
  const names = name && !fields.includes(name) ? [name, ...fields] : fields
  return (
    <Line>
      <FieldSelect value={isNumber ? NUMBER : name} onChange={(v) => onChange(v === NUMBER ? { fixed: '0' } : fieldSpec(v))} ariaLabel={label} placeholder={label}
        options={[{ value: NUMBER, label: t('dashboards.edit.xform.number') }, ...names.map((n) => ({ value: n, label: n }))]} />
      {isNumber && <DebouncedText value={String(s.fixed ?? '')} onCommit={(v) => onChange({ fixed: v })} label={`${label} ${t('dashboards.edit.xform.number')}`} />}
      {!isNumber && fields.length === 0 && <DebouncedText value={name} onCommit={(v) => onChange(fieldSpec(v))} label={label} />}
    </Line>
  )
}

export function CalculateFieldForm({ row, onChange, fields }: FormProps) {
  const { t } = useTranslation()
  const o = optionsOf(row) ?? {}
  const mode = typeof o.mode === 'string' ? o.mode : 'reduceRow'
  const known = CALC_MODES.includes(mode)
  const binary = rec(o.binary)
  const unary = rec(o.unary)
  const reduce = rec(o.reduce)
  return (
    <div className="flex flex-col gap-2" data-testid="xform-calc">
      <Line>
        <FieldSelect value={known ? mode : 'other'} onChange={(v) => v !== 'other' && onChange(patchOptions(row, { mode: v }))} ariaLabel={t('dashboards.edit.xform.mode')} testId="xform-calc-mode"
          options={[...CALC_MODES.map((m) => ({ value: m, label: t(`dashboards.edit.xform.calc.${m}`) })), ...(known ? [] : [{ value: 'other', label: mode }])]} />
        <DebouncedText value={str(o.alias)} onCommit={(v) => onChange(patchOptions(row, { alias: v || undefined }))} label={t('dashboards.edit.xform.alias')} placeholder={t('dashboards.edit.xform.alias')} testId="xform-calc-alias" />
      </Line>
      {mode === 'reduceRow' && (
        <FieldSelect value={str(reduce.reducer) || 'sum'} onChange={(v) => onChange(patchOptions(row, { reduce: { ...reduce, reducer: v } }))} ariaLabel={t('dashboards.edit.xform.calculations')}
          options={[...new Set([str(reduce.reducer) || 'sum', ...COMMON_REDUCERS])].map((r) => ({ value: r, label: r }))} />
      )}
      {mode === 'binary' && (
        <div className="flex flex-col gap-2">
          <Operand spec={binary.left} fields={fields} label={t('dashboards.edit.xform.left')} onChange={(s) => onChange(patchOptions(row, { binary: { ...binary, left: s } }))} />
          <FieldSelect value={str(binary.operator) || '+'} onChange={(v) => onChange(patchOptions(row, { binary: { ...binary, operator: v } }))} ariaLabel={t('dashboards.edit.xform.operator')} testId="xform-calc-operator" options={BINARY_OPS.map((x) => ({ value: x, label: x }))} />
          <Operand spec={binary.right} fields={fields} label={t('dashboards.edit.xform.right')} onChange={(s) => onChange(patchOptions(row, { binary: { ...binary, right: s } }))} />
        </div>
      )}
      {mode === 'unary' && (
        <Line>
          <FieldPick value={str(unary.fieldName)} fields={fields} label={t('dashboards.edit.xform.field')} onChange={(v) => onChange(patchOptions(row, { unary: { ...unary, fieldName: v } }))} />
          <FieldSelect value={str(unary.operator) || 'abs'} onChange={(v) => onChange(patchOptions(row, { unary: { ...unary, operator: v } }))} ariaLabel={t('dashboards.edit.xform.operator')} options={UNARY_OPS.map((x) => ({ value: x, label: x }))} />
        </Line>
      )}
      {mode === 'index' && <Toggle on={rec(o.index).asPercentile === true} onChange={(on) => onChange(patchOptions(row, { index: { ...rec(o.index), asPercentile: on ? true : undefined } }))}>{t('dashboards.edit.xform.asPercentile')}</Toggle>}
      {!known && <p className="text-xs text-slate-400" data-testid="xform-calc-json-only">{t('dashboards.edit.xform.calcJsonOnly')}</p>}
      <Toggle on={o.replaceFields === true} onChange={(on) => onChange(patchOptions(row, { replaceFields: on ? true : undefined }))}>{t('dashboards.edit.xform.replaceAll')}</Toggle>
    </div>
  )
}

export function FilterByValueForm({ row, onChange, fields }: FormProps) {
  const { t } = useTranslation()
  const o = optionsOf(row) ?? {}
  const filters = list(o.filters).map(rec)
  const set = (next: Opts[]) => onChange(patchOptions(row, { filters: next }))
  const edit = (i: number, change: Opts) => set(filters.map((f, j) => (j === i ? { ...f, ...change } : f)))
  const cfgOf = (f: Opts) => rec(f.config)
  const optsOf = (f: Opts) => rec(cfgOf(f).options)
  return (
    <div className="flex flex-col gap-2" data-testid="xform-filter">
      <Line>
        <Segmented label={t('dashboards.edit.xform.filterType')} value={o.type === 'exclude' ? 'exclude' : 'include'} onChange={(v) => onChange(patchOptions(row, { type: v }))} options={[{ value: 'include', label: t('dashboards.edit.xform.include') }, { value: 'exclude', label: t('dashboards.edit.xform.exclude') }]} />
        <Segmented label={t('dashboards.edit.xform.match')} value={o.match === 'all' ? 'all' : 'any'} onChange={(v) => onChange(patchOptions(row, { match: v }))} options={[{ value: 'any', label: t('dashboards.edit.xform.matchAny') }, { value: 'all', label: t('dashboards.edit.xform.matchAll') }]} />
      </Line>
      {filters.map((f, i) => {
        const id = str(cfgOf(f).id) || 'equal'
        const conditions = FILTER_CONDITIONS.includes(id) ? FILTER_CONDITIONS : [id, ...FILTER_CONDITIONS]
        return (
          <Line key={i}>
            <FieldPick value={str(f.fieldName)} fields={fields} label={t('dashboards.edit.xform.field')} onChange={(v) => edit(i, { fieldName: v })} />
            <FieldSelect value={id} onChange={(v) => edit(i, { config: { id: v, options: v === 'between' || v === 'range' ? { from: '', to: '' } : ['isNull', 'isNotNull'].includes(v) ? {} : { value: '' } } })} ariaLabel={t('dashboards.edit.xform.condition')} options={conditions.map((c) => ({ value: c, label: c }))} />
            {(id === 'between' || id === 'range') && (
              <>
                <DebouncedText value={String(optsOf(f).from ?? '')} onCommit={(v) => edit(i, { config: { id, options: { ...optsOf(f), from: v } } })} label={t('dashboards.edit.xform.from')} placeholder={t('dashboards.edit.xform.from')} />
                <DebouncedText value={String(optsOf(f).to ?? '')} onCommit={(v) => edit(i, { config: { id, options: { ...optsOf(f), to: v } } })} label={t('dashboards.edit.xform.to')} placeholder={t('dashboards.edit.xform.to')} />
              </>
            )}
            {!['between', 'range', 'isNull', 'isNotNull'].includes(id) && (
              <DebouncedText value={String(optsOf(f).value ?? '')} onCommit={(v) => edit(i, { config: { id, options: { ...optsOf(f), value: v } } })} label={t('dashboards.edit.xform.value')} placeholder={t('dashboards.edit.xform.value')} />
            )}
            <button type="button" className={iconButtonClass} aria-label={t('dashboards.edit.xform.removeCondition')} onClick={() => set(filters.filter((_, j) => j !== i))}><X aria-hidden className="h-4 w-4" /></button>
          </Line>
        )
      })}
      {filters.length < MAX_CONDITIONS && (
        <button type="button" className="btn-row self-start" onClick={() => set([...filters, { fieldName: fields[0] ?? '', config: { id: 'equal', options: { value: '' } } }])} data-testid="xform-filter-add">
          <Plus aria-hidden className="h-3.5 w-3.5" />{t('dashboards.edit.xform.addCondition')}
        </button>
      )}
    </div>
  )
}

export function SortByForm({ row, onChange, fields }: FormProps) {
  const { t } = useTranslation()
  const o = optionsOf(row) ?? {}
  const sorts = list(o.sort).map(rec)
  const set = (next: Opts[]) => onChange(patchOptions(row, { sort: next }))
  const edit = (i: number, change: Opts) => set(sorts.map((s, j) => (j === i ? { ...s, ...change } : s)))
  return (
    <div className="flex flex-col gap-2" data-testid="xform-sort">
      {sorts.map((s, i) => (
        <Line key={i}>
          <FieldPick value={str(s.field)} fields={fields} label={t('dashboards.edit.xform.field')} onChange={(v) => edit(i, { field: v })} />
          <Segmented label={t('dashboards.edit.xform.direction')} value={s.desc === true ? 'desc' : 'asc'} onChange={(v) => edit(i, { desc: v === 'desc' ? true : undefined })} options={[{ value: 'asc', label: t('dashboards.edit.xform.ascending') }, { value: 'desc', label: t('dashboards.edit.xform.descending') }]} />
          <button type="button" className={iconButtonClass} aria-label={t('dashboards.edit.xform.removeField')} onClick={() => set(sorts.filter((_, j) => j !== i))}><X aria-hidden className="h-4 w-4" /></button>
        </Line>
      ))}
      {sorts.length < MAX_SORTS && (
        <button type="button" className="btn-row self-start" onClick={() => set([...sorts, { field: fields[0] ?? '' }])} data-testid="xform-sort-add">
          <Plus aria-hidden className="h-3.5 w-3.5" />{t('dashboards.edit.xform.addField')}
        </button>
      )}
    </div>
  )
}

const without = (o: Opts, key: string): Opts => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key))

const CONFIG_USES = ['min', 'max', 'unit', 'decimals', 'noValue', 'threshold1', '__ignore']
const APPLY_TYPES = ['number', 'string', 'time', 'boolean']

export function ConfigFromDataForm({ row, onChange, input = [], refIds = [] }: FormProps) {
  const { t } = useTranslation()
  const o = optionsOf(row) ?? {}
  const refId = str(o.configRefId) || 'config'
  const queries = [...new Set([...refIds, ...input.map((x) => x.refId ?? '')].filter(Boolean))]
  const configNames = [...new Set(input.filter((x) => x.refId === refId).flatMap((x) => x.fields.map(fieldName)))]
  const mappings = list(o.mappings).map(rec)
  const apply = rec(o.applyTo)
  const applyId = str(apply.id) || 'byType'
  const set = (next: Opts[]) => onChange(patchOptions(row, { mappings: next }))
  const edit = (i: number, change: Opts) => set(mappings.map((m, j) => (j === i ? { ...m, ...change } : m)))
  const setApply = (id: string, options?: string) => onChange(patchOptions(row, { applyTo: { id, ...(options ? { options } : {}) } }))
  return (
    <div className="flex flex-col gap-2" data-testid="xform-config">
      <Line>
        <Label>{t('dashboards.edit.xform.cfgQuery')}</Label>
        <FieldSelect value={refId} onChange={(v) => onChange(patchOptions(row, { configRefId: v }))} ariaLabel={t('dashboards.edit.xform.cfgQuery')} testId="xform-config-query"
          options={(queries.includes(refId) ? queries : [refId, ...queries]).map((q) => ({ value: q, label: q }))} />
      </Line>
      {queries.length > 0 && !queries.includes(refId) && <p className="text-xs text-notice-text-failed" data-testid="xform-config-noquery">{t('dashboards.edit.xform.cfgNoQuery', { refId })}</p>}
      <Line>
        <Label>{t('dashboards.edit.xform.applyTo')}</Label>
        <FieldSelect value={applyId} onChange={(v) => setApply(v)} ariaLabel={t('dashboards.edit.xform.applyTo')} testId="xform-config-apply"
          options={[...new Set([applyId, ...APPLY_TO_IDS])].map((id) => ({ value: id, label: t(`dashboards.edit.xform.${id === 'byType' ? 'cfgApplyType' : id === 'byName' ? 'cfgApplyName' : id === 'byFrameRefID' ? 'cfgApplyQuery' : 'cfgApplyValue'}`) }))} />
        {applyId === 'byType' && <FieldSelect value={str(apply.options) || 'number'} onChange={(v) => setApply('byType', v)} ariaLabel={t('dashboards.edit.xform.cfgApplyValue')} options={APPLY_TYPES.map((x) => ({ value: x, label: x }))} />}
        {applyId === 'byName' && <DebouncedText value={str(apply.options)} onCommit={(v) => setApply('byName', v)} label={t('dashboards.edit.xform.cfgApplyValue')} />}
        {applyId === 'byFrameRefID' && <FieldSelect value={str(apply.options)} onChange={(v) => setApply('byFrameRefID', v)} ariaLabel={t('dashboards.edit.xform.cfgApplyValue')} placeholder={t('dashboards.edit.xform.cfgApplyQuery')} options={queries.map((q) => ({ value: q, label: q }))} />}
      </Line>
      {!APPLY_TO_IDS.includes(applyId) && <p className="text-xs text-notice-text-failed" data-testid="xform-config-badapply">{t('dashboards.edit.xform.cfgBadApply')}</p>}
      {mappings.length === 0 && <p className="text-xs text-slate-400">{t('dashboards.edit.xform.cfgAuto')}</p>}
      {mappings.map((m, i) => {
        const key = str(m.handlerKey) || 'min'
        const color = str(rec(rec(m.handlerArguments).threshold).color)
        return (
          <Line key={i}>
            <FieldPick value={str(m.fieldName)} fields={configNames} label={t('dashboards.edit.xform.cfgField')} onChange={(v) => edit(i, { fieldName: v })} />
            <FieldSelect value={key} onChange={(v) => edit(i, { handlerKey: v })} ariaLabel={t('dashboards.edit.xform.cfgUseAs')} testId="xform-config-use"
              options={(CONFIG_USES.includes(key) ? CONFIG_USES : [key, ...CONFIG_USES]).map((u) => ({ value: u, label: CONFIG_USES.includes(u) ? t(`dashboards.edit.xform.cfgUse.${u}`) : u }))} />
            {key !== '__ignore' && (
              <FieldSelect value={str(m.reducerId) || 'lastNotNull'} onChange={(v) => edit(i, { reducerId: v })} ariaLabel={t('dashboards.edit.xform.cfgSelect')}
                options={[...new Set([str(m.reducerId) || 'lastNotNull', ...COMMON_REDUCERS])].map((r) => ({ value: r, label: r }))} />
            )}
            {key === 'threshold1' && (
              <DebouncedText value={color} onCommit={(v) => edit(i, { handlerArguments: v ? { ...rec(m.handlerArguments), threshold: { ...rec(rec(m.handlerArguments).threshold), color: v } } : without(rec(m.handlerArguments), 'threshold') })}
                label={t('dashboards.edit.xform.cfgThresholdColor')} placeholder="red" />
            )}
            <button type="button" className={iconButtonClass} aria-label={t('dashboards.edit.xform.cfgRemoveMapping')} onClick={() => set(mappings.filter((_, j) => j !== i))}><X aria-hidden className="h-4 w-4" /></button>
          </Line>
        )
      })}
      <button type="button" className="btn-row self-start" onClick={() => set([...mappings, { fieldName: configNames[0] ?? '', handlerKey: 'max', reducerId: 'lastNotNull' }])} data-testid="xform-config-add">
        <Plus aria-hidden className="h-3.5 w-3.5" />{t('dashboards.edit.xform.cfgAddMapping')}
      </button>
    </div>
  )
}

export function HeatmapForm({ row, onChange, input = [] }: FormProps) {
  const { t } = useTranslation()
  const o = optionsOf(row) ?? {}
  const x = rec(o.xBuckets)
  const y = rec(o.yBuckets)
  const scale = rec(y.scale)
  const scaleType = scale.type === 'log' || scale.type === 'symlog' ? scale.type : 'linear'
  const setX = (patch: Opts) => onChange(patchOptions(row, { xBuckets: { ...x, ...patch } }))
  const setY = (patch: Opts) => onChange(patchOptions(row, { yBuckets: { ...y, ...patch } }))
  const setScale = (patch: Opts) => setY({ scale: { ...scale, ...patch } })
  const modes = [{ value: 'size', label: t('dashboards.edit.xform.hmSize') }, { value: 'count', label: t('dashboards.edit.xform.hmCount') }]
  const noTime = input.length > 0 && !input.some((tb) => tb.fields.some((f) => f.type === 'time'))
  return (
    <div className="flex flex-col gap-2" data-testid="xform-heatmap">
      <Label>{t('dashboards.edit.xform.hmXBucket')}</Label>
      <Line>
        <Segmented label={t('dashboards.edit.xform.hmXBucket')} value={x.mode === 'count' ? 'count' : 'size'} onChange={(v) => setX({ mode: v })} options={modes} />
        <DebouncedText value={String(x.value ?? '')} onCommit={(v) => setX({ value: v || undefined })} label={t('dashboards.edit.xform.hmValue')} placeholder={x.mode === 'count' ? '2' : '15m'} testId="xform-heatmap-x" />
      </Line>
      <Label>{t('dashboards.edit.xform.hmYBucket')}</Label>
      <Line>
        <Segmented label={t('dashboards.edit.xform.hmScale')} value={scaleType} onChange={(v) => setScale({ type: v })}
          options={[{ value: 'linear', label: t('dashboards.edit.xform.hmLinear') }, { value: 'log', label: t('dashboards.edit.xform.hmLog') }, { value: 'symlog', label: t('dashboards.edit.xform.hmSymlog') }]} />
        {scaleType !== 'linear' && <Segmented label={t('dashboards.edit.xform.hmBase')} value={scale.log === 10 ? '10' : '2'} onChange={(v) => setScale({ log: Number(v) })} options={[{ value: '2', label: '2' }, { value: '10', label: '10' }]} />}
        {scaleType === 'symlog' && <DebouncedText value={String(scale.linearThreshold ?? '')} onCommit={(v) => setScale({ linearThreshold: v || undefined })} label={t('dashboards.edit.xform.hmThreshold')} placeholder="1" />}
      </Line>
      {scaleType === 'linear' && (
        <Line>
          <Segmented label={t('dashboards.edit.xform.hmYBucket')} value={y.mode === 'size' ? 'size' : 'count'} onChange={(v) => setY({ mode: v })} options={[...modes].reverse()} />
          <DebouncedText value={String(y.value ?? '')} onCommit={(v) => setY({ value: v || undefined })} label={t('dashboards.edit.xform.hmValue')} placeholder="20" testId="xform-heatmap-y" />
        </Line>
      )}
      {noTime && <p className="text-xs text-notice-text-failed" data-testid="xform-heatmap-notime">{t('dashboards.edit.xform.hmNoTime')}</p>}
    </div>
  )
}
