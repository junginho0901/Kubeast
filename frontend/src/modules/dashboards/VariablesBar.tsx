import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { ChevronDown, ChevronRight, RotateCcw, Rows3 } from 'lucide-react'

import { DateTextInput } from '@/components/DateTextInput'
import { isImeKey } from '@/utils/ime'
import SuggestInput from '@/components/SuggestInput'
import { parseTypedTime } from '@/utils/time'
import ChoicePicker from './ChoicePicker'
import { ADHOC_MAX, ADHOC_OPERATORS, ADHOC_VALUES_MAX, filterText, formatUrlFilter, isMulti, replaceFilter, sameFilter, sendable, suggestRequest, suggestedKeys, valuesOf, withValues, type AdhocFilter } from './adhoc'
import type { SearchRead } from './variableSearch'
import { cutAllVariables, type ResolvedVariable } from './variableState'
import { unusedVariables } from './viewScope'

// from this many shown variables the bar offers to fold to one button and to stand in a column (the same control row, no row added)
const FOLD_FROM = 4
const USED_TITLES = 10
// the panels a cut All is said to reach are named up to this many, then "and N more"
const CUT_PANELS_SHOWN = 5

// "Named in 3 panels: A, B, C" (the first ten titles)
function usedBy(t: TFunction, titles: string[], key = 'usedBy'): string {
  const head = t(`dashboards.variables.${key}`, { count: titles.length })
  if (titles.length === 0) return head
  return `${head}: ${titles.slice(0, USED_TITLES).join(', ')}${titles.length > USED_TITLES ? ', …' : ''}`
}

// Reads the label names (key null) or the values of a label for an ad hoc filter's boxes, from the dashboard's data source.
// The words of a filter for the screen: "is one of" and "is none of" in place of =| and !=|.
const wordsOfFilter = (t: TFunction) => ({ oneOf: t('dashboards.variables.oneOf', 'is one of'), noneOf: t('dashboards.variables.noneOf', 'is none of') })

// Why a filter is not sent, in words ("many" says the most values a filter holds).
const whyText = (t: TFunction, why: string) => (why === 'many'
  ? t('dashboards.variables.manyValues', { count: ADHOC_VALUES_MAX, defaultValue: 'At most {{count}} values in one filter' })
  : t(`dashboards.variables.adhocWhy.${why}`, { defaultValue: why }))

export type Suggest = (req: NonNullable<ReturnType<typeof suggestRequest>>, source?: string) => Promise<string[]>

