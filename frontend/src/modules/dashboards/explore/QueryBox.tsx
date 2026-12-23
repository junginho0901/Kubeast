import { useEffect, useId, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { showOption } from '../edit/pickerList'
import { applySuggestion, contextAt, opensBy, type CompletionContext, type QueryStore, type Suggestion } from './completion'
import { boxKey } from './keys'
import QueryTools from './builders/QueryTools'
import { recordRunInBrowser } from './history'
import type { CompletionSource } from './source'

interface Props {
  store: QueryStore
  value: string
  onChange: (text: string) => void
  onRun: () => void
  source: CompletionSource
  label: string
  placeholder: string
  // the keys of the box, under it and said with it
  hint: string
  // how long a pause in typing is before the store is asked (ms)
  debounceMs?: number
  testId?: string
  // the builder and history under the box; unset, only Explore's own box (testId explore-query) has them
  tools?: boolean
  // the keys sentence stays for screen readers only (aria-describedby) and is shown elsewhere
  hintHidden?: boolean
  // lines the box starts at: 2 for the panel editors, 1 for Explore
  minLines?: 1 | 2
}

interface Asked {
  ctx: CompletionContext
  seq: number
}

// A query in a text box with its suggestions in a list under it (the listbox of WAI-ARIA's combobox pattern on a
// textarea, which keeps its textbox role: aria-autocomplete, aria-controls and aria-activedescendant name the list and
// its active option, and a polite line says how many there are). The store is asked after a pause in typing, for the
// word at the caret only; a later keystroke drops an earlier answer.
export default function QueryBox({ store, value, onChange, onRun, source, label, placeholder, hint, debounceMs = 200, testId, tools, hintHidden = false, minLines = 2 }: Props) {
  const { t } = useTranslation()
  const area = useRef<HTMLTextAreaElement>(null)
  const listId = useId()
  const hintId = useId()
  const optionId = (i: number) => `${listId}-o${i}`
  const [asked, setAsked] = useState<Asked | null>(null)
  const [items, setItems] = useState<Suggestion[]>([])
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [failed, setFailed] = useState('')
  const seq = useRef(0)
  const caret = useRef(value.length)
  // an answer that comes after the box lost the focus opens no list (it would cover the row of tools under the box)
  const focused = useRef(false)
  const caretAfter = useRef<number | null>(null)

  useEffect(() => {
    if (!asked) return
    let gone = false
    const timer = setTimeout(() => {
      void source.suggest(asked.ctx).then((answer) => {
        if (gone || asked.seq !== seq.current || !focused.current) return
        setItems(answer.items)
        setActive(0)
        setFailed(answer.failed ?? '')
        setOpen(answer.items.length > 0)
      })
    }, debounceMs)
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [asked, source, debounceMs])

  // the caret goes where a pick left it once the text holds the pick
  useEffect(() => {
    const at = caretAfter.current
    if (at === null || !area.current || area.current.value !== value) return
    area.current.setSelectionRange(at, at)
    caretAfter.current = null
  })

  const close = () => {
    seq.current += 1
    setAsked(null)
    setOpen(false)
  }

  const ask = (text: string, at: number, typed: string, force: boolean) => {
    const ctx = contextAt(store, text, at)
    seq.current += 1
    if (ctx && (force || opensBy(ctx, typed))) {
      setAsked({ ctx, seq: seq.current })
      return
    }
    setAsked(null)
    setOpen(false)
  }

  const change = (e: ChangeEvent<HTMLTextAreaElement>) => {
    focused.current = true
    const text = e.target.value
    const at = e.target.selectionStart ?? text.length
    caret.current = at
    const typed = text.length === value.length + 1 && at > 0 ? text.charAt(at - 1) : ''
    onChange(text)
    ask(text, at, typed, false)
  }

  const accept = (i: number) => {
    const s = items[i]
    const ctx = contextAt(store, value, caret.current)
    if (!s || !ctx || !asked || ctx.kind !== asked.ctx.kind) {
      close()
      return
    }
    const next = applySuggestion(value, ctx, s)
    caret.current = next.caret
    caretAfter.current = next.caret
    onChange(next.text)
    setOpen(false)
    // a label name taken goes on to its values
    const after = contextAt(store, next.text, next.caret)
    seq.current += 1
    setAsked(after?.kind === 'labelValue' ? { ctx: after, seq: seq.current } : null)
  }

  const keyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    focused.current = true
    const out = boxKey({ open, active, count: items.length }, {
      key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey,
      isComposing: e.nativeEvent?.isComposing, keyCode: e.keyCode,
    })
    if (out.prevent) e.preventDefault()
    if (out.stop) e.stopPropagation()
    switch (out.action) {
      case 'move':
        setActive(out.active)
        showOption(optionId(out.active))
        break
      case 'accept':
        accept(out.active)
        break
      case 'close':
        close()
        break
      case 'open':
        ask(value, caret.current, '', true)
        break
      case 'run':
        close()
        if (source.scope) recordRunInBrowser({ store, cluster: source.scope.cluster, source: source.scope.source }, value)
        onRun()
        break
    }
  }

  const listed = open && items.length > 0
  const said = failed ? t('dashboards.explore.suggestionsFailed', { reason: failed }) : listed ? t('dashboards.explore.suggestionsCount', { count: items.length }) : ''
  const lines = Math.min(8, Math.max(minLines, value.split('\n').length))

  return (
    <div className="relative min-w-0 flex-1">
      <textarea
        ref={area}
        value={value}
        rows={lines}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        aria-label={label}
        aria-describedby={hintId}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-controls={listId}
        aria-activedescendant={listed ? optionId(active) : undefined}
        placeholder={placeholder}
        onChange={change}
        onKeyDown={keyDown}
        onSelect={(e) => { caret.current = e.currentTarget.selectionStart ?? caret.current }}
        onClick={() => { if (open) close() }}
        onFocus={() => { focused.current = true }}
        onBlur={() => { focused.current = false; if (open) close() }}
        className={`block w-full resize-y rounded-lg border border-control bg-slate-700 px-3 ${minLines === 1 ? 'min-h-8 py-1' : 'py-2'} font-mono text-sm text-ink placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-primary-500`}
        data-testid={testId}
      />
      <ul
        id={listId}
        role="listbox"
        aria-label={t('dashboards.explore.suggestions')}
        hidden={!listed}
        className="absolute left-0 top-full z-30 mt-1 max-h-72 w-full max-w-160 overflow-y-auto rounded-lg border border-control bg-slate-800 p-1 shadow-xl"
        data-testid="explore-suggestions"
        data-list-bounded="the store's first names for one word, at most 50"
      >
        {listed && items.map((s, i) => (
          <li
            key={`${s.kind}:${s.label}`}
            id={optionId(i)}
            role="option"
            aria-selected={i === active}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => accept(i)}
            className={`flex min-h-6 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-xs ${i === active ? 'bg-slate-700 text-ink' : 'text-ink hover:bg-slate-700'}`}
            data-testid="explore-suggestion"
            data-kind={s.kind}
          >
            <span className="min-w-0 flex-1 truncate font-mono">{s.label}</span>
            <span className="shrink-0 text-slate-400">{s.detail ? `${t(`dashboards.explore.kind.${s.kind}`)} · ${s.detail}` : t(`dashboards.explore.kind.${s.kind}`)}</span>
          </li>
        ))}
      </ul>
      {(tools ?? testId === 'explore-query') && <QueryTools store={store} source={source} value={value} onChange={onChange} />}
      <p id={hintId} className={hintHidden ? 'sr-only' : 'mt-1 text-xs text-slate-400'}>{hint}</p>
      {failed && <p className="mt-1 text-xs text-notice-text-failed" data-testid="explore-suggestions-failed">{said}</p>}
      <p aria-live="polite" className="sr-only" data-testid="explore-suggestions-said">{said}</p>
    </div>
  )
}
