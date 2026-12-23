// An alert rule drafted from a panel's query or from a service of the trace explorer (S10 10-4): the query and a
// threshold become one PrometheusRule the person reads, tries on the past once (backtest.ts) and hands to the AI chat,
// whose write tool and approval card are the only way it reaches the cluster. Nothing here sends or installs anything;
// the draft is text, written by code and never by the model, so the YAML the card shows is the YAML read here.

import type { Panel } from '../model'
import { PLACEHOLDER } from '../ai/assist'
import { ruleName, ruleable } from '../recordingRule'
import type { ObsSources } from '@/utils/obsSources'
import type { CRDInfo } from '@/services/api/types'

export const SEVERITIES = ['info', 'warning', 'critical'] as const
export type Severity = (typeof SEVERITIES)[number]

export const OPS = ['>', '>=', '<', '<='] as const
export type Op = (typeof OPS)[number]

/** The longest query a rule holds, and the longest wait before it fires (a day). */
export const EXPR_MAX = 4000
export const FOR_MAX_SECONDS = 86_400

export interface RuleInput {
  // the PromQL the rule watches, with no variable left in it
  expr: string
  // what the rule is called after (the panel's title or the service)
  title: string
  op: Op
  threshold: number | null
  // how long the condition holds before the rule fires, in seconds (0: at once)
  forSeconds: number
  severity: Severity
  namespace: string
  // one label the Prometheus Operator's ruleSelector asks for ("release" = "kube-prometheus-stack"); both empty: none
  selectorKey: string
  selectorValue: string
  // a second rule in the same group that fires when the query returns nothing at all (off by default)
  noData: boolean
}

/** What one field of the form is wrong with, as a code the screen words; the draft is not written while any stands. */
export type Problem =
  | { field: 'expr'; code: 'empty' | 'variable' | 'placeholder' | 'long' | 'control' | 'notPromql' }
  | { field: 'threshold'; code: 'missing' }
  | { field: 'for'; code: 'range' }
  | { field: 'namespace'; code: 'name' }
  | { field: 'selector'; code: 'name' | 'half' }
  | { field: 'noData'; code: NoDataBlock }

const LABEL = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/
const LABEL_KEY = /^[A-Za-z0-9]([-A-Za-z0-9_.]{0,61}[A-Za-z0-9])?$/
const LABEL_VALUE = /^([A-Za-z0-9]([-A-Za-z0-9_.]{0,61}[A-Za-z0-9])?)?$/

// a character YAML reads as a line break (CR, NEL, LS, PS) or a control character other than newline and tab: a query holding one could end the block the rule is written in
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F\u0085\u2028\u2029]/

export const DEFAULTS = { op: '>' as Op, forSeconds: 300, severity: 'warning' as Severity, namespace: 'monitoring' }

/** The input a form starts from: a seed's query and title with the draft's defaults. */
export function inputOf(seed: RuleSeed): RuleInput {
  return {
    expr: seed.expr,
    title: seed.title,
    op: seed.threshold?.op ?? DEFAULTS.op,
    threshold: seed.threshold?.value ?? null,
    forSeconds: DEFAULTS.forSeconds,
    severity: DEFAULTS.severity,
    namespace: DEFAULTS.namespace,
    selectorKey: '',
    selectorValue: '',
    noData: false,
  }
}

/** Why a query cannot have a no-data rule: a comparison with no bool, or absent already in it, leaves it empty at ordinary times, so absent() of it would fire always. */
export type NoDataBlock = 'comparison' | 'absent'

const COMPARE = /^(?:==|!=|>=|<=|>|<)/
const WORD = /[A-Za-z_:][A-Za-z0-9_:]*/y

function quotedEnd(s: string, i: number): number {
  const q = s[i]
  let j = i + 1
  while (j < s.length) {
    if (s[j] === '\\' && q !== '`') j += 2
    else if (s[j] === q) return j + 1
    else j += 1
  }
  return s.length
}

