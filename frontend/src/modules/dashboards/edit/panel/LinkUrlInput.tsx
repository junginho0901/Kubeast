import { useId, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { boxKey } from '../../explore/keys'
import type { FieldIds } from '../fields'
import { showOption } from '../pickerList'
import { applyLinkName, linkNameSuggestions, nameWordAt, namesTableCells } from './linkNames'

interface Props {
  ids: FieldIds
  value: string
  onChange: (text: string) => void
  variableNames: readonly string[]
  // the panel is a table: only its rows have other cells to name
  table: boolean
  className: string
}

// A link's address in a text box that lists the names it may hold under it while a `$` is typed, or on Ctrl or Cmd+Space:
// the list and its keys are Explore's query box's (boxKey, the same listbox markup), the names come from the text and
// the dashboard's variable names, and nothing is read.
export default function LinkUrlInput({ ids, value, onChange, variableNames, table, className }: Props) {
  const { t } = useTranslation()
  const input = useRef<HTMLInputElement>(null)
  const listId = useId()
  const [items, setItems] = useState<string[]>([])
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const caretAfter = useRef<number | null>(null)

  const ask = (text: string, at: number) => {
    const word = nameWordAt(text, at)
    const found = word ? linkNameSuggestions(word.prefix, variableNames, table) : []
    setItems(found)
    setActive(0)
    setOpen(found.length > 0)
  }

  const change = (e: ChangeEvent<HTMLInputElement>) => {
    const text = e.target.value
    const at = e.target.selectionStart ?? text.length
    const typed = text.length === value.length + 1 && at > 0 ? text.charAt(at - 1) : ''
    onChange(text)
    // the list opens on a typed `$` and, once open, follows what is typed
    if (open || typed === '$') ask(text, at)
    else setOpen(false)
  }

  const accept = (i: number) => {
    const at = input.current?.selectionStart ?? value.length
    const next = items[i] === undefined ? null : applyLinkName(value, at, items[i])
    setOpen(false)
    if (!next) return
    caretAfter.current = next.caret
    onChange(next.text)
    // the caret goes where the pick left it once the text holds the pick
    queueMicrotask(() => {
      if (caretAfter.current !== null) input.current?.setSelectionRange(caretAfter.current, caretAfter.current)
      caretAfter.current = null
    })
  }

  const keyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const out = boxKey({ open, active, count: items.length }, {
      key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey || (e.metaKey && e.key === ' '), metaKey: e.metaKey && e.key !== ' ', altKey: e.altKey,
      isComposing: e.nativeEvent?.isComposing, keyCode: e.keyCode,
    })
    // Enter in the box runs nothing here: it only takes a pick
    if (out.prevent && out.action !== 'run') e.preventDefault()
    if (out.stop) e.stopPropagation()
    if (out.action === 'move') { setActive(out.active); showOption(`${listId}-o${out.active}`) }
    else if (out.action === 'accept') accept(out.active)
    else if (out.action === 'close') setOpen(false)
    else if (out.action === 'open') ask(value, input.current?.selectionStart ?? value.length)
  }

  const listed = open && items.length > 0
  return (
    <div className="relative min-w-0">
      <input
        {...ids}
        ref={input}
        type="text"
        value={value}
        onChange={change}
        onKeyDown={keyDown}
        onBlur={() => setOpen(false)}
        role="combobox"
        aria-expanded={listed}
        aria-autocomplete="list"
        aria-controls={listId}
        aria-activedescendant={listed ? `${listId}-o${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
        className={className}
        data-testid="panel-link-url"
      />
      <ul
        id={listId}
        role="listbox"
        aria-label={t('dashboards.explore.suggestions')}
        hidden={!listed}
        className="absolute left-0 top-full z-30 mt-1 max-h-60 w-full overflow-y-auto rounded-lg border border-control bg-slate-800 p-1 shadow-xl"
        data-testid="panel-link-names"
        data-list-bounded="the dashboard's variables and the built-in link names, at most 30"
      >
        {listed && items.map((n, i) => (
          <li
            key={n}
            id={`${listId}-o${i}`}
            role="option"
            aria-selected={i === active}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => accept(i)}
            className={`flex min-h-6 cursor-pointer items-center rounded-md px-2 py-1 font-mono text-xs ${i === active ? 'bg-slate-700 text-ink' : 'text-ink hover:bg-slate-700'}`}
            data-testid="panel-link-name"
          >
            {n}
          </li>
        ))}
      </ul>
      {!table && namesTableCells(value) && <p className="mt-1 text-xs text-slate-400" data-testid="panel-link-fields-note">{t('dashboards.edit.panel.linkFieldsTableOnly')}</p>}
      <p aria-live="polite" className="sr-only">{listed ? t('dashboards.explore.suggestionsCount', { count: items.length }) : ''}</p>
    </div>
  )
}
