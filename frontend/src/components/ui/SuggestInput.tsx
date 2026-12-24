import { useId, useLayoutEffect, useRef, useState, type InputHTMLAttributes, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { isImeKey } from '@/utils/ime'
import { clipOf, placeList, scrollTopToShow } from '../dropdownPick'
import { FIELD_SIZE, type FieldSize } from './fieldSize'
import { SuggestList, SuggestOption } from './SuggestList'

export type Suggestion = string | { value: string; note?: string }

export const SUGGEST_ROWS = 100
// The least height of the list, one row: the box of a short table panel clips what goes past the room it has.
const SUGGEST_MIN_HEIGHT = 28

interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'list' | 'size'> {
  /** small 32.4px (toolbars, above tables), medium 36px (default) */
  size?: FieldSize
  mono?: boolean
  value: string
  onChange: (value: string) => void
  suggestions: readonly Suggestion[]
  wrapperClassName?: string
  listTestId?: string
}

// A text box with a list of suggestions under it (WAI-ARIA's combobox with list autocomplete): whatever is typed is
// the value, a suggestion only fills it. Enter takes the highlighted one and Escape closes the list and nothing around it.
export default function SuggestInput({ value, onChange, suggestions, wrapperClassName = '', listTestId, size = 'medium', mono, className = '', onKeyDown, onClick, onBlur, ...input }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const box = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const listId = useId()

  const typed = value.toLowerCase()
  const matches = open
    ? suggestions.map((s) => (typeof s === 'string' ? { value: s, note: undefined } : s)).filter((s) => `${s.value}\n${s.note ?? ''}`.toLowerCase().includes(typed))
    : []
  const rows = matches.slice(0, SUGGEST_ROWS)
  const listed = rows.length > 0
  const at = active < rows.length ? active : -1

  const [placed, setPlaced] = useState<ReturnType<typeof placeList>>({ side: 'down', maxHeight: null })
  useLayoutEffect(() => {
    if (!listed || !box.current || !list.current) return
    setPlaced(placeList(box.current.getBoundingClientRect(), clipOf(box.current, { height: window.innerHeight }), list.current.scrollHeight, SUGGEST_MIN_HEIGHT))
  }, [listed, rows.length])

  const move = (to: number) => {
    setActive(to)
    const row = list.current?.children[to] as HTMLElement | undefined
    if (row && list.current) list.current.scrollTop = scrollTopToShow(list.current, row)
  }
  const close = () => { setOpen(false); setActive(-1) }
  const pick = (picked: string) => { close(); if (picked !== value) onChange(picked) }

  const keyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (!isImeKey(e)) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        if (!listed) setOpen(true)
        else move(e.key === 'ArrowDown' ? (at + 1) % rows.length : (at <= 0 ? rows.length : at) - 1)
        return
      }
      if (listed && e.key === 'Enter' && at >= 0) {
        e.preventDefault()
        e.stopPropagation()
        pick(rows[at].value)
        return
      }
      if (listed && e.key === 'Escape') {
        // the window or drawer around the field stays, and a search box keeps its words
        e.preventDefault()
        e.stopPropagation()
        close()
        return
      }
      if (e.key === 'Enter') close()
    }
    onKeyDown?.(e)
  }

  return (
    <div className={`relative ${wrapperClassName}`} ref={box}>
      <input
        {...input}
        className={`field ${FIELD_SIZE[size]} ${mono ? 'font-mono' : ''} ${className}`}
        value={value}
        onChange={(e) => { setOpen(true); setActive(-1); onChange(e.target.value) }}
        onKeyDown={keyDown}
        onClick={(e) => { setOpen(true); onClick?.(e) }}
        onBlur={(e) => { close(); onBlur?.(e) }}
        role="combobox"
        aria-expanded={listed}
        aria-autocomplete="list"
        aria-controls={listId}
        aria-activedescendant={at >= 0 ? `${listId}-o${at}` : undefined}
        autoComplete="off"
      />
      <SuggestList
        id={listId}
        ref={list}
        listed={listed}
        aria-label={t('common.suggestions')}
        style={placed.maxHeight ? { maxHeight: placed.maxHeight } : undefined}
        className={`z-200 w-max min-w-full max-w-[min(24rem,90vw)] ${placed.side === 'up' ? 'bottom-full mb-1' : 'top-full mt-1'}`}
        listClassName="max-h-[260px]"
        data-testid={listTestId}
        data-list-bounded={`at most ${SUGGEST_ROWS} suggestions; typing narrows the rest`}
        footer={matches.length > rows.length && <p className="border-t border-(--ui-stroke-muted) px-3 py-1 text-fg-neutral-muted" data-testid="suggestions-cut">{t('common.suggestionsCut', { shown: rows.length, total: matches.length })}</p>}
      >
        {rows.map((s, i) => (
          <SuggestOption key={`${i}-${s.value}`} id={`${listId}-o${i}`} active={i === at} onClick={() => pick(s.value)}>
            <span className="min-w-0 truncate" title={s.value}>{s.value}</span>
            {s.note && <span className="ml-auto shrink-0 text-t1 text-fg-neutral-muted">{s.note}</span>}
          </SuggestOption>
        ))}
      </SuggestList>
    </div>
  )
}