/** What keeps absent(expr) from standing for "no data": null when the query can have the rule. Strings, {matchers}, [ranges] and comments are passed over. */
export function noDataBlock(expr: string): NoDataBlock | null {
  let i = 0
  let compared = false
  while (i < expr.length) {
    const c = expr[i]
    if (c === '"' || c === "'" || c === '`') i = quotedEnd(expr, i)
    else if (c === '#') {
      const end = expr.indexOf('\n', i)
      i = end < 0 ? expr.length : end
    } else if (c === '{') {
      let j = i + 1
      while (j < expr.length && expr[j] !== '}') j = expr[j] === '"' || expr[j] === "'" || expr[j] === '`' ? quotedEnd(expr, j) : j + 1
      i = j + 1
    } else if (c === '[') {
      const end = expr.indexOf(']', i)
      i = end < 0 ? expr.length : end + 1
    } else if (/[A-Za-z_:]/.test(c)) {
      WORD.lastIndex = i
      const word = WORD.exec(expr)?.[0] ?? c
      if (word === 'absent' || word === 'absent_over_time') return 'absent'
      i += word.length
    } else if (COMPARE.test(expr.slice(i, i + 2))) {
      const op = COMPARE.exec(expr.slice(i, i + 2))?.[0] ?? c
      // a comparison keeps only the points that pass, unless "bool" follows it
      if (!/^\s*bool\b/.test(expr.slice(i + op.length))) compared = true
      i += op.length
    } else i += 1
  }
  return compared ? 'comparison' : null
}

/** What stands in the way of a draft: none when the input can be written. */
export function problems(i: RuleInput): Problem[] {
  const out: Problem[] = []
  const expr = i.expr.trim()
  if (expr === '') out.push({ field: 'expr', code: 'empty' })
  else if (expr.includes('$')) out.push({ field: 'expr', code: 'variable' })
  else if (PLACEHOLDER.test(expr)) out.push({ field: 'expr', code: 'placeholder' })
  else if (expr.length > EXPR_MAX) out.push({ field: 'expr', code: 'long' })
  else if (CONTROL.test(expr)) out.push({ field: 'expr', code: 'control' })
  else if (!ruleable('prometheus', expr)) out.push({ field: 'expr', code: 'notPromql' })
  if (i.threshold === null || !Number.isFinite(i.threshold)) out.push({ field: 'threshold', code: 'missing' })
  if (!Number.isInteger(i.forSeconds) || i.forSeconds < 0 || i.forSeconds > FOR_MAX_SECONDS) out.push({ field: 'for', code: 'range' })
  if (i.noData) {
    const block = noDataBlock(i.expr)
    if (block) out.push({ field: 'noData', code: block })
  }
  if (!LABEL.test(i.namespace) || i.namespace.length > 63) out.push({ field: 'namespace', code: 'name' })
  const key = i.selectorKey.trim()
  const value = i.selectorValue.trim()
  if ((key === '') !== (value === '')) out.push({ field: 'selector', code: 'half' })
  else if (key !== '' && (!LABEL_KEY.test(key) || !LABEL_VALUE.test(value))) out.push({ field: 'selector', code: 'name' })
  return out
}

/** The alert's name: the title's words in CamelCase, or the query's metric when the title has none; at most 64 characters. */
export function alertName(title: string, expr: string): string {
  const words = (title.match(/[A-Za-z0-9]+/g) ?? []).map((w) => w[0].toUpperCase() + w.slice(1))
  const base = words.join('') || (ruleName(expr).split(':')[1] ?? '').split('_').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('')
  const name = (base || 'Panel').replace(/^[0-9]+/, '')
  return `Kubeast${name}`.slice(0, 64)
}

/** The PrometheusRule's object name: the alert's, in the lower-case form a name takes. */
export function objectName(alert: string): string {
  return `kubeast-alert-${alert.replace(/^Kubeast/, '').replace(/([a-z0-9])([A-Z])|([A-Z]+)([A-Z][a-z])/g, '$1$3-$2$4').toLowerCase().replace(/[^a-z0-9-]/g, '-')}`.slice(0, 63).replace(/-+$/, '')
}

