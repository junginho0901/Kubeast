// What the engine screens work out from a form and from an answer (alerting.mode c). No React and no reads.

import type { EngineRule, EngineRuleFields, RuleLine } from '@/services/api/alertEngine'

export const WRITE_PERMISSION = 'resource.alertrule.write'
export const NOTIFY_PERMISSION = 'admin.alerting.manage'

const ESCAPED: Record<string, string> = { '\\': '\\', n: '\n', r: '\r', t: '\t', s: ' ' }
const unescaped = (v: string) => v.replace(/\\([\\nrts])/g, (_, c: string) => ESCAPED[c])
// a value stays on its line and keeps its edge spaces: a new line reads \n, a backslash \\
const escaped = (v: string) => v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t').replace(/^ +| +$/g, (spaces) => '\\s'.repeat(spaces.length))

/** Lines of `name=value`; a line that is no pair is told apart, not dropped. */
export function parsePairs(text: string): { pairs: Record<string, string>; bad: string[] } {
  const pairs: Record<string, string> = {}
  const bad: string[] = []
  for (const line of text.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const at = line.indexOf('=')
    if (at < 1) bad.push(line)
    else pairs[line.slice(0, at).trim()] = unescaped(line.slice(at + 1).trim())
  }
  return { pairs, bad }
}

export const pairsText = (pairs: Record<string, string>): string => Object.entries(pairs).map(([k, v]) => `${k}=${escaped(v)}`).join('\n')

export const listOf = (text: string): string[] => text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean)

export interface RuleForm {
  kind: 'metric' | 'event'
  name: string
  storeName: string
  expr: string
  forS: number
  keepFiringForS: number
  intervalS: number
  severity: string
  labels: string
  annotations: string
  noData: string
  error: string
  enabled: boolean
  reasons: string
  types: string
  kinds: string
  include: string
  exclude: string
  messageRegex: string
  involvedNames: string
  windowS: number
  threshold: number
  groupBy: string[]
}

/** A change of kind moves "for" with it while it is the other kind's default: an event's window already measures it. */
export function withKind(f: RuleForm, kind: RuleForm['kind']): RuleForm {
  const usual = (k: RuleForm['kind']) => (k === 'event' ? 0 : 300)
  return { ...f, kind, forS: f.forS === usual(f.kind) ? usual(kind) : f.forS }
}

export function emptyForm(): RuleForm {
  return {
    kind: 'metric', name: '', storeName: '', expr: '', forS: 300, keepFiringForS: 0, intervalS: 60, severity: 'warning', labels: '', annotations: '',
    noData: 'ok', error: 'error', enabled: true,
    reasons: '', types: 'Warning', kinds: '', include: '', exclude: '', messageRegex: '', involvedNames: '', windowS: 600, threshold: 1, groupBy: ['namespace', 'reason'],
  }
}

export function formOfRule(r: EngineRule): RuleForm {
  const m = r.event_match ?? {}
  const base = emptyForm()
  return {
    ...base,
    kind: r.kind, name: r.name, storeName: r.store_name, expr: r.expr, forS: r.for_s, keepFiringForS: r.keep_firing_for_s, intervalS: r.interval_s,
    severity: r.severity, labels: pairsText(r.labels), annotations: pairsText(r.annotations), noData: r.no_data_state, error: r.error_state, enabled: r.enabled,
    reasons: (m.reasons ?? []).join(', '), types: r.kind === 'event' ? (m.types ?? []).join(', ') : base.types, kinds: (m.kinds ?? []).join(', '),
    include: (m.namespaces?.include ?? []).join(', '), exclude: (m.namespaces?.exclude ?? []).join(', '),
    messageRegex: m.message_regex ?? '', involvedNames: (m.involved_names ?? []).join(', '),
    windowS: r.window_s || base.windowS, threshold: r.threshold || base.threshold, groupBy: r.group_by?.length ? r.group_by : base.groupBy,
  }
}

/** The body of a save. A metric rule sends no event field: the server refuses a field it does not know. */
export function fieldsOf(f: RuleForm): EngineRuleFields {
  const event = f.kind === 'event'
  return {
    kind: f.kind,
    name: f.name.trim(),
    store_name: event ? '' : f.storeName.trim(),
    expr: event ? '' : f.expr.trim(),
    for_s: f.forS,
    keep_firing_for_s: f.keepFiringForS,
    interval_s: f.intervalS,
    labels: parsePairs(f.labels).pairs,
    annotations: parsePairs(f.annotations).pairs,
    severity: f.severity.trim(),
    no_data_state: event ? 'ok' : f.noData,
    error_state: f.error,
    enabled: f.enabled,
    ...(event ? {
      event_match: {
        reasons: listOf(f.reasons), types: listOf(f.types), kinds: listOf(f.kinds),
        namespaces: { include: listOf(f.include), exclude: listOf(f.exclude) },
        message_regex: f.messageRegex, involved_names: listOf(f.involvedNames),
      },
      window_s: f.windowS, threshold: f.threshold, group_by: f.groupBy,
    } : {}),
  }
}

/** A warning of a save or a preview, as a catalog key; words the store itself sent stay as they are. */
export function warningOf(code: string): { key: string; values: Record<string, string> } | { text: string } {
  if (code.startsWith('same_name_inbox:')) return { key: 'alertEngine.warning.sameNameInbox', values: { time: code.slice('same_name_inbox:'.length) } }
  if (code.startsWith('no_match:')) return { key: 'alertEngine.warning.noMatch', values: { selector: code.slice('no_match:'.length) } }
  if (code === 'same_name_cluster_rule') return { key: 'alertEngine.warning.sameNameCluster', values: {} }
  const known: Record<string, string> = { same_name_unchecked: 'sameNameUnchecked', engine_access_unchecked: 'engineAccess', series_events: 'seriesEvents', events_incomplete: 'eventsIncomplete', no_series: 'noSeries', no_receiver: 'noReceiver' }
  return known[code] ? { key: `alertEngine.warning.${known[code]}`, values: {} } : { text: code }
}

/** A save, a preview or turning on, refused for want of a permission an event rule needs. */
export function eventsForbidden(error: unknown): boolean {
  return (error as { response?: { data?: { code?: string } } } | null)?.response?.data?.code === 'events_forbidden'
}

/** A save refused because another person changed what the window was opened on. */
export function changedByOther(error: unknown): boolean {
  const r = (error as { response?: { status?: number; data?: { detail?: unknown } } } | null)?.response
  return r?.status === 409 && typeof r.data?.detail === 'string' && r.data.detail.endsWith('changed')
}

/** The lines of a save that made nothing: the server sends them with its first failure's status. */
export function linesOfError(error: unknown): RuleLine[] | null {
  const results = (error as { response?: { data?: { results?: unknown } } } | null)?.response?.data?.results
  return Array.isArray(results) ? (results as RuleLine[]) : null
}

/** The clusters still to save: a made one is not sent again, which would answer "a rule of that name exists". */
export const clustersLeft = (lines: RuleLine[]): string[] => lines.filter((l) => l.status === 'failed').map((l) => l.cluster_id)
