import { useEffect, useRef, useState, type KeyboardEvent, type Ref } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, Check, ChevronRight } from '@/components/ui/icons'
import { ActionButton } from '@/components/ui/ActionButton'
import { Field } from '@/components/ui/Field'
import { FieldButton } from '@/components/ui/FieldButton'
import { IconButton } from '@/components/ui/IconButton'
import { PickerPanel, PickerRow } from '@/components/ui/PickerList'
import { SearchInput } from '@/components/ui/SearchInput'
import { TextField } from '@/components/ui/TextField'
import { useListPlace } from '@/components/ui/anchored'
import { useDismiss } from '@/hooks/useDismiss'
import { failureText } from '@/utils/failureText'
import { isImeKey } from '@/utils/ime'
import { readSelector, type LabelCondition, type LabelProblem } from '@/utils/labelSelector'

interface LabelNames { ready: boolean; names?: { key: string; values: number }[]; total?: number }
interface LabelValues { ready: boolean; values?: { value: string; pods: number }[]; total?: number }

interface Props {
  conditions: LabelCondition[]
  onChange: (next: LabelCondition[]) => void
  /** what the answers are of (the namespaces chosen), part of what they are kept under */
  scope: string
  readNames: (q: string | undefined, signal: AbortSignal) => Promise<LabelNames>
  readValues: (key: string, q: string | undefined, signal: AbortSignal) => Promise<LabelValues>
  buttonRef?: Ref<HTMLButtonElement>
}

const FRESH_MS = 30_000
const SEARCH_PAUSE_MS = 300
const NOT_READY_MS = 5_000
/** where the server stops counting a name's values (PodLabelValuesCounted) */
const VALUES_COUNTED = 1000
const LIST_KEYS = ['ArrowDown', 'ArrowUp', 'Home', 'End']
const PROBLEM: Record<LabelProblem['bad'], string> = { form: 'badForm', paren: 'badParen', name: 'badName', value: 'badValue' }

/** One name's values or the names, from the server: once, and again with the words searched only when the answer was cut. */
function useLabels<T extends { ready: boolean; total?: number }>(open: boolean, scope: string, name: string, search: string,
  read: (q: string | undefined, signal: AbortSignal) => Promise<T>, shownOf: (answer: T) => number) {
  const [asked, setAsked] = useState('')
  useEffect(() => {
    const id = setTimeout(() => setAsked(search.trim()), SEARCH_PAUSE_MS)
    return () => clearTimeout(id)
  }, [search])
  const options = (q: string) => ({
    queryKey: ['workloads', 'labels', scope, name, q],
    queryFn: ({ signal }: { signal: AbortSignal }) => read(q || undefined, signal),
    // an answer that had no rows yet is asked again the next time
    staleTime: (query: { state: { data?: unknown } }) => ((query.state.data as T | undefined)?.ready === false ? 0 : FRESH_MS),
    // the server is still reading the rows: asked again until it has them, while the choice is open
    refetchInterval: (query: { state: { data?: unknown; error: unknown } }) => (!query.state.error && (query.state.data as T | undefined)?.ready === false ? NOT_READY_MS : false),
    retry: false,
  })
  const all = useQuery({ ...options(''), enabled: open })
  const cut = !!all.data && (all.data.total ?? 0) > shownOf(all.data)
  const searching = cut && !!search.trim() && !!asked
  const found = useQuery({ ...options(asked), enabled: open && searching })
  return { ...(searching ? found : all), searched: searching }
}