/** Prometheus's duration for a number of seconds: "5m", "1h30m", "90s". */
export function durationText(seconds: number): string {
  if (seconds <= 0) return '0s'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  return `${h ? `${h}h` : ''}${m ? `${m}m` : ''}${s ? `${s}s` : ''}`
}

const numberText = (n: number): string => String(n)

/** The query the rule fires on: the panel's query kept as it is, compared with the threshold. */
export function alertExpr(i: Pick<RuleInput, 'expr' | 'op' | 'threshold'>): string {
  const lines = i.expr.trim().split('\n').map((l) => l.trimEnd())
  const body = lines.length === 1 ? `(${lines[0]})` : `(\n${lines.map((l) => `  ${l}`).join('\n')}\n)`
  return `${body} ${i.op} ${numberText(i.threshold ?? 0)}`
}

/** The no-data rule's alert name: the alert's with NoData after it, the two together at most 64 characters. */
export function noDataName(alert: string): string {
  return `${alert.slice(0, 64 - 'NoData'.length)}NoData`
}

/** absent() of the panel's query, laid out as alertExpr lays out its own. */
export function noDataExpr(expr: string): string {
  const lines = expr.trim().split('\n').map((l) => l.trimEnd())
  return lines.length === 1 ? `absent(${lines[0]})` : `absent(\n${lines.map((l) => `  ${l}`).join('\n')}\n)`
}

// a value written inside double quotes: JSON's escapes are the YAML's
const quoted = (s: string): string => JSON.stringify(s)

/** The PrometheusRule (Prometheus Operator) holding the alert. Empty while a problem stands. */
export function ruleYaml(i: RuleInput): string {
  if (problems(i).length > 0) return ''
  const alert = alertName(i.title, i.expr)
  const key = i.selectorKey.trim()
  const lines = [
    'apiVersion: monitoring.coreos.com/v1',
    'kind: PrometheusRule',
    'metadata:',
    `  name: ${objectName(alert)}`,
    `  namespace: ${i.namespace}`,
    ...(key ? ['  labels:', `    ${key}: ${quoted(i.selectorValue.trim())}`] : []),
    'spec:',
    '  groups:',
    '    - name: kubeast.alerts',
    '      rules:',
    `        - alert: ${alert}`,
    '          expr: |-',
    ...alertExpr(i).split('\n').map((l) => `            ${l}`),
    ...(i.forSeconds > 0 ? [`          for: ${durationText(i.forSeconds)}`] : []),
    '          labels:',
    `            severity: ${i.severity}`,
    '          annotations:',
    `            summary: ${quoted(`${i.title.trim() || alert}: ${i.op} ${numberText(i.threshold ?? 0)}`.replace(/[{}]/g, ''))}`,
    ...(i.noData ? [
      `        - alert: ${noDataName(alert)}`,
      '          expr: |-',
      ...noDataExpr(i.expr).split('\n').map((l) => `            ${l}`),
      ...(i.forSeconds > 0 ? [`          for: ${durationText(i.forSeconds)}`] : []),
      '          labels:',
      `            severity: ${i.severity}`,
      '          annotations:',
      `            summary: ${quoted(`${i.title.trim() || alert}: no data`.replace(/[{}]/g, ''))}`,
    ] : []),
  ]
  return `${lines.join('\n')}\n`
}

// ---- where a draft starts ----

export interface RuleSeed {
  expr: string
  title: string
  // the threshold the source suggests, when it has one
  threshold?: { op: Op; value: number }
  from: 'panel' | 'traces'
}

/** The first threshold step above the base step of a panel's absolute thresholds: the line the panel already draws. */
export function suggestedThreshold(panel: Panel): { op: Op; value: number } | undefined {
  const t = panel.fieldDefaults?.thresholds
  if (!t || t.mode === 'percentage') return undefined
  const step = t.steps.find((s, n) => n > 0 && typeof s.value === 'number' && Number.isFinite(s.value))
  return step ? { op: '>', value: step.value as number } : undefined
}

