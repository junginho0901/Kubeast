import { Fragment, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { CheckCircle } from '@/components/ui/icons'
import { FieldButton } from '@/components/ui/FieldButton'
import { SearchInput } from '@/components/ui/SearchInput'
import { SuggestList, SuggestOption } from '@/components/ui/SuggestList'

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
  // a row that opens other rows: picking it leaves the list open
  keeps?: (value: string) => boolean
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
  custom, closedLabel, keeps, autoOpen, disabled, testId, className = '', footer,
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
    if (keeps?.(item.value)) {
      setActive(0)
      input.current?.focus()
      return
    }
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
      <FieldButton
        size="small"
        data-testid={testId}
        onClick={() => { if (disabled) return; setActive(0); setOpen(!open) }}
        aria-haspopup="listbox"
        open={open}
        aria-label={closed === ariaLabel ? ariaLabel : `${ariaLabel}: ${closed}`}
        disabled={disabled}
        value={selected || value ? closed : ''}
        placeholder={placeholder}
      />
      {open && (
        <SuggestList
          listed
          className="top-full z-200 mt-2 w-max min-w-full max-w-[min(26rem,90vw)]"
          listClassName="max-h-64"
          id={listId}
          aria-label={ariaLabel}
          data-list-bounded={`at most ${PICKER_ROWS} rows; the search narrows the rest`}
          header={(
            <div className="border-b border-stroke-neutral-muted p-2">
              <SearchInput
                ref={input}
                size="small"
                value={text}
                onValueChange={type}
                onKeyDown={keyDown}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                aria-controls={listId}
                aria-activedescendant={shown.length ? `${listId}-o${active}` : undefined}
                spellCheck={false}
                autoComplete="off"
                className="w-full"
                data-testid={testId ? `${testId}-search` : undefined}
              />
            </div>
          )}
          footer={(
            <>
              {(note || cut) && <p className="border-t border-stroke-neutral-muted px-3 py-1.5 text-xs text-fg-neutral-muted">{[cut ? `${PICKER_ROWS} / ${matches.length}` : '', note].filter(Boolean).join(' · ')}</p>}
              {footer}
            </>
          )}
        >
          {shown.map((item, i) => {
            const head = item.group && item.group !== lastGroup && groupLabel ? groupLabel(item.group) : null
            lastGroup = item.group
            return (
              <Fragment key={`${item.group ?? ''}:${item.value}`}>
                {head && <li role="presentation" className="px-3 pt-2 pb-1 font-medium text-fg-neutral-muted">{head}</li>}
                <SuggestOption
                  id={`${listId}-o${i}`}
                  active={i === active}
                  aria-selected={item.value === value}
                  // a move of the pointer, not a list scrolled under it by the keys
                  onMouseMove={() => setActive(i)}
                  onClick={() => choose(i)}
                  className="items-start"
                  data-testid={testId ? `${testId}-option` : undefined}
                >
                  <span className="mt-0.5 w-4 shrink-0">{item.value === value && <CheckCircle className="h-4 w-4 text-fg-brand" />}</span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <span className="truncate font-mono">{item.label}</span>
                      {item.hint && <span className="shrink-0 text-xs text-fg-neutral-muted">{item.hint}</span>}
                      {item.code && <span className="shrink-0 text-xs text-fg-neutral-muted">{item.code}</span>}
                      {item.aside && <span className="ml-auto shrink-0 pl-2 text-xs text-fg-neutral-muted">{item.aside}</span>}
                    </span>
                    {item.detail && <span className={`block truncate ${item.recommended ? 'text-fg-brand-contrast' : 'text-fg-neutral-muted'}`}>{item.detail}</span>}
                  </span>
                </SuggestOption>
              </Fragment>
            )
          })}
          {shown.length === 0 && !loading && <li className="px-3 py-2 text-xs text-fg-neutral-muted">{emptyText}</li>}
          {loading && <li className="px-3 py-2 text-xs text-fg-neutral-muted" aria-busy="true">…</li>}
        </SuggestList>
      )}
    </div>
  )
}
