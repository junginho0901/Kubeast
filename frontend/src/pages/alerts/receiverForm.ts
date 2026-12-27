// The pure parts of the receivers form (ReceiversTab, ReceiverEditDialog): the text fields of an AlertmanagerConfig, what a
// save sends, and which stored value may stay. No value of a receiver is ever read back: its field starts empty.

import type { AlertingMatcher, AlertingReceiver, AlertingReceiverInput, AlertingReceiverList, AlertingReceiverRow, MatchType, ReceiverType } from '@/services/api/alerting'
import { labelMap, labelText } from '@/utils/alertingAnswer'

export const RECEIVER_TYPES: ReceiverType[] = ['slack', 'webhook', 'pagerduty', 'email']
export const MATCH_TYPES: MatchType[] = ['=', '!=', '=~', '!~']
export const MOST_RECEIVERS = 10
export const MOST_MATCHERS = 10

export interface ReceiverFields {
  // the line itself, whatever its name is while it is typed: the default receiver is held by it
  key: string
  // the stored name of a line read with a value in the Secret
  was?: string
  name: string
  type: ReceiverType
  // only what the person typed now; empty keeps the stored one where it may
  secret: string
  channel: string
  to: string
  from: string
  smarthost: string
  username: string
  sendResolved: boolean
}

export interface ReceiverForm {
  namespace: string
  name: string
  // one "key=value" per line
  labels: string
  receivers: ReceiverFields[]
  // the key of the default receiver's line
  receiver: string
  // comma separated
  groupBy: string
  groupWait: string
  groupInterval: string
  repeatInterval: string
  matchers: Required<AlertingMatcher>[]
  resourceVersion: string
}

// the operator's defaults
const resolvedByDefault = (type: ReceiverType) => type === 'webhook' || type === 'pagerduty'

let lines = 0
export const emptyReceiver = (name = ''): ReceiverFields => ({ key: `n${++lines}`, name, type: 'slack', secret: '', channel: '', to: '', from: '', smarthost: '', username: '', sendResolved: false })

/** Another type is another destination: what was typed for the old one does not carry over. */
export const ofType = (r: ReceiverFields, type: ReceiverType): ReceiverFields =>
  type === r.type ? r : { ...r, type, secret: '', sendResolved: resolvedByDefault(type) }

export const hasSecret = (r: Pick<ReceiverFields, 'type' | 'username'>): boolean => r.type !== 'email' || !!r.username.trim()

export const newForm = (d: AlertingReceiverList['defaults']): ReceiverForm => {
  const first = emptyReceiver()
  return {
    namespace: d.namespace || 'monitoring', name: '', labels: labelText(d.labels ?? {}), receivers: [first], receiver: first.key,
    groupBy: '', groupWait: '', groupInterval: '', repeatInterval: '', matchers: [], resourceVersion: '',
  }
}

const keyNamed = (receivers: ReceiverFields[], name: string): string => receivers.find((r) => r.name.trim() === name)?.key ?? ''

export const formOfRow = (row: AlertingReceiverRow): ReceiverForm => {
  const receivers = row.receivers.map((r, i): ReceiverFields => {
    const fields: ReceiverFields = {
      ...emptyReceiver(r.name), key: `r${i}`, type: r.type ?? 'slack', channel: r.channel ?? '', to: r.to ?? '', from: r.from ?? '',
      smarthost: r.smarthost ?? '', username: r.username ?? '', sendResolved: r.sendResolved ?? resolvedByDefault(r.type ?? 'slack'),
    }
    return hasSecret(fields) ? { ...fields, was: r.name } : fields
  })
  return {
  namespace: row.namespace,
  name: row.name,
  labels: labelText(row.labels ?? {}),
  resourceVersion: row.resourceVersion ?? '',
  receivers,
  receiver: keyNamed(receivers, row.route?.receiver ?? ''),
  groupBy: (row.route?.groupBy ?? []).join(', '),
  groupWait: row.route?.groupWait ?? '',
  groupInterval: row.route?.groupInterval ?? '',
  repeatInterval: row.route?.repeatInterval ?? '',
  matchers: (row.route?.matchers ?? []).map((m) => ({ name: m.name, value: m.value, matchType: m.matchType ?? '=' })),
  }
}

/** The stored receivers of the object that was read: the ones whose value is in its Secret. */
export const storedOf = (row: AlertingReceiverRow): ReceiverFields[] => formOfRow(row).receivers.filter(hasSecret)

/** The stored value a receiver had: 'keep' while it sends to the same place, 'moved' when it has to be given again. */
export function storedValue(r: ReceiverFields, stored: ReceiverFields[]): 'keep' | 'moved' | 'none' {
  if (!hasSecret(r)) return 'none'
  const was = stored.find((s) => s.name === r.name.trim())
  // renamed: the stored value is under the old name
  if (!was) return r.was && r.was !== r.name.trim() ? 'moved' : 'none'
  return was.type === r.type && (r.type !== 'email' || was.smarthost.trim() === r.smarthost.trim()) ? 'keep' : 'moved'
}

