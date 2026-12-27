// LogsQL has no parser here, so only what its pipes say on the face of it is read: the filters before the first pipe,
// `filter` pipes and `stats by (...)`. Everything else is handed back as it is written.

import { pairProblems } from '../../explore/queryCheck'
import { blankComments } from '../../logsql'

import { READ_MAX_CHARS } from './tree'

export interface StatsFunction {
  name: string
  args: string
}

export interface LogsQL {
  // the filter words before the first pipe and of each `filter` pipe
  filters: string[]
  stream: string[]
  time: string[]
  by: string[]
  // where each of `by` stands in the query
  byAt: Span[]
  stats: StatsFunction[]
  // false when a later pipe may rename or drop the fields `stats` gave
  keepsStats: boolean
  other: string[]
  // a `filter` after another pipe may read what that pipe made
  lateFilter: boolean
}

export interface Span {
  from: number
  to: number
}

export interface Piece extends Span {
  text: string
}

/** The text cut where `at` matches outside quotes and brackets; each piece trimmed, with where it stands (`base` added). */
function split(text: string, at: RegExp, base = 0): Piece[] {
  const out: Piece[] = []
  const push = (from: number, to: number) => {
    const part = text.slice(from, to)
    const trimmed = part.trim()
    if (!trimmed) return
    const start = base + from + part.length - part.trimStart().length
    out.push({ text: trimmed, from: start, to: start + trimmed.length })
  }
  let depth = 0
  let quote = ''
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === '\\' && quote !== '`') i++
      else if (c === quote) quote = ''
    } else if (c === '"' || c === "'" || c === '`') quote = c
    else if (c === '(' || c === '{' || c === '[') depth++
    else if (c === ')' || c === '}' || c === ']') depth--
    else if (depth === 0 && at.test(c)) {
      push(start, i)
      start = i + 1
    }
  }
  push(start, text.length)
  return out
}

function filtersInto(q: LogsQL, text: string) {
  const words = split(text, /\s/)
  // an `or` changes what each word means, so the whole filter stays one condition
  if (words.some((w) => w.text.toLowerCase() === 'or')) {
    q.filters.push(text)
    return
  }
  // where the `not` in front of the next word stands
  let not: number | null = null
  for (let i = 0; i < words.length; i++) {
    const { text: w, from, to } = words[i]
    if (w === '*' || w.toLowerCase() === 'and') continue
    if (w.toLowerCase() === 'not' || w === '!') {
      not = from
      continue
    }
    const word = not === null ? w : text.slice(not, to)
    not = null
    // `_time:5m offset 1h` is one window
    if (w.startsWith('_time:') && words[i + 1]?.text.toLowerCase() === 'offset' && words[i + 2]) {
      i += 2
      q.time.push(text.slice(from, words[i].to))
    } else if (w.startsWith('_time:')) q.time.push(word)
    else if (w.startsWith('_stream:') || w.startsWith('{')) q.stream.push(word)
    else q.filters.push(word)
  }
}

// `| count() by (x)` is `| stats count() by (x)` with the word left out
const BARE_STATS = /^(?:avg|count|count_empty|count_uniq|count_uniq_hash|histogram|max|median|min|quantile|rate|rate_sum|row_any|row_max|row_min|stddev|sum|sum_len|uniq_values|values)\s*\(/i

export function readLogsQL(query: string): LogsQL | null {
  if (!query.trim() || query.length > READ_MAX_CHARS || pairProblems(query, 'logsql').length > 0) return null
  // a comment is no word, pipe or bracket of the query: blanked, so every place stays where it was
  const code = blankComments(query)
  if (!code.trim()) return null
  const cut = split(code, /\|/)
  const [first, ...pipes] = code.trim().startsWith('|') ? [undefined, ...cut] : cut
  const q: LogsQL = { filters: [], stream: [], time: [], by: [], byAt: [], stats: [], keepsStats: true, other: [], lateFilter: false }
  if (first) filtersInto(q, first.text)
  let changed = false
  for (const piece of pipes as Piece[]) {
    const pipe = piece.text
    const filter = /^(?:filter|where)\s+([\s\S]+)$/i.exec(pipe)
    const stats = BARE_STATS.test(pipe) ? [pipe, pipe] : /^stats\s+([\s\S]+)$/i.exec(pipe)
    if (filter && changed) q.lateFilter = true
    if (!filter) changed = true
    if (filter && q.stats.length === 0) filtersInto(q, filter[1])
    else if (stats && q.stats.length === 0) {
      let rest = stats[1]
      const restAt = piece.to - rest.length
      // `by (...)` anywhere, or a bare `(...)` before the first function (a function's own brackets follow its name)
      const by = /^\s*(?:by\s*)?\(([^()]*)\)|(?:^|\s)by\s*\(([^()]*)\)/i.exec(rest)
      if (by) {
        const listed = split(by[1] ?? by[2], /,/, restAt + by.index + by[0].lastIndexOf('(') + 1)
        q.by = listed.map((n) => n.text)
        q.byAt = listed.map(({ from, to }) => ({ from, to }))
        rest = `${rest.slice(0, by.index)} ${rest.slice(by.index + by[0].length)}`
      }
      for (const { text: part } of split(rest, /,/)) {
        const f = /^([A-Za-z_][\w]*)\s*\(([\s\S]*?)\)/.exec(part)
        if (!f) {
          q.other.push(part)
          continue
        }
        q.stats.push({ name: f[1], args: f[2].trim() })
        // past the call only the result's name is read; an `if (...)` changes what is counted
        const after = part.slice(f[0].length).trim()
        if (after && !/^(?:as\s+)?[\w.]+$/i.test(after)) q.other.push(after)
      }
    } else {
      if (q.stats.length > 0 && !/^(?:sort|order|limit|head|offset|skip|first|last|filter|where)\b/i.test(pipe)) q.keepsStats = false
      q.other.push(pipe)
    }
  }
  return q
}
