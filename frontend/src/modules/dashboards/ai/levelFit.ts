// The level filter of a log query the AI wrote, fitted to what the lines hold: k8s-service makes the filter texts and
// reads a sample of the query's selector; this code only looks for them in the query. It calls no model. The one read it
// makes is the caller's (`levels=only&q=`), and every other change is a button the person presses.

import { blankComments } from '../logsql'

export type LevelGroup = 'error' | 'warning' | 'warning_or_worse'

/** Which numbers of a level k8s-service read as errors and warnings, or as either by the logger. */
export interface LevelNumbers {
  errors: string[]
  warnings?: string[]
  unsure?: string[]
}

/** The `levels` object of the log labels route, as k8s-service answers it. */
export interface Levels {
  // the panel's query the lines are of, told when it has several
  ref?: string
  lines: number
  with_level: number
  name: string
  kind: 'label' | 'metadata' | 'field' | ''
  values: { value: string; lines: number }[]
  metadata_names: string[]
  filters: Partial<Record<LevelGroup, string>>
  text_filters: Partial<Record<LevelGroup, string>>
  unclassified: string[]
  // a level written as a number by lines without a stored one, passed on to the AI
  numbered?: { name: string; in: string; lines: number; values?: { value: string; lines: number }[]; numbers?: LevelNumbers }
  // stored values that are numbers of a known scale: `filters` takes them too
  stored_numbers?: LevelNumbers
  // names like a level's that give none of the lines read one
  no_level_names?: string[]
  // how the lines are written: field names and kinds, never a value (none from an older k8s-service)
  shapes?: { json: number; logfmt: number; other: number; fields: { name: string; kind: string; in: string }[]; more?: number; hidden?: number }
  failed: string
}

export type LevelNoticeId = 'no_lines' | 'text_search' | 'level_unchecked' | 'level_not_swapped' | 'words_search'

export interface LevelNotice {
  id: LevelNoticeId
  args?: Record<string, string | number>
  // a button: pressing it puts `query` in the box
  action?: { id: 'undoText' | 'byLevel' | 'byText'; query: string }
}

export interface LevelFit {
  // the query to put in the box
  query: string
  notices: LevelNotice[]
}

export interface LevelFitInput {
  // none from a k8s-service that does not read levels: the query is left as it is
  levels: Levels | undefined
  query: string
  store: 'loki' | 'victorialogs'
  // the lines of the query's selector alone (`levels=only&q=<query>`); undefined from a server without levels
  read: (query: string) => Promise<Levels | undefined>
}