/** A panel's seed: its first shown PromQL query that a rule can hold, with the panel's own threshold line. None otherwise. */
export function seedOfPanel(panel: Panel): RuleSeed | null {
  const q = (panel.queries ?? []).find((x) => !x.hide && ruleable(x.store ?? 'prometheus', (x.expr ?? '').trim()) && (x.expr ?? '').length <= EXPR_MAX)
  if (!q) return null
  const threshold = suggestedThreshold(panel)
  return { expr: (q.expr ?? '').trim(), title: panel.title ?? '', ...(threshold ? { threshold } : {}), from: 'panel' }
}

/** The span metrics a cluster's metric names show: Tempo's generator (label service) or the Collector's connector (label service_name). */
export type SpanFamily = { calls: string; latency: string | null; serviceLabel: string }

export function spanFamily(names: readonly string[]): SpanFamily | null {
  const has = (n: string) => names.includes(n)
  if (has('traces_spanmetrics_calls_total')) return { calls: 'traces_spanmetrics_calls_total', latency: has('traces_spanmetrics_latency_bucket') ? 'traces_spanmetrics_latency_bucket' : null, serviceLabel: 'service' }
  // the Collector's duration unit is the deployment's choice, so no latency seed is drawn for it
  if (has('traces_span_metrics_calls_total')) return { calls: 'traces_span_metrics_calls_total', latency: null, serviceLabel: 'service_name' }
  return null
}

const SERVICE = /^[A-Za-z0-9][A-Za-z0-9_.\-/: ]{0,127}$/

/**
 * A trace explorer service's seed over span metrics the cluster has: the error ratio, or the 95th percentile of latency
 * (Tempo's seconds). Null when the cluster has no such metrics, the service has a name a selector cannot hold, or the
 * kind cannot be drawn: the explorer then shows no button.
 */
export function seedOfService(service: string, kind: 'errors' | 'latency', names: readonly string[]): RuleSeed | null {
  const family = spanFamily(names)
  if (!family || !SERVICE.test(service)) return null
  const sel = `${family.serviceLabel}="${service}"`
  if (kind === 'errors') {
    const expr = `sum(rate(${family.calls}{${sel},status_code="STATUS_CODE_ERROR"}[5m])) / sum(rate(${family.calls}{${sel}}[5m]))`
    return { expr, title: `${service} error ratio`, threshold: { op: '>', value: 0.05 }, from: 'traces' }
  }
  if (!family.latency) return null
  return { expr: `histogram_quantile(0.95, sum by (le) (rate(${family.latency}{${sel}}[5m])))`, title: `${service} latency p95`, threshold: { op: '>', value: 1 }, from: 'traces' }
}

// ---- when the button is drawn ----

export type CrdState = 'on' | 'off' | 'unknown'

/** The Prometheus Operator's rule kind among the cluster's CRDs. A list that has not come in, or failed, is unknown. */
export function ruleCrdState(crds: readonly CRDInfo[] | undefined, failed: boolean): CrdState {
  if (failed || !crds) return 'unknown'
  return crds.some((c) => c.group === 'monitoring.coreos.com' && c.kind === 'PrometheusRule') ? 'on' : 'off'
}

/** Whether a screen draws the "make an alert rule" button: PromQL answers here, the AI chat is there, the cluster has the rule kind. Unknown hides it. */
export function ruleDraftOn(sources: ObsSources, crd: CrdState): boolean {
  return sources.sources.prometheus === 'on' && sources.sources.ai === 'on' && crd === 'on'
}

// ---- the hand-off to the chat ----

/**
 * The words that open the AI chat's input: the draft as written here and what the past showed, and the one thing asked
 * of the model (apply this manifest). The person reads and sends them; the card the chat then shows asks for the approval.
 */
export function chatText(i: { cluster: string; yaml: string; backtest: string; intro: string; ask: string }): string {
  return [i.intro, '', '```yaml', i.yaml.trimEnd(), '```', ...(i.backtest ? ['', i.backtest] : []), '', `${i.ask} (${i.cluster})`].join('\n')
}