// The dashboard's variables above its panels, in their order: a choice for query, custom, interval and cluster
// variables (hide 1 keeps only the choice, hide 2 and constants show nothing), a field for a textbox, which takes its
// value on Enter or when the field is left. A variable whose options could not be read keeps its saved value and
// says why.
export default function VariablesBar({ variables, onChange, viewerFilters = [], viewerOver = 0, onViewerFilters, usage, onFocusVariable, chained = [], foldUnused = true, className = 'shrink-0', suggest, searchOf, labelsOf, onReset }: { suggest?: Suggest; searchOf?: (v: ResolvedVariable) => { key: string; run: (text: string, signal: AbortSignal) => Promise<SearchRead> } | undefined; labelsOf?: (source?: string) => { key: string; run: (signal: AbortSignal) => Promise<string[]> }; onReset?: () => void; variables: ResolvedVariable[]; onChange: (name: string, values: string[]) => void; viewerFilters?: AdhocFilter[]; viewerOver?: number; onViewerFilters?: (next: AdhocFilter[]) => void; usage?: Record<string, string[]>; onFocusVariable?: (name: string | null) => void; chained?: string[]; foldUnused?: boolean; className?: string }) {
  const { t } = useTranslation()
  const shown = variables.filter((v) => v.hide !== 2 && v.kind !== 'constant')
  const notes = variables.flatMap((v) => (
    v.unreadParent !== undefined ? [t('dashboards.variables.parentUnread', { name: v.name, parent: v.unreadParent })]
      : v.error ? [t('dashboards.variables.failed', { name: v.name, reason: v.error })]
      : v.refused !== undefined ? [t('dashboards.variables.textboxRefused', { name: v.name, variable: v.refused })]
      : v.notRun ? [t('dashboards.variables.notRun', { name: v.name, kind: v.kind })]
      : []
  )).concat(variables.flatMap((v) => {
    if (v.kind !== 'adhoc') return []
    const { refused, cut } = sendable(v.filters ?? [])
    return [
      ...refused.map((r) => t('dashboards.variables.adhocRefused', { name: v.name, filter: filterText(r.filter), why: whyText(t, r.why) })),
      ...(cut > 0 ? [t('dashboards.variables.adhocCut', { name: v.name, max: ADHOC_MAX })] : []),
    ]
  }))
  // the viewer's own filters of the address are held to the same checks and limit as a variable's
  const viewerSent = sendable(viewerFilters)
  notes.push(
    ...viewerSent.refused.map((r) => t('dashboards.variables.adhocRefused', { name: t('dashboards.variables.viewerFilters'), filter: filterText(r.filter), why: whyText(t, r.why) })),
    ...(viewerSent.cut > 0 || viewerOver > 0 ? [t('dashboards.variables.adhocCut', { name: t('dashboards.variables.viewerFilters'), max: ADHOC_MAX })] : []),
  )
  // pointing at or focusing a variable tells the page, which dims the panels it does not reach
  const focusProps = (name: string) => (onFocusVariable ? {
    onPointerEnter: () => onFocusVariable(name), onPointerLeave: () => onFocusVariable(null),
    onFocus: () => onFocusVariable(name), onBlur: () => onFocusVariable(null),
  } : {})
  notes.push(...cutAllVariables(variables).map((c) => {
    const panels = usage?.[c.name] ?? []
    const head = t('dashboards.variables.cutAll', { name: c.name, count: c.count })
    if (panels.length === 0) return head
    const named = panels.slice(0, CUT_PANELS_SHOWN).join(', ')
    const more = panels.length > CUT_PANELS_SHOWN ? ` ${t('dashboards.variables.andMore', { count: panels.length - CUT_PANELS_SHOWN })}` : ''
    return `${head} ${t('dashboards.variables.cutPanels', { panels: named })}${more}`
  }))
  const [folded, setFolded] = useState(false)
  const [vertical, setVertical] = useState(false)
  const [showUnused, setShowUnused] = useState(false)
  // a variable no panel names or takes (its count is 0) and no other variable is built on is folded away under one button (not while editing)
  const unused = unusedVariables(shown, usage, chained, foldUnused)
  const visible = showUnused ? shown : shown.filter((v) => !unused.includes(v))
  if (shown.length === 0 && notes.length === 0 && viewerFilters.length === 0) return null
  const many = shown.length >= FOLD_FROM
  const closed = many && folded
  const column = many && vertical && !folded
  return (
    <div className={`flex flex-col gap-1 ${className}`} data-testid="dashboard-variables">
      <div role="group" aria-label={t('dashboards.variables.label')} className={column ? 'flex flex-col items-start gap-2' : 'flex flex-wrap items-center gap-x-4 gap-y-2'}>
        {many && (
          <span className="flex items-center gap-1.5">
            <button type="button" className="btn-row h-8" aria-expanded={!folded} onClick={() => setFolded((f) => !f)} data-testid="dashboard-variables-fold">
              {folded ? <ChevronRight aria-hidden className="h-3.5 w-3.5" /> : <ChevronDown aria-hidden className="h-3.5 w-3.5" />}
              {t('dashboards.variables.label')} ({shown.length})
            </button>
            {!folded && (
              <button type="button" className="btn-row h-8" aria-pressed={vertical} aria-label={t('dashboards.variables.vertical')} title={t('dashboards.variables.vertical')} onClick={() => setVertical((x) => !x)} data-testid="dashboard-variables-vertical">
                <Rows3 aria-hidden className="h-3.5 w-3.5" />
              </button>
            )}
          </span>
        )}
        {!closed && unused.length > 0 && (
          <button type="button" className="btn-row h-8" aria-expanded={showUnused} title={unused.map((v) => v.label).join(', ')} onClick={() => setShowUnused((x) => !x)} data-testid="dashboard-variables-unused">
            {showUnused ? t('dashboards.variables.unusedHide', { count: unused.length }) : t('dashboards.variables.unusedShow', { count: unused.length })}
          </button>
        )}
        {viewerFilters.length > 0 && onViewerFilters && (
          <span className="flex flex-wrap items-center gap-1.5 text-xs" data-testid="dashboard-viewer-filters">
            <span className="whitespace-nowrap font-medium text-slate-400">{t('dashboards.variables.viewerFilters')}</span>
            {viewerFilters.map((f, i) => (
              <button key={`${formatUrlFilter(f)}-${i}`} type="button" className="rounded-lg border border-control px-2 py-1 text-ink" aria-label={t('dashboards.variables.adhocRemove', { filter: filterText(f, wordsOfFilter(t)) })} onClick={() => onViewerFilters(viewerFilters.filter((_, j) => j !== i))} data-testid="dashboard-viewer-filter">
                {filterText(f, wordsOfFilter(t))} ×
              </button>
            ))}
          </span>
        )}
        {onReset && (
          <button type="button" className="btn-row h-8" onClick={onReset} data-testid="dashboard-variables-reset">
            <RotateCcw aria-hidden className="h-3.5 w-3.5" />
            {t('dashboards.variables.reset', 'Reset variables and filters')}
          </button>
        )}
        {!closed && visible.map((v) => (v.kind === 'textbox'
          ? <TextboxVariable key={v.name} variable={v} onChange={onChange} />
          : v.kind === 'switch' ? <SwitchVariable key={v.name} variable={v} onChange={onChange} />
          : v.kind === 'adhoc' ? (
            <span key={v.name} className="flex items-center gap-1.5" {...focusProps(v.name)}>
              <AdhocVariable variable={v} onChange={onChange} suggest={suggest} />
              {usage?.[v.name] !== undefined && (
                <span className="rounded-md border border-hairline px-1.5 py-0.5 text-xs text-slate-400" title={usedBy(t, usage[v.name], 'adhocReach')} aria-label={usedBy(t, usage[v.name], 'adhocReach')} data-testid={`dashboard-variable-scope-${v.name}`}>{usage[v.name].length}</span>
              )}
            </span>
          )
          : v.kind === 'date'
          ? <DateVariable key={v.name} variable={v} onChange={onChange} />
          : (
            <span key={v.name} className="flex items-center gap-1.5" {...focusProps(v.name)}>
              <ChoicePicker
                label={v.required ? `${v.label} *` : v.label}
                hideLabel={v.hide === 1}
                options={v.options}
                cutAt={v.truncated ? v.cutAt ?? v.options.length : undefined}
                search={v.truncated ? searchOf?.(v) : undefined}
                labels={v.kind === 'groupby' ? labelsOf?.(v.source) : undefined}
                value={v.value}
                multi={v.multi}
                allowCustom={v.allowCustom}
                required={v.required}
                onChange={(values) => onChange(v.name, values)}
                testId={`dashboard-variable-${v.name}`}
              />
              {usage?.[v.name] !== undefined && (
                <span className="rounded-md border border-hairline px-1.5 py-0.5 text-xs text-slate-400" title={usedBy(t, usage[v.name])} aria-label={usedBy(t, usage[v.name])} data-testid={`dashboard-variable-scope-${v.name}`}>{usage[v.name].length}</span>
              )}
            </span>
          )))}
      </div>
      {notes.map((n) => <p key={n} className="text-xs text-notice-text-warning" data-testid="dashboard-variable-note">{n}</p>)}
    </div>
  )
}

