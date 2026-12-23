// The TraceQL builder of Explore: a service, a span name, a duration range, a status and attribute tests, written as one
// spanset filter. Pure text work: the lists the fields offer come from the trace store's attribute names (source.ts, one
// read when a list is opened, kept a minute), and nothing is read while a person types.

export type TagOp = '=' | '!=' | '=~' | '!~'
export const TAG_OPS: TagOp[] = ['=', '!=', '=~', '!~']
export type TagScope = 'span' | 'resource'
export type StatusChoice = '' | 'error' | 'ok' | 'unset'
export const STATUS_CHOICES: StatusChoice[] = ['', 'error', 'ok', 'unset']

// which spans the filter looks at: every span, the root span of each trace (no parent), or the spans a service is entered by (kind server)
export type SpanScope = 'all' | 'root' | 'entry'
export const SPAN_SCOPES: SpanScope[] = ['all', 'root', 'entry']

export interface TagTest {
  scope: TagScope
  name: string
  op: TagOp
  value: string
}

export interface TempoBuilderState {
  service: string
  spanName: string
  minDuration: string
  maxDuration: string
  status: StatusChoice
  spanScope: SpanScope
  tags: TagTest[]
}

export const EMPTY_TEMPO: TempoBuilderState = { service: '', spanName: '', minDuration: '', maxDuration: '', status: '', spanScope: 'all', tags: [] }

export type TempoProblem = 'empty' | 'badDuration' | 'durationOrder' | 'badTag' | 'badRegex'

const DURATION = /^(\d+(?:\.\d+)?)(ns|us|µs|ms|s|m|h)$/
const UNIT_NS: Record<string, number> = { ns: 1, us: 1e3, 'µs': 1e3, ms: 1e6, s: 1e9, m: 6e10, h: 3.6e12 }
// an attribute's name as TraceQL reads it after its scope (dots and dashes inside)
export const TAG_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/

export const durationNs = (d: string): number | null => {
  const m = DURATION.exec(d.trim())
  return m ? Number(m[1]) * UNIT_NS[m[2]] : null
}

export const quote = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`

/** Why the state cannot make a query, or null. */
export function tempoProblem(s: TempoBuilderState): TempoProblem | null {
  const min = s.minDuration.trim()
  const max = s.maxDuration.trim()
  if ((min && durationNs(min) === null) || (max && durationNs(max) === null)) return 'badDuration'
  if (min && max && (durationNs(min) as number) > (durationNs(max) as number)) return 'durationOrder'
  for (const t of s.tags) {
    if (!TAG_NAME.test(t.name)) return 'badTag'
    if (t.op === '=~' || t.op === '!~') {
      try {
        new RegExp(t.value)
      } catch {
        return 'badRegex'
      }
    }
  }
  const any = s.service.trim() || s.spanName.trim() || min || max || s.status || s.spanScope !== 'all' || s.tags.length > 0
  return any ? null : 'empty'
}

/** The TraceQL the state writes (`{ … && … }`), or '' while it cannot make one. */
export function buildTempoQuery(s: TempoBuilderState): string {
  if (tempoProblem(s)) return ''
  const parts: string[] = []
  if (s.spanScope === 'root') parts.push('nestedSetParent < 0')
  if (s.spanScope === 'entry') parts.push('kind = server')
  if (s.service.trim()) parts.push(`resource.service.name = ${quote(s.service)}`)
  if (s.spanName.trim()) parts.push(`name = ${quote(s.spanName)}`)
  if (s.minDuration.trim()) parts.push(`duration >= ${s.minDuration.trim()}`)
  if (s.maxDuration.trim()) parts.push(`duration <= ${s.maxDuration.trim()}`)
  if (s.status) parts.push(`status = ${s.status}`)
  for (const t of s.tags) parts.push(`${t.scope}.${t.name} ${t.op} ${quote(t.value)}`)
  return `{ ${parts.join(' && ')} }`
}
