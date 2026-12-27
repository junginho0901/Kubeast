import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { PickerPanel, PickerRow } from '@/components/ui/PickerList'
import { widthBesideSplit } from '@/components/ui/anchored'
import { LayerContext } from '@/hooks/menuLayer'
import { ActionButton } from '@/components/ui/ActionButton'
import { SearchInput } from '@/components/ui/SearchInput'
import { FieldButton } from '@/components/ui/FieldButton'
import { useTranslation } from 'react-i18next'
import { Check } from '@/components/ui/icons'

import { isImeKey } from '@/utils/ime'
import type { VariableOption } from './model'
import { listShift, settle, tick } from './choiceDraft'
import { ALL } from './variables'
import { KeyedMemory, StoreSearch, foundSays, Remembered, type SearchRead, type SearchState } from './variableSearch'
import { wordMatch } from './wordMatch'
import { ROW, errorText, VIRTUAL_FROM, arrowTarget, scrollTopFor, tickMany, visibleRows } from './variableState'
import { ListHeader } from '@/components/ui/ListHeader'
import ScrollFog from '@/components/ui/ScrollFog'

interface Props {
  label: string
  // the label is said to a screen reader only (a variable with hide 1)
  hideLabel?: boolean
  options: VariableOption[]
  value: string[]
  multi?: boolean
  onChange: (values: string[]) => void
  testId?: string
  disabled?: boolean
  // the viewer may type a value the options do not list
  allowCustom?: boolean
  // the pick is never left empty: closing a multi-value pick with nothing ticked keeps the value it had
  required?: boolean
  // the store cut the options at this many: the screen says so, and a value that is not listed may be typed
  cutAt?: number
  // the most values a multi-value pick takes (a cluster variable): one more is not ticked, and the list says the limit
  max?: number
  // a cut list that can be looked through in the store: asked after a pause in typing (two letters or more), one read at a time
  // (key: what the answers depend on — cluster, query, label, range; another key forgets what was remembered)
  search?: { key: string; run: (text: string, signal: AbortSignal) => Promise<SearchRead> }
  // the label names the store holds, read when the list opens (a group-by pick offers them below its saved choices)
  labels?: { key: string; run: (signal: AbortSignal) => Promise<{ names: string[]; truncated: boolean }> }
}