function sentReceiver(r: ReceiverFields, stored: ReceiverFields[]): AlertingReceiver {
  const out: AlertingReceiver = { name: r.name.trim(), type: r.type, sendResolved: r.sendResolved }
  if (r.type === 'slack' && r.channel.trim()) out.channel = r.channel.trim()
  if (r.type === 'email') Object.assign(out, { to: r.to.trim(), from: r.from.trim(), smarthost: r.smarthost.trim(), ...(r.username.trim() ? { username: r.username.trim() } : {}) })
  if (hasSecret(r)) {
    if (r.secret) out.secretValue = r.secret
    else if (storedValue(r, stored) === 'keep') out.keepSecret = true
  }
  return out
}

export function inputOfForm(f: ReceiverForm, stored: ReceiverFields[]): AlertingReceiverInput {
  const groupBy = f.groupBy.split(',').map((g) => g.trim()).filter(Boolean)
  const matchers = f.matchers.filter((m) => m.name.trim() || m.value).map((m) => ({ ...m, name: m.name.trim() }))
  return {
    labels: labelMap(f.labels),
    receivers: f.receivers.map((r) => sentReceiver(r, stored)),
    route: {
      // one receiver is the default one: there is nothing to pick
      receiver: (f.receivers.length === 1 ? f.receivers[0] : f.receivers.find((r) => r.key === f.receiver))?.name.trim() ?? '',
      ...(groupBy.length ? { groupBy } : {}),
      ...(f.groupWait.trim() ? { groupWait: f.groupWait.trim() } : {}),
      ...(f.groupInterval.trim() ? { groupInterval: f.groupInterval.trim() } : {}),
      ...(f.repeatInterval.trim() ? { repeatInterval: f.repeatInterval.trim() } : {}),
      ...(matchers.length ? { matchers } : {}),
    },
    resourceVersion: f.resourceVersion,
  }
}

/** Label keys that were on the object and are no longer in the form: a save leaves them on the object. */
export const removedLabels = (saved: ReceiverForm, form: ReceiverForm): string[] => {
  const now = labelMap(form.labels)
  return Object.keys(labelMap(saved.labels)).filter((k) => !(k in now))
}

export const PARTS = ['labels', 'receivers', 'route'] as const
export type Part = (typeof PARTS)[number]

const FIELDS: Record<Part, (keyof ReceiverForm)[]> = {
  labels: ['labels'], receivers: ['receivers'], route: ['receiver', 'groupBy', 'groupWait', 'groupInterval', 'repeatInterval', 'matchers'],
}
const UNIT: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000, y: 31_536_000_000 }
// the server writes a duration back in one form ("60s" as "1m"): the same length is the same value
const length = (d: string | undefined): string | number | undefined => {
  if (!d || !/^((\d+)(ms|[smhdwy]))+$/.test(d)) return d
  return [...d.matchAll(/(\d+)(ms|[smhdwy])/g)].reduce((n, m) => n + Number(m[1]) * UNIT[m[2]], 0)
}
// a part as a save would send it, without any value: what was read holds none, so a typed one could never be equal
function partOf(f: ReceiverForm, part: Part): string {
  if (part === 'labels') return labelText(labelMap(f.labels))
  const sent = inputOfForm(f, [])
  if (part === 'receivers') return JSON.stringify(sent.receivers.map(({ secretValue: _v, keepSecret: _k, ...r }) => r))
  return JSON.stringify({ ...sent.route, groupWait: length(sent.route.groupWait), groupInterval: length(sent.route.groupInterval), repeatInterval: length(sent.route.repeatInterval) })
}

/** Whether "now", as read, holds what "form" shows. A typed value is never read back, so it cannot be said to. */
export const sameForm = (form: ReceiverForm, now: ReceiverForm): boolean =>
  !form.receivers.some((r) => r.secret) && PARTS.every((part) => partOf(form, part) === partOf(now, part))

/** The form over a newer object: a part the person changed since "was" stays as typed, the others are read from "now".
 *  "clashed" names the parts both changed, to different values. */
export function keepTyped(was: ReceiverForm, form: ReceiverForm, now: ReceiverForm): { form: ReceiverForm; clashed: Part[] } {
  const out: ReceiverForm = { ...now }
  const clashed: Part[] = []
  for (const part of PARTS) {
    const typed = part === 'receivers' && form.receivers.some((r) => r.secret)
    if (!typed && partOf(form, part) === partOf(was, part)) continue
    for (const k of FIELDS[part]) Object.assign(out, { [k]: form[k] })
    if (partOf(now, part) !== partOf(was, part) && partOf(now, part) !== partOf(form, part)) clashed.push(part)
  }
  // the receivers and the route may come from different sides: the default goes over by its name
  const from = out.matchers === form.matchers ? form : now
  out.receiver = keyNamed(out.receivers, from.receivers.find((r) => r.key === from.receiver)?.name.trim() ?? '')
  return { form: out, clashed }
}

/** Why an object may not be written here; the key of the sentence under "why". */
export const whyRow = (row: Pick<AlertingReceiverRow, 'source' | 'unsupported'>): 'unsupported' | 'labels' | 'chart' | 'gitops' | 'other' | 'target' =>
  row.unsupported === 'metadata.labels' ? 'labels' : row.unsupported ? 'unsupported' : row.source === 'kubeast' ? 'target' : row.source

const WARNINGS = ['no_alertmanagerconfig_crd', 'strategy_unknown', 'selector_mismatch', 'namespace_not_watched', 'namespace_matcher_replaced', 'secret_left']
/** A warning code that has a sentence here; any other is shown as it is. */
export const knownWarning = (code: string): boolean => WARNINGS.includes(code)
