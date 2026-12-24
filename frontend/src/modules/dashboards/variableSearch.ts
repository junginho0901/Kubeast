// A person's typed words, looked for in the store behind a variable whose options the store cut (Grafana's "search as you
// type" for a long label list). What is typed goes into a selector only after each character that could change the query is
// made plain: the word is escaped as a regular expression (RE2 takes a backslash before any punctuation), and the selector's
// matcher writes that as a quoted string with its backslash, quote and line breaks escaped (adhoc.ts `matchers`), so no word
// can close the string, the matcher or the selector. The read happens only after a pause in typing, one at a time, the
// earlier one cut, and the same words are remembered for a minute.

import { injectPromQL, matchers, sendable, type AdhocFilter } from './adhoc'

/** At most this many words of what was typed are looked for, each at most WORD_MAX characters. */
export const WORDS_MAX = 5
export const WORD_MAX = 64
/** Fewer typed characters than this are not looked for in the store. */
export const MIN_CHARS = 2
export const PAUSE_MS = 400
export const KEEP_MS = 60_000
/** The most values a search shows. */
export const FOUND_MAX = 200

/** The words of a typed text: split at blanks (a line break too), control characters taken out, each cut to WORD_MAX, at most WORDS_MAX of them. */
export function wordsOf(text: string): string[] {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f]/g, ' ').split(/\s+/).filter(Boolean).map((w) => [...w].slice(0, WORD_MAX).join('')).slice(0, WORDS_MAX)
}

/** The filters that ask the label to hold each word, in any case: label=~"(?i).*word.*" (the word as a regex that matches that text only). */
export function wordFilters(label: string, words: string[]): AdhocFilter[] {
  const esc = (w: string) => w.replace(/[\\^$.|?*+()[\]{}\-/]/g, '\\$&')
  return words.map((w) => ({ key: label, operator: '=~', value: `(?i).*${esc(w)}.*` }))
}

/**
 * The selector a search sends for a label_values variable: the variable's own selector (a name, a {…} block, or both) with the
 * words' matchers inside, or the matchers alone where it has none. null when the label is no plain label name, there is no
 * word, or the variable's text is no selector the words can go into.
 */
export function searchSelector(label: string, expr: string, words: string[]): string | null {
  if (words.length === 0 || !/^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/.test(label)) return null
  const filters = wordFilters(label, words)
  // a word the filter checks would leave out is no search of what was typed
  if (sendable(filters).ok.length !== filters.length) return null
  const text = expr.trim()
  if (text === '') return `{${matchers(filters)}}`
  const out = injectPromQL(text, filters)
  // a text with no selector in it, or a function of its own around it (a number), is left as it is: nothing is searched
  return out.selectors > 0 && !callsOutsideStrings(text) ? out.expr : null
}

/** Whether a parenthesis stands outside every quoted string and {…} block: a function or a grouping, not the (a|b) a variable with several values writes inside a matcher. */
export function callsOutsideStrings(text: string): boolean {
  let i = 0
  let depth = 0
  while (i < text.length) {
    const c = text[i]
    if (c === '"' || c === "'" || c === '`') {
      i += 1
      while (i < text.length && text[i] !== c) i += text[i] === '\\' && c !== '`' ? 2 : 1
      i += 1
      continue
    }
    if (c === '{') depth += 1
    else if (c === '}') depth = Math.max(0, depth - 1)
    else if ((c === '(' || c === ')') && depth === 0) return true
    i += 1
  }
  return false
}

export interface SearchRead {
  values: string[]
  // the store answered more than it kept
  truncated: boolean
}

export type SearchState =
  | { status: 'idle' }
  | { status: 'wait' | 'reading' }
  | { status: 'done'; found: SearchRead }
  | { status: 'failed'; reason: string }

type Listener = (s: SearchState) => void

/**
 * One search at a time for one list: typing starts a pause, a pause that ends reads (at least MIN_CHARS typed), a later
 * typing or close cuts the read before it, and the same words answered within KEEP_MS are not read again.
 */
export class StoreSearch {
  private timer: ReturnType<typeof setTimeout> | undefined
  private ctl: AbortController | undefined
  private seq = 0
  private memo = new Map<string, { at: number; read: SearchRead }>()

  constructor(private readonly read: (text: string, signal: AbortSignal) => Promise<SearchRead>, private readonly describe: (err: unknown) => string, private readonly pause = PAUSE_MS) {}

  ask(text: string, on: Listener): void {
    this.cancel()
    const words = wordsOf(text)
    if ([...text.trim()].length < MIN_CHARS || words.length === 0) return on({ status: 'idle' })
    const key = words.join(' ').toLowerCase()
    const mine = ++this.seq
    const held = this.memo.get(key)
    if (held && Date.now() - held.at < KEEP_MS) return on({ status: 'done', found: held.read })
    on({ status: 'wait' })
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.ctl = new AbortController()
      const signal = this.ctl.signal
      on({ status: 'reading' })
      this.read(words.join(' '), signal).then(
        (found) => {
          if (mine !== this.seq || signal.aborted) return
          this.memo.set(key, { at: Date.now(), read: found })
          on({ status: 'done', found })
        },
        (err) => {
          if (mine !== this.seq || signal.aborted) return
          on({ status: 'failed', reason: this.describe(err) })
        },
      )
    }, this.pause)
  }

  /** A pending pause and a read on its way are dropped: nothing more is said for them. */
  cancel(): void {
    this.seq += 1
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
    this.ctl?.abort()
    this.ctl = undefined
  }
}

/** A list read once, kept for KEEP_MS (the label names a group-by offers). */
export class Remembered<T> {
  private held: { at: number; value: T } | null = null
  get(): T | null {
    return this.held && Date.now() - this.held.at < KEEP_MS ? this.held.value : null
  }
  set(value: T): void {
    this.held = { at: Date.now(), value }
  }
}

/**
 * One thing kept for one key (a search with its memory, the label names read): asked for under another key it makes a new
 * one and lets the old one go, so what was found for another namespace, cluster, query or range is never shown for this.
 */
export class KeyedMemory<T> {
  private key: string | null = null
  private held: T | null = null
  constructor(private readonly make: () => T, private readonly drop: (old: T) => void = () => {}) {}

  for(key: string): T {
    if (this.held === null || this.key !== key) {
      if (this.held !== null) this.drop(this.held)
      this.held = this.make()
      this.key = key
    }
    return this.held
  }

  /** What is held now, whatever its key. */
  peek(): T | null {
    return this.held
  }
}

/**
 * What a finished search says: `none` when the store found nothing; `new` when it found values the list above does not hold
 * (shown as rows); `listed` when everything it found is already in the list above (nothing more to show, and not "nothing matches").
 */
export function foundSays(found: SearchRead, inList: ReadonlySet<string>): 'none' | 'new' | 'listed' {
  if (found.values.length === 0) return 'none'
  return found.values.some((v) => !inList.has(v)) ? 'new' : 'listed'
}