function DateVariable({ variable, onChange }: { variable: ResolvedVariable; onChange: (name: string, values: string[]) => void }) {
  const day = variable.day ?? ''
  // what is typed, held until it names a day; a day set elsewhere (the address, another save) replaces it
  const [typed, setTyped] = useState({ day, text: day })
  if (typed.day !== day) setTyped({ day, text: day })
  return (
    // left with no day in it, the field shows the day the dashboard is drawn with
    <label className="flex items-center gap-1.5 text-xs" onBlur={() => { if (!parseTypedTime(typed.text.trim())) setTyped({ day, text: day }) }}>
      <span className={variable.hide === 1 ? 'sr-only' : 'whitespace-nowrap font-medium text-slate-400'}>{variable.label}</span>
      <DateTextInput
        value={typed.text}
        onChange={(text) => {
          setTyped({ day, text })
          const next = text.trim()
          if (next !== day && parseTypedTime(next)) onChange(variable.name, [next])
        }}
        className="h-8 mt-0!"
        ariaLabel={variable.label}
        testId={`dashboard-variable-${variable.name}`}
      />
    </label>
  )
}

function TextboxVariable({ variable, onChange }: { variable: ResolvedVariable; onChange: (name: string, values: string[]) => void }) {
  const [text, setText] = useState(variable.value[0] ?? '')
  const commit = () => {
    if (text !== (variable.value[0] ?? '')) onChange(variable.name, [text])
  }
  return (
    <label className="flex items-center gap-1.5 text-xs">
      <span className={variable.hide === 1 ? 'sr-only' : 'whitespace-nowrap font-medium text-slate-400'}>{variable.label}</span>
      <input
        type="text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e)) commit() }}
        className="h-8 w-40 rounded-lg border border-control bg-slate-700 px-2.5 text-xs text-ink focus:outline-hidden focus:ring-2 focus:ring-primary-500"
        data-testid={`dashboard-variable-${variable.name}`}
      />
    </label>
  )
}

