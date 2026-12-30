import { useRef, useState, type ReactNode } from 'react'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { LinkButton } from '@/components/ui/LinkButton'
import { TextField } from '@/components/ui/TextField'
import { Chip } from '@/components/ui/Chip'
import { Switch } from '@/components/ui/Switch'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { ChevronDown, ChevronRight, Library, RotateCcw, Rows3 } from '@/components/ui/icons'

import { DateTextInput } from '@/components/ui/DateTextInput'
import { isImeKey } from '@/utils/ime'
import SuggestInput from '@/components/ui/SuggestInput'
import { parseTypedTime } from '@/utils/time'
import ChoicePicker from './ChoicePicker'
import { ADHOC_MAX, ADHOC_OPERATORS, ADHOC_VALUES_MAX, filterText, formatUrlFilter, isMulti, replaceFilter, sameFilter, sendable, suggestRequest, suggestedKeys, valuesOf, withValues, type AdhocFilter } from './adhoc'
import type { SearchRead } from './variableSearch'
import { cutAllVariables, type ResolvedVariable } from './variableState'
import { useScreenNotice } from './screenNotices'
import { ALL } from './variables'
import { unusedVariables } from './viewScope'

// from this many shown variables the bar offers to fold to one button and to stand in a column (the same control row, no row added)
const FOLD_FROM = 4
const USED_TITLES = 10
// the panels a cut All is said to reach are named up to this many, then "and N more"
const CUT_PANELS_SHOWN = 5

// a library variable is marked beside its picker, with its name and how many dashboards use it
function withLibraryMark(t: TFunction, v: ResolvedVariable, control: ReactNode): ReactNode {
  if (!v.library) return control
  const words = t('dashboards.libraryVariables.badge', { name: v.library.name, count: v.library.uses })
  return (
    <span key={v.name} className="flex items-center gap-1">
      {control}
      <span title={words} aria-label={words} role="img" data-testid={`dashboard-variable-library-${v.name}`}>
        <Library aria-hidden className="h-3.5 w-3.5 text-fg-neutral-muted" />
      </span>
    </span>
  )
}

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
  ? t('dashboards.variables.manyValues', { count: ADHOC_VALUES_MAX, defaultValue: 'At most {{count}} values in one filter.' })
  : t(`dashboards.variables.adhocWhy.${why}`, { defaultValue: why }))

export type Suggest = (req: NonNullable<ReturnType<typeof suggestRequest>>, source?: string) => Promise<{ values: string[]; truncated?: boolean }>

