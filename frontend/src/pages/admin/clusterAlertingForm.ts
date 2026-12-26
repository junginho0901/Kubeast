import type { ClusterAlertingSettings } from '@/services/api/clusterAlerting'
import { failureText } from '@/utils/failureText'

export const alertingKey = (clusterId: string) => ['cluster-alerting', clusterId]

export const WRITE_TARGETS = ['direct', 'export'] as const
export const AM_TARGETS = ['none', 'alertmanagerconfig', 'mimir'] as const

type Words = [key: string, fallback: string]

export const WRITE_TARGET_TEXT: Record<string, Words> = {
  direct: ['dataSources.writeTarget.direct', 'Write to the cluster'],
  export: ['dataSources.writeTarget.export', 'Download as YAML'],
}
export const AM_TARGET_TEXT: Record<string, Words> = {
  none: ['dataSources.amTarget.none', 'Not written'],
  alertmanagerconfig: ['dataSources.amTarget.alertmanagerconfig', 'AlertmanagerConfig'],
  mimir: ['dataSources.amTarget.mimir', 'Mimir Alertmanager'],
}

export type AlertingField = Exclude<keyof ClusterAlertingSettings, 'version'>

export const FIELD_TEXT: Record<AlertingField, Words> = {
  write_target: ['dataSources.field.writeTarget', 'Rules'],
  rule_namespace: ['dataSources.field.ruleNamespace', 'Rule namespace'],
  rule_label_key: ['dataSources.field.ruleLabelKey', 'Rule label name'],
  rule_label_value: ['dataSources.field.ruleLabelValue', 'Rule label value'],
  am_target: ['dataSources.field.amTarget', 'Receivers'],
  am_namespace: ['dataSources.field.amNamespace', 'Receiver namespace'],
  ruler_store: ['dataSources.field.rulerStore', 'Mimir store'],
}

const FIELDS: readonly string[] = ['write_target', 'rule_namespace', 'rule_label_key', 'rule_label_value', 'am_target', 'am_namespace', 'ruler_store']

export const PROBLEM_TEXT: Record<AlertingField | 'pair', Words> = {
  write_target: ['dataSources.problem.writeTarget', 'Pick where rules are written.'],
  rule_namespace: ['dataSources.problem.namespace', 'This is not a namespace name. Use up to 63 lowercase letters, digits and -, starting and ending with a letter or digit.'],
  rule_label_key: ['dataSources.problem.labelKey', 'This is not a label name.'],
  rule_label_value: ['dataSources.problem.labelValue', 'This is not a label value.'],
  pair: ['dataSources.problem.labelPair', 'Fill in both the label name and the value, or leave both empty.'],
  am_target: ['dataSources.problem.amTarget', 'Pick where receivers are written.'],
  am_namespace: ['dataSources.problem.namespace', 'This is not a namespace name. Use up to 63 lowercase letters, digits and -, starting and ending with a letter or digit.'],
  ruler_store: ['dataSources.problem.rulerStore', 'This cluster has no metrics store of that name.'],
}

export interface FieldProblem {
  field: AlertingField
  words: Words
}

// The field a refused save names: the server's 400 starts with it ("rule_namespace: not a namespace name"). For the
// label pair it is the empty one of the two. Null: the answer names no field, and its own words are shown.
export function fieldProblem(err: unknown, sent: ClusterAlertingSettings): FieldProblem | null {
  if ((err as { response?: { status?: number } } | null)?.response?.status !== 400) return null
  const [head] = failureText(err).split(':')
  if (head === 'rule_label_key and rule_label_value') {
    return { field: sent.rule_label_key ? 'rule_label_value' : 'rule_label_key', words: PROBLEM_TEXT.pair }
  }
  if (!FIELDS.includes(head)) return null
  return { field: head as AlertingField, words: PROBLEM_TEXT[head as AlertingField] }
}

export const changedElsewhere = (err: unknown): boolean => (err as { response?: { status?: number } } | null)?.response?.status === 409

// The settings as a PUT sends them: the named fields alone, without the spaces typed around a value.
export function alertingBody(f: ClusterAlertingSettings): ClusterAlertingSettings {
  return {
    write_target: f.write_target,
    rule_namespace: f.rule_namespace.trim(),
    rule_label_key: f.rule_label_key.trim(),
    rule_label_value: f.rule_label_value.trim(),
    am_target: f.am_target,
    am_namespace: f.am_namespace.trim(),
    ruler_store: f.ruler_store,
    version: f.version,
  }
}

export const alertingChanged = (f: ClusterAlertingSettings, saved: ClusterAlertingSettings): boolean =>
  JSON.stringify(alertingBody(f)) !== JSON.stringify(alertingBody(saved))

const LABEL: AlertingField[] = ['rule_label_key', 'rule_label_value']

// A new read laid under what the person typed: a field they changed keeps their value, every other takes the new one.
// clashed: the fields the saved settings changed too, to another value than theirs. The label's name and value are one
// setting: changing either keeps both of theirs, so a save never writes a pair nobody chose.
export function keepTyped(was: ClusterAlertingSettings, form: ClusterAlertingSettings, now: ClusterAlertingSettings): { form: ClusterAlertingSettings; clashed: AlertingField[] } {
  const typed = alertingBody(form)
  const before = alertingBody(was)
  const together = (k: AlertingField): AlertingField[] => (LABEL.includes(k) ? LABEL : [k])
  const mine = (FIELDS as AlertingField[]).filter((k) => together(k).some((f) => typed[f] !== before[f]))
  return {
    form: { ...now, ...Object.fromEntries(mine.map((k) => [k, form[k]])) },
    clashed: mine.filter((k) => together(k).some((f) => now[f] !== before[f]) && together(k).some((f) => now[f] !== typed[f])),
  }
}