// A switch variable: one box between its two values (enabled and disabled).
function SwitchVariable({ variable, onChange }: { variable: ResolvedVariable; onChange: (name: string, values: string[]) => void }) {
  const [off, on] = [variable.options[0]?.value ?? 'false', variable.options[1]?.value ?? 'true']
  const checked = variable.value[0] === on
  return (
    <label className="flex items-center gap-1.5 text-xs">
      <span className={variable.hide === 1 ? 'sr-only' : 'whitespace-nowrap font-medium text-slate-400'}>{variable.label}</span>
      <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(variable.name, [checked ? off : on])} className={`h-5 w-9 rounded-full border border-control ${checked ? 'bg-primary-500' : 'bg-slate-700'}`} data-testid={`dashboard-variable-${variable.name}`}>
        <span className={`block h-4 w-4 rounded-full bg-white transition-transform ${checked ? 'translate-x-4' : 'translate-x-0'}`} />
      </button>
    </label>
  )
}

// An ad hoc filter variable: the filters as chips that can be removed, and a label, operator and value to add one.
// The filters go to the address as var-<name>=key|op|value; the queries take them through adhoc.ts.
function AdhocVariable({ variable, onChange, suggest }: { variable: ResolvedVariable; onChange: (name: string, values: string[]) => void; suggest?: Suggest }) {
  const { t } = useTranslation()
  const [key, setKey] = useState('')
  const [op, setOp] = useState('=')
  const [value, setValue] = useState('')
  // values already put in for the filter being made, besides the one in the box: two or more make `=` `=|` and `!=` `!=|`
  const [more, setMore] = useState<string[]>([])
  // the base filters stand and are not written to the address again; only the ones a person added are chips to take off
  const filters = variable.given ?? variable.filters ?? []
  const base = (variable.filters ?? []).slice(0, (variable.filters ?? []).length - filters.length)
  const write = (next: typeof filters) => onChange(variable.name, next.length === 0 ? ['|=|'] : next.map(formatUrlFilter))
  // the chip being edited: its parts stand in the boxes, and Save puts them back in its place
  const [editing, setEditing] = useState<AdhocFilter | null>(null)
  const add = () => {
    if (!key.trim()) return
    const values = value !== '' || more.length === 0 ? [...more, value] : more
    const next = withValues(key.trim(), op, values)
    write(editing !== null ? replaceFilter(filters, editing, next) : [...filters, next])
    // (editing names the chip by what it said, so another chip taken off meanwhile moved nothing)
    setEditing(null)
    setKey('')
    setValue('')
    setMore([])
  }
  const multiOk = (op === '=' || op === '!=')
  const [tooMany, setTooMany] = useState(false)
  const addValue = () => {
    if (!multiOk || value === '' || more.includes(value)) return
    // the value in the box would be the 20th of the filter at the most: a value past it is said, not dropped in silence
    if (more.length + 1 >= ADHOC_VALUES_MAX) { setTooMany(true); return }
    setTooMany(false)
    setMore([...more, value])
    setValue('')
  }
  // the suggestions are read when a box is focused (once for each label), never while the dashboard loads
  const [keys, setKeys] = useState<string[]>([])
  const [values, setValues] = useState<string[]>([])
  const readFor = useRef<string | null>(null)
  const readKeys = () => {
    const req = suggestRequest(null)
    if (suggest && req && keys.length === 0) void suggest(req, variable.source).then((names) => setKeys(suggestedKeys(names)), () => {})
  }
  const readValues = () => {
    const req = suggestRequest(key.trim())
    if (!suggest || !req || readFor.current === key.trim()) return
    readFor.current = key.trim()
    void suggest(req, variable.source).then(setValues, () => { readFor.current = null })
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs" data-testid={`dashboard-variable-${variable.name}`}>
      <span className={variable.hide === 1 ? 'sr-only' : 'whitespace-nowrap font-medium text-slate-400'}>{variable.label}</span>
      {base.map((f, i) => <span key={`base-${formatUrlFilter(f)}-${i}`} className="rounded-lg border border-hairline px-2 py-1 text-slate-400" data-testid="dashboard-base-filter">{filterText(f, wordsOfFilter(t))}</span>)}
      {filters.map((f, i) => (
        <span key={`${formatUrlFilter(f)}-${i}`} className={`inline-flex items-center rounded-lg border ${editing !== null && sameFilter(editing, f) ? 'border-primary-400' : 'border-control'} text-ink`}>
          <button type="button" className="px-2 py-1" aria-label={t('dashboards.variables.adhocEdit', { filter: filterText(f, wordsOfFilter(t)) })} onClick={() => { const vs = valuesOf(f); setEditing(f); setKey(f.key); setOp(isMulti(f.operator) ? f.operator.slice(0, -1) : f.operator); setMore(vs.slice(0, -1)); setValue(vs[vs.length - 1] ?? ''); readFor.current = null }} data-testid="adhoc-chip-edit">
            {filterText(f, wordsOfFilter(t))}
          </button>
          <button type="button" className="py-1 pr-2" aria-label={t('dashboards.variables.adhocRemove', { filter: filterText(f, wordsOfFilter(t)) })} onClick={() => { if (editing !== null && sameFilter(editing, f)) setEditing(null); write(filters.filter((_, j) => j !== i)) }}>×</button>
        </span>
      ))}
      <SuggestInput aria-label={t('dashboards.variables.adhocKey')} value={key} suggestions={keys} onFocus={readKeys} onChange={(v) => { setKey(v); setValues([]); readFor.current = null }} className="h-8 w-28 rounded-lg border border-control bg-slate-700 px-2 text-xs text-ink" />
      {more.map((m, i) => (
        <span key={`${m}-${i}`} className="inline-flex items-center rounded-lg border border-control px-2 py-1 text-ink" data-testid="adhoc-pending-value">
          {m}
          <button type="button" className="pl-1.5" aria-label={t('dashboards.variables.adhocRemove', { filter: m })} onClick={() => setMore(more.filter((_, j) => j !== i))}>×</button>
        </span>
      ))}
      <ChoicePicker label={t('dashboards.variables.adhocOperator')} hideLabel options={ADHOC_OPERATORS.map((o) => ({ text: o, value: o }))} value={[op]} onChange={(v) => { const next = v[0] ?? '='; setOp(next); if (next !== '=' && next !== '!=') setMore([]) }} />
      {more.length > 0 && <span className="text-slate-400" data-testid="adhoc-multi-word">{op === '=' ? t('dashboards.variables.oneOf', 'is one of') : t('dashboards.variables.noneOf', 'is none of')}</span>}
      <SuggestInput aria-label={t('dashboards.variables.adhocValue')} value={value} suggestions={values} onFocus={readValues} onChange={setValue} onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e)) add() }} className="h-8 w-32 rounded-lg border border-control bg-slate-700 px-2 text-xs text-ink" />
      {multiOk && <button type="button" className="btn-row" disabled={value === ''} onClick={addValue} data-testid="adhoc-add-value">{t('dashboards.variables.addValue', 'Add a value')}</button>}
      {tooMany && <span className="text-notice-text-warning" role="status" data-testid="adhoc-too-many">{t('dashboards.variables.manyValues', { count: ADHOC_VALUES_MAX, defaultValue: 'At most {{count}} values in one filter' })}</span>}
      <button type="button" className="btn-row" onClick={add} data-testid="adhoc-add">{editing !== null ? t('dashboards.variables.adhocSave') : t('dashboards.variables.adhocAdd')}</button>
    </div>
  )
}
