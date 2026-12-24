import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { CheckCircle, ChevronDown, Search } from 'lucide-react'

import { useDismiss } from '@/hooks/useDismiss'
import { isImeKey } from '@/utils/ime'

import { PICKER_ROWS, filterPickerItems, pickerMove, showOption, type PickerItem } from './pickerList'

interface Props {
  items: PickerItem[]
  value: string
  onPick: (value: string) => void
  // the closed field's words when nothing is picked, and the search box's
  placeholder: string
  searchPlaceholder: string
  ariaLabel: string
  // the group names as the list shows them
  groupLabel?: (group: string) => string
  // true: the caller reads the matches itself as the person types (a long metric list), so none is filtered here
  remote?: boolean
  onSearch?: (text: string) => void
  // the list was opened: the caller reads the names it lists now, not before
  onOpen?: () => void
  loading?: boolean
  // said under the list: why the names could not be read, how the list was cut
  note?: string
  emptyText: string
  // a typed word that is no item but may be used as it is (a label value not in the list)
  custom?: (text: string) => PickerItem | null
  // what the closed field shows for a value that is not among the items
  closedLabel?: (value: string) => string
  // opens the list at once when it mounts (a row just added)
  autoOpen?: boolean
  disabled?: boolean
  testId?: string
  className?: string
  // words after the list: a hint about the keys
  footer?: ReactNode
}

// A field that opens a searchable list (the listbox pattern of WAI-ARIA's combobox): used where the console's
// CustomDropdown has too many choices to scroll — metric names, label values, units. Same trigger and panel looks.
export default function SearchPicker({
  items, value, onPick, placeholder, searchPlaceholder, ariaLabel, groupLabel, remote, onSearch, onOpen, loading, note, emptyText,
  custom, closedLabel, autoOpen, disabled, testId, className = '', footer,
}: Props) {
  const [open, setOpen] = useState(!!autoOpen)
  const [text, setText] = useState('')
  const [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const listId = useId()
  useDismiss(open, box, setOpen)

  useEffect(() => {
    if (!open) return
    input.current?.focus()
    onOpen?.()
    // the list asks its names when it opens, once per opening
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const matches = remote ? items : filterPickerItems(items, text)
  const typed = text.trim()
  const extra = custom && typed && !matches.some((m) => m.value === typed) ? custom(typed) : null
  const shown = [...(extra ? [extra] : []), ...matches].slice(0, PICKER_ROWS)
  const cut = matches.length > PICKER_ROWS
  const selected = items.find((i) => i.value === value)
  const closed = selected?.label ?? (value ? (closedLabel ? closedLabel(value) : value) : placeholder)

  const choose = (i: number) => {
    const item = shown[i]
    if (!item) return
    onPick(item.value)
    setOpen(false)
    // the next opening starts over: an empty search, what a caller reads for it, and the first row
    if (text) onSearch?.('')
    setText('')
    setActive(0)
  }

  const type = (v: string) => {
    setText(v)
    setActive(0)
    onSearch?.(v)
  }

  const keyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isImeKey(e)) return
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      e.preventDefault()
      const to = pickerMove(active, shown.length, e.key)
      setActive(to)
      showOption(`${listId}-o${to}`)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      choose(active)
    }
  }

  let lastGroup: string | undefined
  return (
    <div className={`relative ${className}`} ref={box}>
      <button
        type="button"
        data-testid={testId}
        onClick={() => { if (disabled) return; setActive(0); setOpen(!open) }}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={closed === ariaLabel ? ariaLabel : `${ariaLabel}: ${closed}`}
        disabled={disabled}
        className="flex h-8 w-full items-center justify-between gap-2 rounded-lg border border-control bg-slate-700 px-3 text-xs text-ink transition-colors hover:bg-slate-600 focus:border-primary-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <span className={`truncate font-medium ${selected || value ? '' : 'text-slate-400'}`}>{closed}</span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-200 mt-2 w-max min-w-full max-w-[min(26rem,90vw)] rounded-lg border border-slate-600 bg-slate-700 shadow-xl">
          <div className="flex items-center gap-2 border-b border-slate-600 px-3">
            <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <input
              ref={input}
              value={text}
              onChange={(e) => type(e.target.value)}
              onKeyDown={keyDown}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              aria-controls={listId}
              aria-activedescendant={shown.length ? `${listId}-o${active}` : undefined}
              spellCheck={false}
              autoComplete="off"
              className="h-9 w-full bg-transparent text-xs text-ink placeholder-slate-400 focus:outline-hidden"
              data-testid={testId ? `${testId}-search` : undefined}
            />
          </div>
          <ul id={listId} role="listbox" aria-label={ariaLabel} className="max-h-64 overflow-y-auto py-1" data-list-bounded={`at most ${PICKER_ROWS} rows; the search narrows the rest`}>
            {shown.map((item, i) => {
              const head = item.group && item.group !== lastGroup && groupLabel ? groupLabel(item.group) : null
              lastGroup = item.group
              return (
                <li key={`${item.group ?? ''}:${item.value}`} role="presentation">
                  {head && <div className="px-3 pb-1 pt-2 text-xs font-semibold text-slate-400">{head}</div>}
                  <div
                    id={`${listId}-o${i}`}
                    role="option"
                    aria-selected={item.value === value}
                    onMouseDown={(e) => e.preventDefault()}
                    // a move of the pointer, not a list scrolled under it by the keys
                    onMouseMove={() => setActive(i)}
                    onClick={() => choose(i)}
                    className={`flex cursor-pointer items-start gap-2 px-3 py-1.5 text-xs text-ink border-l-2 ${i === active ? 'border-primary-400 bg-slate-600' : 'border-transparent hover:bg-slate-600'}`}
                    data-testid={testId ? `${testId}-option` : undefined}
                  >
                    <span className="mt-0.5 w-4 shrink-0">{item.value === value && <CheckCircle className="h-4 w-4 text-primary-400" />}</span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className="truncate font-mono">{item.label}</span>
                        {item.hint && <span className="shrink-0 text-xs text-slate-400">{item.hint}</span>}
                      </span>
                      {item.detail && <span className={`block truncate ${item.recommended ? 'text-primary-300' : 'text-slate-400'}`}>{item.detail}</span>}
                    </span>
                  </div>
                </li>
              )
            })}
            {shown.length === 0 && !loading && <li className="px-3 py-2 text-xs text-slate-400">{emptyText}</li>}
            {loading && <li className="px-3 py-2 text-xs text-slate-400" aria-busy="true">…</li>}
          </ul>
          {(note || cut) && <p className="border-t border-slate-600 px-3 py-1.5 text-xs text-slate-400">{[cut ? `${PICKER_ROWS} / ${matches.length}` : '', note].filter(Boolean).join(' · ')}</p>}
          {footer}
        </div>
      )}
    </div>
  )
}
