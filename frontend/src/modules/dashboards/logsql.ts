// LogsQL (VictoriaLogs) as the screens read it: whether a query draws numbers, the name rule of a field and the words
// Explore offers. A LogsQL query is stored as written (store victorialogs) and never turned into LogQL.

/** A field's name: letters, digits, _ and the dots of OpenTelemetry names (k8s.namespace.name). */
export const LOGSQL_FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_.]*$/

// the stats pipe functions the server reads without `stats` before them (victorialogs_lexer.go statsFunctions)
const STATS_PIPE_FUNCTIONS = new Set([
  'any', 'avg', 'count', 'count_empty', 'count_uniq', 'count_uniq_hash', 'field_max', 'field_min', 'histogram', 'json_values',
  'max', 'median', 'min', 'quantile', 'rate', 'rate_sum', 'row_any', 'row_max', 'row_min', 'stddev', 'sum', 'sum_len', 'uniq_values', 'values',
])

/**
 * The query with every `#` comment written as spaces, so what is left stands where it stood. A comment runs from a `#`
 * outside a string to the end of its line (LogsQL, and PromQL and LogQL alike); a string that does not end keeps the rest.
 */
export const blankComments = (query: string): string =>
  query.replace(/("(?:[^"\\]|\\[\s\S])*(?:"|\\?$)|'(?:[^'\\]|\\[\s\S])*(?:'|\\?$)|`[^`]*(?:`|$))|#[^\n]*/g, (all: string, string?: string) => string ?? ' '.repeat(all.length))

/**
 * Whether a LogsQL query draws numbers: a pipe at the top level that starts with stats, by, or a stats function and its
 * `(` (`| stats by (…) count()`, `| count()`), in any case, as VictoriaLogs reads its words (it lowers them) and the
 * server tells them. Strings (", ', `) and # comments are passed over, and so is what stands inside parentheses (a subquery).
 */
export function isLogsQLStats(expr: string): boolean {
  let depth = 0
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i]
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < expr.length && expr[i] !== c; i++) if (expr[i] === '\\' && c !== '`') i++
      continue
    }
    if (c === '#') {
      const nl = expr.indexOf('\n', i)
      if (nl < 0) return false
      i = nl
      continue
    }
    if (c === '(') depth++
    else if (c === ')') depth = Math.max(0, depth - 1)
    else if (c === '|' && depth === 0) {
      // the pipe starts with stats, by, or a stats function and its ( — as the server tells them (victorialogs_lexer.go isStats)
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(\()?/.exec(expr.slice(i + 1))
      if (m) {
        const word = m[1].toLowerCase()
        if (word === 'stats' || word === 'by' || (m[2] !== undefined && STATS_PIPE_FUNCTIONS.has(word))) return true
      }
    }
  }
  return false
}

// The pipes Explore offers after a |, and the stats functions after `| stats` (LogsQL documentation, v1.55.0).
export const LOGSQL_PIPES = [
  'copy', 'delete', 'drop_empty_fields', 'extract', 'extract_regexp', 'fields', 'filter', 'format', 'limit', 'math',
  'offset', 'rename', 'replace', 'replace_regexp', 'sort', 'stats', 'top', 'uniq', 'unpack_json', 'unpack_logfmt',
]
export const LOGSQL_STATS_FUNCTIONS = [
  'avg', 'count', 'count_empty', 'count_uniq', 'histogram', 'max', 'median', 'min', 'quantile', 'rate', 'row_any',
  'row_max', 'row_min', 'sum', 'sum_len', 'uniq_values', 'values',
]
