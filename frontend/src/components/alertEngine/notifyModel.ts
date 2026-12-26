// The contact point form and the policy tree as the screens edit them (alerting.mode c). No React and no reads.

import { listOf } from '@/components/alertEngine/model'
import type { ContactPoint, ContactPointFields, PolicyRoute, SilenceMatcher } from '@/services/api/alertEngine'

export const CONTACT_KINDS = ['slack', 'teams', 'discord', 'telegram', 'pagerduty', 'email', 'json', 'alertmanager']

export interface ContactForm {
  name: string
  kind: string
  secretName: string
  chatId: string
  severity: string
  from: string
  to: string
  allClusters: boolean
  clusters: string[]
  watchdog: boolean
}

export const contactFormOf = (c?: ContactPoint): ContactForm => ({
  name: c?.name ?? '', kind: c?.kind ?? 'slack', secretName: c?.secret_name ?? '', chatId: c?.settings.chatId ?? '', severity: c?.settings.severity ?? '',
  from: c?.settings.from ?? '', to: (c?.settings.to ?? []).join(', '), allClusters: c?.all_clusters ?? true, clusters: c?.clusters ?? [], watchdog: c?.watchdog ?? false,
})

/** Settings of another kind are left out: the server refuses them. */
export function contactFieldsOf(f: ContactForm): ContactPointFields {
  return {
    name: f.name.trim(),
    kind: f.kind,
    secret_name: f.secretName,
    settings: {
      ...(f.kind === 'telegram' ? { chatId: f.chatId.trim() } : {}),
      ...(f.kind === 'pagerduty' && f.severity ? { severity: f.severity } : {}),
      ...(f.kind === 'email' ? { from: f.from.trim(), to: listOf(f.to) } : {}),
    },
    all_clusters: f.allClusters,
    clusters: f.allClusters ? [] : f.clusters,
    watchdog: f.watchdog,
  }
}

export interface RouteForm {
  // for React's list: it stays while routes above are removed
  key: number
  contactPoint: string
  groupBy: string
  groupWait: string
  groupInterval: string
  repeat: string
  matchers: string
  keepOn: boolean
  routes: RouteForm[]
}

let keys = 0

const text = (n: number | undefined) => (n === undefined ? '' : String(n))

// parseMatcher takes one pair of quotes and the outer spaces off, so a value that has them of its own is wrapped
const written = (v: string) => (/^".*"$/.test(v) || v !== v.trim() ? `"${v}"` : v)

export const matcherText = (m: SilenceMatcher) => `${m.name}${m.isRegex ? (m.isEqual ? '=~' : '!~') : m.isEqual ? '=' : '!='}${written(m.value)}`

export function parseMatcher(line: string): SilenceMatcher | null {
  const found = /^\s*([A-Za-z_]\w*)\s*(=~|!~|!=|=)\s*(.*?)\s*$/.exec(line)
  if (!found) return null
  const [, name, op, raw] = found
  // quotes as a person writes them in PromQL or Alertmanager are not part of the value
  const value = /^"(.*)"$/.exec(raw)?.[1] ?? raw
  return { name, value, isRegex: op.endsWith('~'), isEqual: op.startsWith('=') }
}

export function routeFormOf(r?: PolicyRoute | null): RouteForm {
  return {
    key: ++keys,
    contactPoint: r?.contact_point ?? '',
    groupBy: (r?.group_by ?? []).join(', '),
    groupWait: text(r?.group_wait_s),
    groupInterval: text(r?.group_interval_s),
    repeat: text(r?.repeat_interval_s),
    matchers: (r?.matchers ?? []).map(matcherText).join('\n'),
    keepOn: r?.continue ?? false,
    routes: (r?.routes ?? []).map(routeFormOf),
  }
}

/** The tree to save, or the first condition line that cannot be read. */
export function routeOf(f: RouteForm): { route: PolicyRoute } | { bad: string } {
  const matchers: SilenceMatcher[] = []
  for (const line of f.matchers.split('\n').filter((l) => l.trim())) {
    const m = parseMatcher(line)
    if (!m) return { bad: line }
    matchers.push(m)
  }
  const routes: PolicyRoute[] = []
  for (const child of f.routes) {
    const made = routeOf(child)
    if ('bad' in made) return made
    routes.push(made.route)
  }
  const groupBy = listOf(f.groupBy)
  const seconds = (key: 'group_wait_s' | 'group_interval_s' | 'repeat_interval_s', v: string) => (v.trim() ? { [key]: Number(v) } : {})
  return {
    route: {
      ...(f.contactPoint ? { contact_point: f.contactPoint } : {}),
      ...(groupBy.length ? { group_by: groupBy } : {}),
      ...seconds('group_wait_s', f.groupWait),
      ...seconds('group_interval_s', f.groupInterval),
      ...seconds('repeat_interval_s', f.repeat),
      ...(matchers.length ? { matchers } : {}),
      ...(f.keepOn ? { continue: true } : {}),
      ...(routes.length ? { routes } : {}),
    },
  }
}
