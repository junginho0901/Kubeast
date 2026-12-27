// The words the model wants more names for (`look_for`): the screen reads the store's names with them and offers what it
// found under a button. No model is called here: asking again is the person's press.

import type { FactList } from './facts'
import type { Notice } from './postAssist'

export const LOOK_MAX = 3
const WORD = /^[\p{L}\p{N}_.:]{1,100}$/u

export interface Wanted { list: FactList['of']; ref?: string; word: string }

export interface NameRead { names: string[]; truncated?: boolean; failed?: string }

export type ReadNames = (wanted: Wanted) => Promise<NameRead>

export interface Found { list: FactList['of']; ref?: string; names: string[]; truncated: boolean }

export interface Looked {
  // the words read, each once
  wanted: Wanted[]
  // the names not sent before, per list
  found: Found[]
  // why a read failed, or ''
  failed: string
}

/** The words to read: of a list that was read and cut, not looked for before, three at most. */
export function wantedOf(asked: unknown, lists: readonly FactList[]): Wanted[] {
  const out: Wanted[] = []
  for (const a of Array.isArray(asked) ? asked : []) {
    const { list, word } = (a ?? {}) as { list?: unknown; word?: unknown }
    if (typeof word !== 'string' || !WORD.test(word)) continue
    const cut = lists.find((l) => l.of === list && l.state === 'ok' && l.cut)
    if (!cut || cut.looked_for?.includes(word) || out.some((w) => w.list === cut.of && w.word === word)) continue
    out.push({ list: cut.of, ...(cut.ref ? { ref: cut.ref } : {}), word })
    if (out.length === LOOK_MAX) break
  }
  return out
}

/** `sent` are the names the request carried outside its lists (its `metrics` and `labels`). */
export async function lookFor(asked: unknown, lists: readonly FactList[], read: ReadNames, sent: { metrics?: readonly string[]; labels?: readonly string[] } = {}): Promise<Looked> {
  const wanted = wantedOf(asked, lists)
  const found: Found[] = []
  let failed = ''
  for (const w of wanted) {
    let answer: NameRead
    try {
      answer = await read(w)
    } catch (err) {
      answer = { names: [], failed: (err as { message?: string }).message ?? String(err) }
    }
    if (answer.failed) {
      failed = answer.failed.slice(0, 600)
      continue
    }
    const known = new Set([
      ...(lists.find((l) => l.of === w.list && l.ref === w.ref)?.names ?? []),
      ...(w.list === 'metrics' ? sent.metrics ?? [] : w.list === 'labels' ? sent.labels ?? [] : []),
      ...found.filter((f) => f.list === w.list).flatMap((f) => f.names),
    ])
    const word = w.word.toLowerCase()
    // a read that gives every name (a label list) is narrowed here
    const names = [...new Set(answer.names)].filter((n) => !known.has(n) && n.toLowerCase().includes(word))
    if (names.length > 0) found.push({ list: w.list, ...(w.ref ? { ref: w.ref } : {}), names, truncated: !!answer.truncated })
  }
  return { wanted, found, failed }
}

/** The names found for the query `ref` before the ones a request carried, `max` at most (the body's `metrics` or `labels`). */
export function namesWith(sent: readonly string[], looked: Looked, list: 'metrics' | 'labels', max: number, ref?: string): string[] {
  return [...new Set([...looked.found.filter((f) => f.list === list && (ref === undefined || f.ref === ref)).flatMap((f) => f.names), ...sent])].slice(0, max)
}

/** The lists of the next request: the words looked for, and the found names of every list the body does not carry. */
export function listsWith(lists: readonly FactList[], looked: Looked): FactList[] {
  return lists.map((l) => {
    const words = looked.wanted.filter((w) => w.list === l.of && w.ref === l.ref).map((w) => w.word)
    if (words.length === 0) return l
    const names = l.names ? [...new Set([...looked.found.filter((f) => f.list === l.of && f.ref === l.ref).flatMap((f) => f.names), ...l.names])] : undefined
    return { ...l, looked_for: [...(l.looked_for ?? []), ...words], ...(names ? { names } : {}) }
  })
}

const SHOWN = 10

/** What the screen says of a look: the names found, or that none was, and why a read failed. */
export function lookNotices(looked: Looked): Notice[] {
  if (looked.wanted.length === 0) return []
  const out: Notice[] = []
  const names = [...new Set(looked.found.flatMap((f) => f.names))]
  if (names.length > 0) {
    out.push(names.length > SHOWN
      ? { id: 'names_found_more', args: { names: names.slice(0, SHOWN), more: names.length - SHOWN } }
      : { id: 'names_found', args: { names } })
    if (looked.found.some((f) => f.truncated)) out.push({ id: 'list_cut' })
  } else if (!looked.failed) out.push({ id: 'names_none', args: { words: looked.wanted.map((w) => w.word) } })
  if (looked.failed) out.push({ id: 'names_unread', args: { reason: looked.failed } })
  return out
}