// A choice of the view's toolbar (a variable, the time range, the refresh): a button naming the choice and its value,
// which opens the options as radio buttons, or checkboxes for a multi-value variable, so the keyboard moves through
// them as it does through any form (arrows within a radio group, Space to tick). Escape or a press outside closes it
// and gives the focus back to the button; a long list gets a filter.
export default function ChoicePicker({ label, hideLabel, options, value, multi, onChange, testId, disabled, allowCustom, required, cutAt, max, search, labels }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const popupId = useId()
  const [found, setFound] = useState<SearchState>({ status: 'idle' })
  const searchRef = useRef(search)
  searchRef.current = search
  const searchKey = search?.key
  // a search with its own memory for each key: what another namespace, cluster, query or range found is not shown for this one
  const searchers = useRef(new KeyedMemory(() => new StoreSearch((text, signal) => (searchRef.current as NonNullable<typeof searchRef.current>).run(text, signal), errorText), (old) => old.cancel()))
  const askSearch = (text: string) => { if (searchKey !== undefined) searchers.current.for(searchKey).ask(text, setFound) }
  const cancelSearch = () => searchers.current.peek()?.cancel()
  useEffect(() => {
    setFound({ status: 'idle' })
    return cancelSearch
  }, [searchKey])
  // the label names, read when the list opens and kept a minute for the key; the read is cut when the list closes
  const [names, setNames] = useState<{ status: 'idle' | 'reading' | 'failed' | 'done'; values: string[]; cut?: boolean; reason?: string }>({ status: 'idle', values: [] })
  const held60 = useRef(new KeyedMemory(() => new Remembered<{ names: string[]; truncated: boolean }>()))
  const labelsRef = useRef(labels)
  labelsRef.current = labels
  const labelsKey = labels?.key
  useEffect(() => {
    if (!open || labelsKey === undefined) return
    const memory = held60.current.for(labelsKey)
    const kept = memory.get()
    if (kept) { setNames({ status: 'done', values: kept.names, cut: kept.truncated }); return }
    const ctl = new AbortController()
    setNames({ status: 'reading', values: [] })
    ;(labelsRef.current as NonNullable<typeof labelsRef.current>).run(ctl.signal).then(
      (read) => { if (ctl.signal.aborted) return; memory.set(read); setNames({ status: 'done', values: read.names, cut: read.truncated }) },
      (err) => { if (!ctl.signal.aborted) setNames({ status: 'failed', values: [], reason: errorText(err) }) },
    )
    return () => ctl.abort()
  }, [open, labelsKey])
  useEffect(() => {
    if (open) return
    cancelSearch()
    setFound({ status: 'idle' })
  }, [open])
  // the list opens from the button's left edge and moves left where that would leave the window (a narrow screen)
  const popup = useRef<HTMLDivElement>(null)
  const [shift, setShift] = useState(0)
  const onPage = useContext(LayerContext) === null
  useLayoutEffect(() => {
    const r = open ? popup.current?.getBoundingClientRect() : undefined
    setShift((was) => (r ? listShift(r, was, widthBesideSplit(r.left - was, onPage)) : 0))
  }, [open, options, found, names, onPage])
  const list = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(0)
  const [, setDrawn] = useState(0)
  const focusRow = useRef<number | null>(null)
  useEffect(() => {
    if (focusRow.current === null) return
    list.current?.querySelector<HTMLButtonElement>(`[data-idx="${focusRow.current}"]`)?.focus()
    focusRow.current = null
  })
  // the arrow keys move the focus between the options, as a radio group's do
  const moveBy = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const items = [...(list.current?.querySelectorAll<HTMLButtonElement>('[data-pick]') ?? [])]
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    if (items.length === 0) return
    e.preventDefault()
    const row = at >= 0 ? Number(items[at].dataset.idx) : NaN
    if (virtual && !Number.isNaN(row)) {
      const next = arrowTarget(row, e.key === 'ArrowDown', shown.length)
      const drawn = list.current?.querySelector<HTMLButtonElement>(`[data-idx="${next}"]`)
      if (drawn) {
        drawn.focus()
        drawn.scrollIntoView?.({ block: 'nearest' })
        return
      }
      // the next row is out of the drawn window: scroll to it, and the focus goes to it once it is drawn (the count makes a draw even when the scroll position did not change)
      focusRow.current = next
      const at = scrollTopFor(next, shown.length)
      if (list.current) list.current.scrollTop = at
      setTop(at)
      setDrawn((n) => n + 1)
      return
    }
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus()
  }
  // a multi-value pick is held here while the list is open and handed on once, when it closes
  const [draft, setDraft] = useState<string[] | null>(null)
  const draftRef = useRef<string[] | null>(null)
  const settleRef = useRef<() => void>(() => {})
  settleRef.current = () => {
    const next = settle(draftRef.current, value, required)
    draftRef.current = null
    setDraft(null)
    if (next) onChange(next)
  }
  // a list that is still open when the picker goes away (the bar folds, the screen changes) hands on the ticks it held
  // only on the screen it was opened on: after a move to another screen the address is that screen's, and a change written then would take the person back
  const mountedAt = useRef(typeof window === 'undefined' ? '' : window.location.pathname)
  useEffect(() => () => { if (draftRef.current && window.location.pathname === mountedAt.current) settleRef.current() }, [])
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) {
        settleRef.current()
        setOpen(false)
        setTop(0)
      }
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [open])
  const close = () => {
    settleRef.current()
    setOpen(false)
    setTop(0)
    setFilter('')
    cancelSearch()
    button.current?.focus()
  }
  const held = multi && draft ? draft : value
  const textOf = (v: string) => options.find((o) => o.value === v)?.text ?? (v === ALL ? t('dashboards.variables.all') : v)
  const summary = held.length === 0 ? '-' : held.length > 2 ? t('dashboards.variables.selected', { count: held.length }) : held.map(textOf).join(' + ')
  const f = filter.trim()
  // a value the options do not list (typed earlier, or saved) stays on the list so it can be taken off again
  const extra = allowCustom ? held.filter((v) => v !== ALL && !options.some((o) => o.value === v)).map((v) => ({ text: v, value: v })) : []
  const listed = extra.length > 0 ? [...extra, ...options] : options
  const shown = f ? listed.filter((o) => wordMatch(o.text, f)) : listed
  const typed = filter.trim()
  const virtual = shown.length > VIRTUAL_FROM
  const rows = virtual ? visibleRows(shown.length, top) : { start: 0, end: shown.length }
  const inList = new Set(listed.map((o) => o.value))
  const foundRows = found.status === 'done' ? found.found.values.filter((v) => !inList.has(v)).map((v) => ({ text: v, value: v })) : []
  const nameRows = names.values.filter((n) => !inList.has(n) && wordMatch(n, f)).map((n) => ({ text: n, value: n }))
  const ticks = shown.filter((o) => o.value !== ALL).map((o) => o.value)
  const typedNew = allowCustom && typed !== '' && typed !== ALL && !listed.some((o) => o.value === typed)
  const takeTyped = () => {
    if (multi) {
      pick(typed, true)
      setFilter('')
      return
    }
    onChange([typed])
    close()
  }
  // a pointer's pick of a single value closes the list; the arrow keys move the pick and leave it open (Enter closes)
  const byPointer = useRef(false)
  const pick = (v: string, on: boolean) => {
    if (!multi) {
      onChange([v])
      if (byPointer.current) close()
      byPointer.current = false
      return
    }
    const before = draftRef.current ?? value
    if (on && max !== undefined && before.length >= max && !before.includes(v)) return
    const next = tick(before, v, on)
    draftRef.current = next
    setDraft(next)
  }
  // a row of a list drawn beside the options (the store's finds, the label names): the same pick as an option's
  const pickRow = (o: { text: string; value: string }) => {
    const on = held.includes(o.value)
    return (
      <PickerRow
        key={o.value}
        type="button"
        role={multi ? undefined : 'option'}
        aria-selected={multi ? undefined : on}
        aria-pressed={multi ? on : undefined}
        data-pick
        onPointerDown={() => { byPointer.current = true }}
        onClick={() => pick(o.value, multi ? !on : true)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !multi) { e.preventDefault(); pick(o.value, true); close() } }}
        className="min-h-7 px-2 py-1 text-xs"
      >
        <span aria-hidden className={`flex h-4 w-4 shrink-0 items-center justify-center ${on ? 'text-fg-brand' : 'text-transparent'}`}><Check className="h-3.5 w-3.5" /></span>
        <span className="[overflow-wrap:anywhere]">{o.text || '-'}</span>
      </PickerRow>
    )
  }
  const moveWithin = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-pick]')]
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    if (items.length === 0) return
    e.preventDefault()
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus()
  }
  return (
    <div ref={box} className="relative flex items-center gap-1.5" onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); close() } }}>
      {!hideLabel && <span className="whitespace-nowrap text-xs font-medium text-fg-neutral-muted">{label}</span>}
      <FieldButton
        ref={button}
        size="xsmall"
        disabled={disabled}
        aria-label={`${label}: ${summary}`}
        open={open}
        aria-controls={popupId}
        onClick={() => { if (open) settleRef.current(); setTop(0); setOpen((o) => !o) }}
        className="w-auto! max-w-64 gap-1.5! px-2.5!"
        data-testid={testId}
        value={summary}
      />
      {open && (
        <PickerPanel id={popupId} ref={popup} style={{ marginLeft: shift }} className="absolute left-0 top-full z-30 mt-1 w-max min-w-48 max-w-[min(24rem,90vw)]">
          {(options.length > 10 || allowCustom || names.values.length > 10) && (
            <SearchInput
              size="small"
              value={filter}
              onValueChange={(v) => { setFilter(v); setTop(0); if (list.current) list.current.scrollTop = 0; askSearch(v) }}
              onKeyDown={(e) => { if (e.key === 'Enter' && typedNew && !isImeKey(e)) { e.preventDefault(); takeTyped() } }}
              placeholder={t('dashboards.variables.filter')}
              aria-label={t('dashboards.variables.filter')}
              className="mb-1 w-full"
            />
          )}
          {cutAt !== undefined && <p className="px-2 pb-1 text-xs text-fg-warning-contrast" data-testid="choice-cut">{t('dashboards.variables.cutShown', { count: cutAt })}</p>}
          {multi && max !== undefined && held.length >= max && <p className="px-2 pb-1 text-xs text-fg-warning-contrast" role="status" data-testid="choice-max">{t('dashboards.variables.pickMax', { count: max })}</p>}
          {multi && ticks.length > 0 && (
            <div className="flex gap-2 px-1 pb-1">
              <ActionButton size="xsmall" onClick={() => { const next = tickMany(draftRef.current ?? value, ticks, true).slice(0, max); draftRef.current = next; setDraft(next) }} data-testid="choice-select-all">{t('dashboards.variables.selectAll')}</ActionButton>
              <ActionButton size="xsmall" onClick={() => { const next = tickMany(draftRef.current ?? value, ticks, false); draftRef.current = next; setDraft(next) }} data-testid="choice-select-none">{t('dashboards.variables.selectNone')}</ActionButton>
            </div>
          )}
          {searchKey !== undefined && found.status !== 'idle' && (
            <div className="mb-1 border-b border-stroke-neutral-muted pb-1" data-testid="choice-found" onKeyDown={moveWithin}>
              {(found.status === 'wait' || found.status === 'reading') && <p className="px-2 py-1 text-xs text-fg-neutral-muted" role="status">{t('dashboards.variables.searchStore', 'Searching the store…')}</p>}
              {found.status === 'failed' && <p className="px-2 py-1 text-xs text-fg-critical" role="alert">{t('dashboards.variables.storeFailed', { reason: found.reason, defaultValue: 'The store could not be searched: {{reason}}' })}</p>}
              {found.status === 'done' && foundSays(found.found, inList) === 'none' && <p className="px-2 py-1 text-xs text-fg-neutral-muted" role="status">{t('dashboards.variables.storeNone', 'Nothing in the store matches')}</p>}
              {foundRows.length > 0 && <ListHeader className="px-2 pt-1 pb-0 text-xs">{t('dashboards.variables.foundInStore', 'From the store')}</ListHeader>}
              <ScrollFog className="max-h-40">{foundRows.map((o) => pickRow(o))}</ScrollFog>
              {found.status === 'done' && found.found.truncated && <p className="px-2 py-1 text-xs text-fg-warning-contrast">{t('dashboards.variables.storeCut', { count: found.found.values.length, defaultValue: 'More than {{count}} match. Type more letters.' })}</p>}
            </div>
          )}
          <ScrollFog
            ref={list}
            role={multi ? 'group' : 'listbox'}
            aria-label={label}
            aria-multiselectable={multi || undefined}
            className="max-h-72"
            onKeyDown={moveBy}
            onScroll={virtual ? (e) => setTop(e.currentTarget.scrollTop) : undefined}
          >
            {virtual && rows.start > 0 && <div aria-hidden style={{ height: rows.start * ROW }} />}
            {shown.slice(rows.start, rows.end).map((o, at) => {
              const on = held.includes(o.value)
              return (
                <PickerRow
                  key={o.value}
                  type="button"
                  role={multi ? undefined : 'option'}
                  aria-selected={multi ? undefined : on}
                  aria-pressed={multi ? on : undefined}
                  data-pick
                  data-idx={rows.start + at}
                  onPointerDown={() => { byPointer.current = true }}
                  onClick={() => pick(o.value, multi ? !on : true)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !multi) { e.preventDefault(); pick(o.value, true); close() } }}
                  className={`px-2 text-xs ${virtual ? 'h-[28px] py-0' : 'min-h-7 py-1'}`}
                  title={virtual ? o.text : undefined}
                >
                  <span aria-hidden className={`flex h-4 w-4 shrink-0 items-center justify-center ${on ? 'text-fg-brand' : 'text-transparent'}`}><Check className="h-3.5 w-3.5" /></span>
                  <span className={virtual ? 'truncate' : '[overflow-wrap:anywhere]'}>{o.value === ALL ? t('dashboards.variables.all') : o.text || '-'}</span>
                </PickerRow>
              )
            })}
            {virtual && rows.end < shown.length && <div aria-hidden style={{ height: (shown.length - rows.end) * ROW }} />}
            {typedNew && (
              <PickerRow type="button" data-pick className="min-h-7 px-2 py-1 text-xs" onClick={takeTyped} data-testid="choice-use-typed">
                <span className="[overflow-wrap:anywhere]">{t('dashboards.variables.useTyped', { text: typed })}</span>
              </PickerRow>
            )}
            {nameRows.length > 0 && <ListHeader className="px-2 pt-1 pb-0 text-xs" data-testid="choice-labels">{t('dashboards.variables.labelsRead', 'Labels in the data')}</ListHeader>}
            {nameRows.map((o) => pickRow(o))}
            {names.cut && <p className="px-2 py-1 text-xs text-fg-neutral-muted" data-testid="choice-labels-cut">{t('dashboards.variables.labelsCut', { count: names.values.length })}</p>}
            {names.status === 'failed' && <p className="px-2 py-1 text-xs text-fg-critical" role="alert">{t('dashboards.variables.storeFailed', { reason: names.reason, defaultValue: 'The store could not be searched: {{reason}}' })}</p>}
            {names.status === 'reading' && <p className="px-2 py-1 text-xs text-fg-neutral-muted" role="status" data-testid="choice-labels-reading">{t('common.loading', 'Loading…')}</p>}
            {shown.length === 0 && nameRows.length === 0 && names.status !== 'reading' && !typedNew && <p className="px-2 py-1 text-xs text-fg-neutral-muted">{t('common.none', 'None')}</p>}
          </ScrollFog>
        </PickerPanel>
      )}
    </div>
  )
}