/** The choice of label conditions: a name, then its values; anything else is typed at the foot. */
export function LabelPicker({ conditions, onChange, scope, readNames, readValues, buttonRef }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [key, setKey] = useState('')
  const [search, setSearch] = useState('')
  const [typed, setTyped] = useState('')
  const [problem, setProblem] = useState<LabelProblem | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const searchBox = useRef<HTMLInputElement>(null)
  // the list is one Tab stop: the row it is at, moved by the arrows
  const [at, setAt] = useState(0)
  const names = useLabels(open && !key, scope, '', key ? '' : search, readNames, (a) => a.names?.length ?? 0)
  const values = useLabels(open && !!key, scope, `=${key}`, key ? search : '', (q, signal) => readValues(key, q, signal), (a) => a.values?.length ?? 0)
  const reading = key ? values : names
  const placed = useListPlace(open, ref, panel, false, (key ? values.data?.values?.length : names.data?.names?.length) ?? 0)

  const change = (next: boolean) => {
    setOpen(next)
    if (!next) { setKey(''); setSearch(''); setTyped(''); setProblem(null); setAt(0) }
  }
  useDismiss(open, ref, change)
  // the row or the arrow pressed is gone with the list it was in: the focus goes to the search of the next one
  const moved = useRef(false)
  useEffect(() => {
    if (moved.current) searchBox.current?.focus()
    moved.current = false
  }, [key])
  const go = (next: string) => { moved.current = true; setKey(next); setSearch(''); setAt(0) }

  const equals = conditions.filter((c) => c.key === key && c.op === '=').map((c) => c.values[0])
  const pick = (value: string) => {
    const at = conditions.findIndex((c) => c.key === key && c.op === '=')
    const rest = conditions.filter((c) => !(c.key === key && c.op === '='))
    if (!equals.includes(value)) rest.splice(at < 0 ? rest.length : at, 0, { key, op: '=', values: [value] })
    onChange(rest)
    change(false)
  }
  const add = () => {
    const read = readSelector(typed)
    if (read.problem || read.conditions.length === 0) {
      setProblem(read.problem ?? { bad: 'form', text: typed })
      return
    }
    onChange([...conditions, ...read.conditions])
    change(false)
  }

  // a cut answer is searched by the server, else here
  const needle = reading.searched ? '' : search.trim().toLowerCase()
  const shownNames = (names.data?.names ?? []).filter((n) => n.key.toLowerCase().includes(needle))
  const shownValues = (values.data?.values ?? []).filter((v) => v.value.toLowerCase().includes(needle))
  const listed = key ? values.data?.values?.length ?? 0 : names.data?.names?.length ?? 0
  const total = reading.data?.total ?? 0
  const state = reading.error ? t('pods.labels.failed', { reason: failureText(reading.error) })
    : !reading.data ? t('pods.labels.reading')
      : !reading.data.ready ? t('pods.labels.notReady')
        : listed === 0 ? (reading.searched || key ? t('pods.labels.noMatch') : t('pods.labels.none'))
          : (key ? shownValues.length : shownNames.length) === 0 ? t('pods.labels.noMatch') : ''

  const stop = Math.min(at, Math.max((key ? shownValues.length : shownNames.length) - 1, 0))
  const rowProps = (i: number) => ({ tabIndex: i === stop ? 0 : -1, onFocus: () => setAt(i) })
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!LIST_KEYS.includes(e.key)) return
    const rows = Array.from(e.currentTarget.querySelectorAll('button'))
    if (rows.length === 0) return
    e.preventDefault()
    const from = rows.indexOf(document.activeElement as HTMLButtonElement)
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : from + (e.key === 'ArrowDown' ? 1 : -1)
    const next = Math.min(Math.max(to, 0), rows.length - 1)
    setAt(next)
    rows[next].focus()
  }

  return (
    <div className="relative" ref={ref}>
      <FieldButton
        ref={buttonRef}
        size="small"
        open={open}
        value={conditions.length === 0 ? t('pods.labels.button') : t('pods.labels.chosen', { count: conditions.length })}
        onClick={() => change(!open)}
        data-testid="pods-labels"
      />
      {open && (
        <PickerPanel
          ref={panel}
          role="group"
          aria-label={t('pods.labels.panel')}
          style={{ maxHeight: placed.maxHeight ?? 'none' }}
          className={`absolute z-100 flex flex-col overflow-hidden left-0 w-full sm:left-auto sm:right-0 sm:w-[380px] lg:left-0 lg:right-auto ${placed.side === 'up' ? 'bottom-full mb-2' : 'top-full mt-2'}`}
        >
          {key && (
            <div className="flex min-w-0 shrink-0 items-center gap-1.5 pb-1.5 pr-2">
              <IconButton size="xsmall" aria-label={t('pods.labels.back')} icon={<ArrowLeft className="h-4 w-4" />} onClick={() => go('')} data-testid="labels-back" />
              <span className="min-w-0 truncate text-sm font-bold" title={key}>{key}</span>
            </div>
          )}
          <SearchInput
            ref={searchBox}
            size="small"
            aria-label={t(key ? 'pods.labels.searchValues' : 'pods.labels.searchNames')}
            placeholder={t(key ? 'pods.labels.searchValues' : 'pods.labels.searchNames')}
            value={search}
            onValueChange={(next) => { setSearch(next); setAt(0) }}
            className="w-full shrink-0"
          />
          <div className="mt-1 max-h-[284px] min-h-0 overflow-y-auto" key={key || 'names'} role="group" aria-label={key || t('pods.labels.panel')} onKeyDown={move}>
            {state && <p role="status" className="px-3 py-2 text-sm text-fg-neutral-muted break-words" data-testid="labels-state">{state}</p>}
            {!reading.error && (key
              ? shownValues.map((v, i) => {
                const on = equals.includes(v.value)
                return (
                  <PickerRow key={v.value} {...rowProps(i)} data-testid="label-value" data-value={v.value} aria-pressed={on} onClick={() => pick(v.value)}>
                    <span className={`min-w-0 break-all ${on ? 'font-bold' : 'font-normal'}`}>{v.value || t('pods.labels.emptyValue')}</span>
                    <span className="ml-auto flex shrink-0 items-center gap-2 pl-2 text-t1 text-fg-neutral-muted">
                      {on && <Check className="h-4 w-4 text-fg-brand" />}
                      {t('pods.labels.pods', { count: v.pods })}
                    </span>
                  </PickerRow>
                )
              })
              : shownNames.map((n, i) => (
                <PickerRow key={n.key} {...rowProps(i)} data-testid="label-name" data-value={n.key} onClick={() => go(n.key)}>
                  <span className="min-w-0 break-all font-normal">{n.key}</span>
                  <span className="ml-auto flex shrink-0 items-center gap-1 pl-2 text-t1 text-fg-neutral-muted">
                    {conditions.some((c) => c.key === n.key) && <Check className="mr-1 h-4 w-4 text-fg-brand" />}
                    {n.values >= VALUES_COUNTED ? t('pods.labels.valuesOver', { max: VALUES_COUNTED }) : t('pods.labels.values', { count: n.values })}
                    <ChevronRight className="h-4 w-4" />
                  </span>
                </PickerRow>
              )))}
          </div>
          {!reading.error && total > listed && listed > 0 && (
            <p className="shrink-0 px-3 pt-1 text-xs text-fg-neutral-muted" data-testid="labels-more">{t('pods.labels.more', { total, shown: listed })}</p>
          )}
          {!key && (
            <div className="mt-1.5 shrink-0 border-t border-stroke-neutral-subtle px-2 pt-3 pb-2">
              <Field label={t('pods.labels.typed')} hint={t('pods.labels.examples')} problem={problem ? t(`pods.labels.${PROBLEM[problem.bad]}`, { text: problem.text }) : undefined} announce problemTestId="label-problem">
                {(ids) => (
                  <div className="flex items-center gap-2">
                    <TextField
                      {...ids}
                      size="small"
                      mono
                      value={typed}
                      placeholder="tier!=db"
                      spellCheck={false}
                      autoComplete="off"
                      onChange={(e) => { setTyped(e.target.value); setProblem(null) }}
                      onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e)) add() }}
                      className="min-w-0 flex-1"
                      data-testid="label-typed"
                    />
                    <ActionButton size="small" onClick={add} data-testid="label-add">{t('pods.labels.add')}</ActionButton>
                  </div>
                )}
              </Field>
            </div>
          )}
        </PickerPanel>
      )}
    </div>
  )
}
