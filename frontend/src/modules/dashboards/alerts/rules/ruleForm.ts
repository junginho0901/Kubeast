// The pure parts of a rule object's form: its text fields, what a save sends, what the server refused, and the values a
// person typed kept over an object someone else saved meanwhile.

import type { AlertingRule, AlertingRuleInput, AlertingRuleObject, AlertingRuleRow } from '@/services/api/alerting'
import type { RuleRow } from './rulesModel'
import { alertExpr, alertName, durationText, noDataExpr, noDataName, objectName, type RuleInput } from '../ruleDraft'

export const RULE_FIELDS = ['alert', 'expr', 'for', 'severity', 'summary', 'description', 'runbook'] as const
export type RuleField = (typeof RULE_FIELDS)[number]
export const MOST_RULES = 20

export interface RuleForm {
  namespace: string
  name: string
  // one "key=value" per line
  labels: string
  rules: AlertingRule[]
  resourceVersion: string
  source: string
  ruleKeys: string[]
}

export const emptyRule = (): AlertingRule => ({ alert: '', expr: '', for: '5m', severity: 'warning', summary: '', description: '', runbook: '' })

export const labelText = (labels: Record<string, string>): string => Object.keys(labels).sort().map((k) => `${k}=${labels[k]}`).join('\n')

export function labelMap(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const at = line.indexOf('=')
    out[(at < 0 ? line : line.slice(0, at)).trim()] = at < 0 ? '' : line.slice(at + 1).trim()
  }
  return out
}

export const formOf = (i: AlertingRuleInput): RuleForm => ({
  namespace: i.namespace, name: i.name, labels: labelText(i.labels ?? {}), resourceVersion: i.resourceVersion, source: i.source, ruleKeys: i.ruleKeys ?? [],
  rules: i.rules.map((r) => Object.assign(emptyRule(), { for: '', severity: '' }, r)),
})

export const inputOfForm = (f: RuleForm): AlertingRuleInput => ({
  namespace: f.namespace.trim(), name: f.name.trim(), labels: labelMap(f.labels), rules: f.rules, resourceVersion: f.resourceVersion, source: f.source || 'screen', ruleKeys: f.ruleKeys,
})

/** A panel's draft as a rule object: the alert's name is the typed one, and "why" is the rule's description. */
export function inputOfDraft(d: RuleInput, name: string, why: string): AlertingRuleInput {
  const alert = name.trim() || alertName(d.title, d.expr)
  const rule: AlertingRule = { alert, expr: alertExpr(d), for: d.forSeconds > 0 ? durationText(d.forSeconds) : '', severity: d.severity, summary: '', description: why.trim(), runbook: '' }
  const key = d.selectorKey.trim()
  return {
    namespace: d.namespace,
    name: objectName(alert),
    labels: key ? { [key]: d.selectorValue.trim() } : {},
    rules: d.noData ? [rule, { ...rule, alert: noDataName(alert), expr: noDataExpr(d.expr) }] : [rule],
    resourceVersion: '',
    source: 'panel',
    ruleKeys: [],
  }
}

/** Label keys that were on the object and are no longer in the form: a save leaves them on the object. */
export const removedLabels = (saved: RuleForm, form: RuleForm): string[] => {
  const now = labelMap(form.labels)
  return Object.keys(labelMap(saved.labels)).filter((k) => !(k in now))
}

// as the server writes a value back: durations in one form, text trimmed, labels in order
const same = (field: string, a: string, b: string): boolean =>
  field === 'for' ? secondsOf(a) === secondsOf(b) && !a.trim() === !b.trim()
    : field === 'labels' ? labelText(labelMap(a)) === labelText(labelMap(b))
      : a.trim() === b.trim()

/** The names of the fields that differ: "labels", "rules", or "rules.<n>.<field>" where the rules stayed the same ones. */
function differing(a: RuleForm, b: RuleForm): string[] {
  const out: string[] = same('labels', a.labels, b.labels) ? [] : ['labels']
  if (!sameAlerts(a, b)) return [...out, 'rules']
  a.rules.forEach((r, i) => { for (const k of RULE_FIELDS) if (!same(k, r[k], b.rules[i][k])) out.push(`rules.${i}.${k}`) })
  return out
}

const sameAlerts = (a: RuleForm, b: RuleForm) => a.rules.length === b.rules.length && a.rules.every((r, i) => r.alert === b.rules[i].alert)

/**
 * The form over a newer object: what the person changed since "was" stays, the rest is read from "now". "clashed" names
 * what both changed, to different values. Rules that were added, removed or renamed are kept or taken as one.
 */