const ERROR_WORDS = ['error', 'err', 'fatal', 'panic', 'critical', 'crit', 'emerg', 'alert']
const WARN_WORDS = ['warn', 'warning']

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const QUOTED = /"(?:\\.|[^"\\])*"|`[^`]*`/g
const QUOTED_OR_SELECTOR = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`|\{(?:"(?:\\.|[^"\\])*"|[^}"])*\}/g

/** The filter text the server made that the query holds as written: the longest one. */
function filterIn(query: string, filters: Levels['filters']): [LevelGroup, string] | undefined {
  const held = (Object.entries(filters) as [LevelGroup, string][]).filter(([, text]) => !!text && query.includes(text))
  return held.sort((a, b) => b[1].length - a[1].length)[0]
}

/** Whether the query filters on the name: the name before an operator, not a word inside a quoted string. */
function namesLevel(query: string, name: string): boolean {
  // a quoted string before ':' is a LogsQL field name and stays
  const bare = query.replace(QUOTED, (s, at: number) => (query[at + s.length] === ':' ? s.slice(1, -1) : '""'))
  return new RegExp(`(^|[^A-Za-z0-9_.])${escaped(name)}\\s*(=|!=|!~|:)`).test(bare)
}

function groupOf(words: string[]): LevelGroup | undefined {
  if (words.length === 0 || !words.every((w) => ERROR_WORDS.includes(w) || WARN_WORDS.includes(w))) return undefined
  const error = words.some((w) => ERROR_WORDS.includes(w))
  const warn = words.some((w) => WARN_WORDS.includes(w))
  return error && warn ? 'warning_or_worse' : error ? 'error' : 'warning'
}

/** A search of the lines for level words and nothing else: where it stands in the query and which levels it asks for. */
function wordSearch(query: string, store: LevelFitInput['store']): { from: number; to: number; group: LevelGroup } | undefined {
  if (store === 'loki') {
    for (const m of query.matchAll(/\|([=~])\s*("(?:\\.|[^"\\])*"|`[^`]*`)/g)) {
      if (/^\s*or\b/.test(query.slice(m.index + m[0].length))) continue
      const inner = m[2].slice(1, -1).toLowerCase()
      const words = m[1] === '~' ? inner.replace(/\(\?i\)|\\+b|[()]/g, '').split('|') : [inner]
      const group = groupOf(words)
      if (group) return { from: m.index, to: m.index + m[0].length, group }
    }
    return undefined
  }
  // LogsQL: a word on its own, before any pipe, outside the stream selector, not negated and not one of an `or`
  // nor inside a longer quoted string: only a quoted word on its own is a search of that word
  const masked = query.replace(QUOTED_OR_SELECTOR, (s) => (/^"[A-Za-z]+"$/.test(s) ? s : ' '.repeat(s.length)))
  const head = masked.split('|')[0]
  if (/(^|\s)or(\s|$)/i.test(head)) return undefined
  for (const m of head.matchAll(/(?<=^|\s)("?)([A-Za-z]+)\1(?=\s|$)/g)) {
    const group = groupOf([m[2].toLowerCase()])
    if (group && !/(^|\s)(not\s+|[!-])$/i.test(head.slice(0, m.index))) return { from: m.index, to: m.index + m[0].length, group }
  }
  return undefined
}

// a level's name, as k8s-service reads one (logsearch levelName)
const LEVEL_NAME = /(^|[._])(level|severity|lvl|loglevel)([._](name|text))?$/i

// a stage that gives lines fields the store does not keep (the tool server's parsesLines)
const PARSER = /\|\s*(?:json|logfmt|pattern|regexp|unpack\w*|extract\w*|label_format)\b/

/** Where the query's filters on a level's name stand, outside its quoted strings and its stream selector. */
function levelFilters(code: string): number[] {
  // every part keeps its length, so the places stay those of the query
  const bare = code.replace(QUOTED_OR_SELECTOR, (s, at: number) => (code[at + s.length] === ':' && s[0] === '"' ? ` ${s.slice(1, -1)} ` : ' '.repeat(s.length)))
  return [...bare.matchAll(/([A-Za-z_][A-Za-z0-9_.]*)\s*(=|!=|!~|:)/g)].filter((m) => LEVEL_NAME.test(m[1])).map((m) => m.index)
}

/** Whether a filter on a level stands behind a parser stage. */
function parsedFirst(code: string): boolean {
  const at = code.replace(QUOTED_OR_SELECTOR, (s) => ' '.repeat(s.length)).search(PARSER)
  return at >= 0 && levelFilters(code).some((level) => level > at)
}

/** A filter on a level's name that keeps level words and nothing else, not one side of an `or`: what a text search can
 *  stand in for. */
function levelStage(code: string, store: LevelFitInput['store']): { from: number; to: number; group: LevelGroup } | undefined {
  const stage = store === 'loki'
    ? /\|\s*([A-Za-z_]\w*)\s*(=~|=)\s*("(?:\\.|[^"\\])*"|`[^`]*`)(?!\s*(?:or\b|and\b|,))/g
    : /(?<=^|\s)([A-Za-z_][\w.]*):(=|~)?("(?:\\.|[^"\\])*"|[A-Za-z]+)(?=\s|$)/g
  // LogsQL: only a filter before the first pipe, with no `or` and no negation
  let end = code.length
  if (store !== 'loki') {
    const head = code.replace(QUOTED_OR_SELECTOR, (s) => ' '.repeat(s.length)).split('|')[0]
    if (/(^|\s)(or|not)(\s|$)/i.test(head)) return undefined
    end = head.length
  }
  for (const m of code.matchAll(stage)) {
    if (m.index >= end || !LEVEL_NAME.test(m[1])) continue
    const value = m[3].replace(/^["`]|["`]$/g, '').toLowerCase()
    const group = groupOf(value.replace(/\(\?i\)|[()^$]/g, '').split('|'))
    if (group) return { from: m.index, to: m.index + m[0].length, group }
  }
  return undefined
}

export async function levelFit({ levels, query, store, read }: LevelFitInput): Promise<LevelFit> {
  const same: LevelFit = { query, notices: [] }
  if (!levels) return same
  // what a comment says is no filter and no word searched for; the places stay those of the query
  const code = blankComments(query)
  const held = filterIn(code, levels.filters)
  if (!held && !(levels.name && namesLevel(code, levels.name)) && levelFilters(code).length === 0) {
    const found = levels.name ? wordSearch(code, store) : undefined
    const filter = found && levels.filters[found.group]
    if (!found || !filter) return same
    const byLevel = query.slice(0, found.from) + filter + query.slice(found.to)
    return { query, notices: [{ id: 'words_search', action: { id: 'byLevel', query: byLevel } }] }
  }
  // behind a parser the level may be the line's own: the sample, read without it, says nothing of that
  if (!held && parsedFirst(code)) return same
  const unchecked = (reason: string): LevelFit => ({ query, notices: [{ id: 'level_unchecked', args: { reason: reason.slice(0, 600) } }] })
  let picked: Levels | undefined
  try {
    picked = await read(query)
  } catch (err) {
    return unchecked((err as { message?: string }).message ?? String(err))
  }
  if (!picked) return same
  if (picked.failed) return unchecked(picked.failed)
  if (picked.lines === 0) return { query, notices: [{ id: 'no_lines' }] }
  if (picked.with_level > 0) return same
  const text = held && (picked.text_filters[held[0]] ?? levels.text_filters[held[0]])
  if (!held || !text) {
    // a filter the model wrote itself stays; the text search is the person's to pick
    const stage = levelStage(code, store)
    const own = stage && picked.text_filters[stage.group]
    const action = stage && own ? { action: { id: 'byText' as const, query: query.slice(0, stage.from) + own + query.slice(stage.to) } } : {}
    return { query, notices: [{ id: 'level_not_swapped', args: { lines: picked.lines }, ...action }] }
  }
  return {
    query: query.split(held[1]).join(text),
    notices: [{ id: 'text_search', args: { lines: picked.lines }, action: { id: 'undoText', query } }],
  }
}