// The dashboard's variables above its panels, in their order: a choice for query, custom, interval and cluster
// variables (hide 1 keeps only the choice, hide 2 and constants show nothing), a field for a textbox, which takes its
// value on Enter or when the field is left. A variable whose options could not be read keeps its saved value and
// says why.
export default function VariablesBar({ variables, onChange, viewerFilters = [], viewerOver = 0, onViewerFilters, usage, onFocusVariable, chained = [], foldUnused = true, className = 'shrink-0', suggest, searchOf, labelsOf, onReset, maxClusters }: { suggest?: Suggest; searchOf?: (v: ResolvedVariable) => { key: string; run: (text: string, signal: AbortSignal) => Promise<SearchRead> } | undefined; labelsOf?: (source?: string) => { key: string; run: (signal: AbortSignal) => Promise<{ names: string[]; truncated: boolean }> }; onReset?: () => void; maxClusters?: number; variables: ResolvedVariable[]; onChange: (name: string, values: string[]) => void; viewerFilters?: AdhocFilter[]; viewerOver?: number; onViewerFilters?: (next: AdhocFilter[]) => void; usage?: Record<string, string[]>; onFocusVariable?: (name: string | null) => void; chained?: string[]; foldUnused?: boolean; className?: string }) {
  const { t } = useTranslation()
  const shown = variables.filter((v) => v.hide !== 2 && v.kind !== 'constant')
  const notes = variables.flatMap((v) => (
    v.unreadParent !== undefined ? [t('dashboards.variables.parentUnread', { name: v.name, parent: v.unreadParent })]
      : v.missing ? [t('dashboards.variables.failed', { name: v.name, reason: t(v.unread ? 'dashboards.libraryVariables.unread' : 'dashboards.libraryVariables.missing') })]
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
  // options read from several clusters, without those that did not answer
  const clusterName = (id: string) => variables.find((v) => v.kind === 'cluster')?.options.find((o) => o.value === id)?.text ?? id
  notes.push(...variables.flatMap((v) => (v.partial ?? []).map((p) => t('dashboards.variables.clusterFailed', { name: v.name, cluster: clusterName(p.cluster), reason: p.error }))))
  // the viewer's own filters of the address are held to the same checks and limit as a variable's
  const viewerSent = sendable(viewerFilters)
  // a value asked for that is not there: another one is drawn under the same panels, so it is said, a hidden variable's too
  notes.push(...variables.flatMap((v) => {
    if (!v.dropped) return []
    const named = (values: string[]) => values.map((x) => (x === ALL ? 'All' : v.kind === 'cluster' ? clusterName(x) : x)).join(', ')
    const key = v.dropped.from === 'saved' ? 'savedGone' : v.value.length > 0 ? 'notListed' : 'notListedUnused'
    return [t(`dashboards.variables.${key}`, { name: v.name, values: named(v.dropped.values), shown: v.text.join(', ') })]
  }))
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
  // the chat is told which variables show another value than the address asked (or a saved one that is gone): names only
  const notTaken = variables.filter((v) => v.dropped).map((v) => v.name)
  useScreenNotice('variables-dropped', notTaken.length > 0 ? { not_in_list: notTaken } : null)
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
            <ActionButton size="small" className="h-8! px-3! text-xs!" aria-expanded={!folded} onClick={() => setFolded((f) => !f)} data-testid="dashboard-variables-fold">
              {folded ? <ChevronRight aria-hidden className="h-3.5 w-3.5" /> : <ChevronDown aria-hidden className="h-3.5 w-3.5" />}
              {t('dashboards.variables.label')} ({shown.length})
            </ActionButton>
            {!folded && (
              <ActionButton size="small" className="h-8! px-3! text-xs!" pressed={vertical} aria-label={t('dashboards.variables.vertical')} title={t('dashboards.variables.vertical')} onClick={() => setVertical((x) => !x)} data-testid="dashboard-variables-vertical">
                <Rows3 aria-hidden className="h-3.5 w-3.5" />
              </ActionButton>
            )}
          </span>
        )}
        {!closed && unused.length > 0 && (
          <ActionButton size="small" className="h-8! px-3! text-xs!" aria-expanded={showUnused} title={unused.map((v) => v.label).join(', ')} onClick={() => setShowUnused((x) => !x)} data-testid="dashboard-variables-unused">
            {showUnused ? t('dashboards.variables.unusedHide', { count: unused.length }) : t('dashboards.variables.unusedShow', { count: unused.length })}
          </ActionButton>
        )}
        {viewerFilters.length > 0 && onViewerFilters && (
          <span className="flex flex-wrap items-center gap-1.5 text-xs" data-testid="dashboard-viewer-filters">
            <span className="whitespace-nowrap font-medium text-fg-neutral-muted">{t('dashboards.variables.viewerFilters')}</span>
            {viewerFilters.map((f, i) => (
              <ActionButton key={`${formatUrlFilter(f)}-${i}`} size="small" className="h-8! px-3! text-xs!" aria-label={t('dashboards.variables.adhocRemove', { filter: filterText(f, wordsOfFilter(t)) })} onClick={() => onViewerFilters(viewerFilters.filter((_, j) => j !== i))} data-testid="dashboard-viewer-filter">
                {filterText(f, wordsOfFilter(t))} ×
              </ActionButton>
            ))}
          </span>
        )}
        {onReset && (
          <ActionButton size="small" className="h-8! px-3! text-xs!" onClick={onReset} data-testid="dashboard-variables-reset">
            <RotateCcw aria-hidden className="h-3.5 w-3.5" />
            {t('dashboards.variables.reset', 'Reset variables and filters')}
          </ActionButton>
        )}
        {!closed && visible.map((v) => withLibraryMark(t, v, v.kind === 'textbox'
          ? <TextboxVariable key={v.name} variable={v} onChange={onChange} />
          : v.kind === 'switch' ? <SwitchVariable key={v.name} variable={v} onChange={onChange} />
          : v.kind === 'adhoc' ? (
            <span key={v.name} className="flex items-center gap-1.5" {...focusProps(v.name)}>
              <AdhocVariable variable={v} onChange={onChange} suggest={suggest} />
              {usage?.[v.name] !== undefined && (
                <Badge title={usedBy(t, usage[v.name], 'adhocReach')} aria-label={usedBy(t, usage[v.name], 'adhocReach')} data-testid={`dashboard-variable-scope-${v.name}`}>{usage[v.name].length}</Badge>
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
                max={v.kind === 'cluster' && v.multi ? maxClusters : undefined}
                allowCustom={v.allowCustom || v.typing}
                required={v.required}
                onChange={(values) => onChange(v.name, values)}
                testId={`dashboard-variable-${v.name}`}
              />
              {usage?.[v.name] !== undefined && (
                <Badge title={usedBy(t, usage[v.name])} aria-label={usedBy(t, usage[v.name])} data-testid={`dashboard-variable-scope-${v.name}`}>{usage[v.name].length}</Badge>
              )}
            </span>
          )))}
      </div>
      {notes.map((n) => <p key={n} className="text-xs text-fg-warning-contrast" data-testid="dashboard-variable-note">{n}</p>)}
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
      <span className={variable.hide === 1 ? 'sr-only' : 'whitespace-nowrap font-medium text-fg-neutral-muted'}>{variable.label}</span>
      <DateTextInput
        value={typed.text}
        onChange={(text) => {
          setTyped({ day, text })
          const next = text.trim()
          if (next !== day && parseTypedTime(next)) onChange(variable.name, [next])
        }}
        className="h-9"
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
      <span className={variable.hide === 1 ? 'sr-only' : 'whitespace-nowrap font-medium text-fg-neutral-muted'}>{variable.label}</span>
      <TextField
        size="xsmall"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e)) commit() }}
        className="w-40"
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
      <span className={variable.hide === 1 ? 'sr-only' : 'whitespace-nowrap font-medium text-fg-neutral-muted'}>{variable.label}</span>
      <Switch checked={checked} onCheckedChange={() => onChange(variable.name, [checked ? off : on])} aria-label={variable.label} data-testid={`dashboard-variable-${variable.name}`} />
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
  // how many of a list the store cut were given (0 while it gave all)
  const [keysCut, setKeysCut] = useState(0)
  const [valuesCut, setValuesCut] = useState(0)
  const readFor = useRef<string | null>(null)
  const readKeys = () => {
    const req = suggestRequest(null)
    if (suggest && req && keys.length === 0) void suggest(req, variable.source).then((got) => { setKeys(suggestedKeys(got.values)); setKeysCut(got.truncated ? got.values.length : 0) }, () => {})
  }
  const readValues = () => {
    const req = suggestRequest(key.trim())
    if (!suggest || !req || readFor.current === key.trim()) return
    readFor.current = key.trim()
    void suggest(req, variable.source).then((got) => { setValues(got.values); setValuesCut(got.truncated ? got.values.length : 0) }, () => { readFor.current = null })
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs" data-testid={`dashboard-variable-${variable.name}`}>
      <span className={variable.hide === 1 ? 'sr-only' : 'whitespace-nowrap font-medium text-fg-neutral-muted'}>{variable.label}</span>
      {base.map((f, i) => <Badge key={`base-${formatUrlFilter(f)}-${i}`} data-testid="dashboard-base-filter">{filterText(f, wordsOfFilter(t))}</Badge>)}
      {filters.map((f, i) => (
        <Chip
          key={`${formatUrlFilter(f)}-${i}`}
          data-on={editing !== null && sameFilter(editing, f) ? true : undefined}
          removeLabel={t('dashboards.variables.adhocRemove', { filter: filterText(f, wordsOfFilter(t)) })}
          onRemove={() => { if (editing !== null && sameFilter(editing, f)) setEditing(null); write(filters.filter((_, j) => j !== i)) }}
        >
          <LinkButton tone="neutral" aria-label={t('dashboards.variables.adhocEdit', { filter: filterText(f, wordsOfFilter(t)) })} onClick={() => { const vs = valuesOf(f); setEditing(f); setKey(f.key); setOp(isMulti(f.operator) ? f.operator.slice(0, -1) : f.operator); setMore(vs.slice(0, -1)); setValue(vs[vs.length - 1] ?? ''); readFor.current = null }} data-testid="adhoc-chip-edit">
            {filterText(f, wordsOfFilter(t))}
          </LinkButton>
        </Chip>
      ))}
      <SuggestInput aria-label={t('dashboards.variables.adhocKey')} value={key} suggestions={keys} onFocus={readKeys} onChange={(v) => { setKey(v); setValues([]); setValuesCut(0); readFor.current = null }} size="xsmall" className="w-28" />
      {more.map((m, i) => (
        <Chip key={`${m}-${i}`} data-testid="adhoc-pending-value" removeLabel={t('dashboards.variables.adhocRemove', { filter: m })} onRemove={() => setMore(more.filter((_, j) => j !== i))}>
          {m}
        </Chip>
      ))}
      <ChoicePicker label={t('dashboards.variables.adhocOperator')} hideLabel options={ADHOC_OPERATORS.map((o) => ({ text: o, value: o }))} value={[op]} onChange={(v) => { const next = v[0] ?? '='; setOp(next); if (next !== '=' && next !== '!=') setMore([]) }} />
      {more.length > 0 && <span className="text-fg-neutral-muted" data-testid="adhoc-multi-word">{op === '=' ? t('dashboards.variables.oneOf', 'is one of') : t('dashboards.variables.noneOf', 'is none of')}</span>}
      <SuggestInput aria-label={t('dashboards.variables.adhocValue')} value={value} suggestions={values} onFocus={readValues} onChange={setValue} onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e)) add() }} size="xsmall" className="w-32" />
      {multiOk && <ActionButton size="xsmall" disabled={value === ''} onClick={addValue} data-testid="adhoc-add-value">{t('dashboards.variables.addValue', 'Add a value')}</ActionButton>}
      {tooMany && <span className="text-fg-warning-contrast" role="status" data-testid="adhoc-too-many">{t('dashboards.variables.manyValues', { count: ADHOC_VALUES_MAX, defaultValue: 'At most {{count}} values in one filter.' })}</span>}
      <ActionButton size="xsmall" onClick={add} data-testid="adhoc-add">{editing !== null ? t('dashboards.variables.adhocSave') : t('dashboards.variables.adhocAdd')}</ActionButton>
      {keysCut > 0 && <span className="w-full text-fg-neutral-muted" data-testid="adhoc-keys-cut">{t('dashboards.variables.labelsCut', { count: keysCut })}</span>}
      {valuesCut > 0 && <span className="w-full text-fg-neutral-muted" data-testid="adhoc-values-cut">{t('dashboards.variables.adhocValuesCut', { count: valuesCut })}</span>}
    </div>
  )
}