export function keepTyped(was: RuleForm, form: RuleForm, now: RuleForm): { form: RuleForm; clashed: string[] } {
  const out: RuleForm = { ...now, labels: form.labels === was.labels ? now.labels : form.labels }
  const clashed: string[] = []
  if (!same('labels', form.labels, was.labels) && !same('labels', now.labels, was.labels) && !same('labels', now.labels, form.labels)) clashed.push('labels')
  // by place only while none of the three added, removed or renamed a rule; the person's own renames show as such
  if (sameAlerts(was, now) && sameAlerts(was, form)) {
    out.rules = now.rules.map((r, i) => {
      const next = { ...r }
      for (const k of RULE_FIELDS) {
        const mine = form.rules[i][k]
        if (mine === was.rules[i][k]) continue
        Object.assign(next, { [k]: mine })
        if (!same(k, r[k], was.rules[i][k]) && !same(k, r[k], mine)) clashed.push(`rules.${i}.${k}`)
      }
      return next
    })
  } else if (differing(was, form).some((k) => k.startsWith('rules'))) {
    out.rules = form.rules
    if (differing(was, now).some((k) => k.startsWith('rules')) && differing(form, now).some((k) => k.startsWith('rules'))) clashed.push('rules')
  }
  return { form: out, clashed }
}

export interface Refused {
  // 'unknown': no answer says whether the write was made
  kind: 'stale' | 'exists' | 'duplicate' | 'blocked' | 'unknown' | 'invalid' | 'other'
  reason: string
  detail: string
  problems: { field: string; code: string; detail: string }[]
}

const BLOCKED = ['unsupported_fields', 'not_managed', 'gitops_managed', 'write_target', 'no_prometheusrule_crd']

/** What a refused check, save or delete says. A 409 with no reason is the Argo CD guard's. */
export function refusal(error: unknown): Refused {
  const e = error as { response?: { status?: number; data?: { detail?: unknown; reason?: unknown; problems?: unknown } }; message?: string }
  const status = e.response?.status
  const data = e.response?.data
  const reason = typeof data?.reason === 'string' ? data.reason : ''
  const detail = (typeof data?.detail === 'string' ? data.detail : e.message ?? '').slice(0, 300)
  const problems = Array.isArray(data?.problems) ? (data.problems as Refused['problems']) : []
  // a 5xx with no sentence of the server's is a proxy's: the write may have been made
  const kind: Refused['kind'] = !status || status === 504 || (status >= 500 && typeof data?.detail !== 'string') ? 'unknown'
    : reason === 'conflict' ? 'stale'
    : reason === 'exists' ? 'exists'
    : reason === 'duplicate_alertname' ? 'duplicate'
    : BLOCKED.includes(reason) || (status === 409 && !reason) ? 'blocked'
    : problems.length ? 'invalid'
    : 'other'
  return { kind, reason, detail, problems }
}

/** "1h30m" in seconds; 0 for anything else (the server says what is wrong with it). */
export const secondsOf = (d: string): number => [...d.matchAll(/(\d+)([smhdw])/g)].reduce((n, m) => n + Number(m[1]) * { s: 1, m: 60, h: 3600, d: 86_400, w: 604_800 }[m[2] as 's' | 'm' | 'h' | 'd' | 'w'], 0)

/** A row in the shape the AI layer and the fix hand-off read; a state the store did not answer is "unknown". */
export const storeRow = (r: AlertingRuleRow, i: number): RuleRow => ({
  key: String(i), group: r.group, name: r.alert, query: r.expr, forSeconds: secondsOf(r.for), state: r.state || 'unknown', health: r.health || 'unknown',
  lastError: r.lastError, firing: 0, pending: 0,
})

/** Why a row has no Edit button. */
export const whyNot = (r: AlertingRuleRow): ReturnType<typeof whyObject> | null =>
  r.editable ? null : whyObject({ origin: r.source, unsupported: r.unsupported ?? '' })

/** Why an object read just now may not be written; the key of the sentence under "why". */
export const whyObject = (o: Pick<AlertingRuleObject, 'origin' | 'unsupported'>): 'unsupported' | 'labels' | 'chart' | 'gitops' | 'other' | 'target' =>
  o.unsupported === 'metadata.labels' ? 'labels' : o.unsupported ? 'unsupported' : o.origin === 'kubeast' ? 'target' : o.origin

/** A check's warnings that mean Prometheus will not read the object. */
export const unread = (check: { warnings?: { code: string }[] } | undefined): boolean =>
  !!check?.warnings?.some((w) => w.code === 'selector_mismatch' || w.code === 'namespace_not_watched')

/** The numbers of "rules.<n>.<field>" after rule `gone` was taken out. */
export const withoutRule = (clashed: string[], gone: number): string[] => clashed.flatMap((key) => {
  const [head, n, field] = key.split('.')
  if (head !== 'rules' || field === undefined) return [key]
  const at = Number(n)
  return at === gone ? [] : [`rules.${at > gone ? at - 1 : at}.${field}`]
})
