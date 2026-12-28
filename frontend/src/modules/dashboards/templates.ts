// The templates: dashboards Kubeast ships as starting points (dashboards-service, GET /api/v1/dashboards/templates). A
// template names the metrics its panels read (requires); the Templates tab reads the metric names of a cluster once and
// says, for each template, whether the cluster has all of them (have), lacks some (none) or already uses it (inUse). A
// template with none of its data cannot be used from the tab. A dashboard made from a template carries the tag
// template:<id>, which is how the tab finds the ones in use and how the history screen offers going back to it.

import { client } from '@/services/api/client'
import type { Dashboard, DashboardSummary } from './model'

export interface Template {
  id: string
  title: string
  description: string
  tags: string[]
  // templates of one variant group draw the same thing from differently named metrics; the gallery shows the one the cluster has
  variant?: string
  // the metric names the template's Prometheus queries read, without the optional ones
  requires: string[]
  // metric names its panels also read that a working setup can lack: they never block the template
  optional?: string[]
  panels: number
  dashboard: Dashboard
}

export interface TemplateList {
  items: Template[]
  tag_prefix: string
}

export const TEMPLATE_TAG = 'template:'

export const templatesApi = {
  list: async (signal?: AbortSignal): Promise<TemplateList> => (await client.get('/dashboards/templates', { signal })).data,
}

export type TemplateState = 'have' | 'none' | 'inUse' | 'unknown'

/** The template ids a dashboard's tags name (template:<id>). */
export const templateIdsOf = (tags: readonly string[] | undefined): string[] => (tags ?? []).filter((t) => t.startsWith(TEMPLATE_TAG)).map((t) => t.slice(TEMPLATE_TAG.length))

/** The metric names a template needs that the cluster does not have. */
export const missingMetrics = (t: Pick<Template, 'requires'>, names: ReadonlySet<string>): string[] => t.requires.filter((n) => !names.has(n))

/** The optional metric names of a template that were not among the names read. */
export const missingOptional = (t: Pick<Template, 'optional'>, names: ReadonlySet<string>): string[] => (t.optional ?? []).filter((n) => !names.has(n))

/**
 * The series selector that narrows the read of metric names to those the templates read, so a store with more names
 * than one answer holds does not cut the list; '' when no template names a metric. The names are plain metric names.
 */
export function namesSelector(items: readonly Pick<Template, 'requires' | 'optional'>[]): string {
  const names = [...new Set(items.flatMap((t) => [...t.requires, ...(t.optional ?? [])]))].sort()
  return names.length ? `{__name__=~"${names.join('|')}"}` : ''
}

/**
 * What the tab says of a template: inUse when a dashboard the person can see was made from it, unknown while the
 * cluster's metric names are not read (or could not be, or are cut short and a name is missing), have when the cluster
 * has every metric the template reads, else none. A template in use stays usable (a second dashboard from it is allowed); only none is not.
 */
export function stateOf(t: Template, names: ReadonlySet<string> | null, usedIds: ReadonlySet<string>, truncated = false): TemplateState {
  if (usedIds.has(t.id)) return 'inUse'
  if (names === null) return 'unknown'
  if (missingMetrics(t, names).length === 0) return 'have'
  // the store cut its list of names: a name that is not in it may still be there
  return truncated ? 'unknown' : 'none'
}

/**
 * The templates the gallery shows: of a variant group, those the cluster has the data of (all of them when none has, or
 * while not read) and those in use. `dataOf` is the state of a template by its data alone, whether or not it is in use.
 */
export function shownTemplates<T extends Pick<Template, 'id' | 'variant'>>(items: readonly T[], stateOf: (t: T) => TemplateState, dataOf: (t: T) => TemplateState = stateOf): T[] {
  const have = new Set(items.filter((t) => t.variant && dataOf(t) === 'have').map((t) => t.variant))
  return items.filter((t) => !t.variant || !have.has(t.variant) || dataOf(t) === 'have' || stateOf(t) === 'inUse')
}

/** Whether the person may make a dashboard from the template: its data is there, or not read (the checks then answer). */
export const usable = (state: TemplateState): boolean => state !== 'none'

/** The ids of the templates the dashboards in a list were made from. */
export function usedTemplateIds(items: readonly Pick<DashboardSummary, 'tags'>[]): Set<string> {
  const out = new Set<string>()
  for (const d of items) for (const id of templateIdsOf(d.tags)) out.add(id)
  return out
}

/** A name the service has not taken: the template's, then -2, -3 and so on (at most 63 characters, lowercase and dashes). */
export function freeName(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) {
    const suffix = `-${n}`
    const name = `${base.slice(0, 63 - suffix.length)}${suffix}`
    if (!taken.has(name)) return name
  }
}

/** The document a new dashboard of the template is saved with: the template's own, under a free name. */
export function fromTemplate(t: Template, taken: ReadonlySet<string>): Dashboard {
  const doc: Dashboard = JSON.parse(JSON.stringify(t.dashboard))
  doc.metadata = { ...doc.metadata, name: freeName(t.dashboard.metadata.name, taken) }
  delete doc.metadata.id
  delete doc.metadata.version
  return doc
}

/**
 * The document a dashboard is put back to: the template's panels, layout, variables and time, with the dashboard's own
 * name, title, description, folder, scope and tags (the template's tag stays), at the version it was read at. Nothing is
 * saved by this; the person saves it once, as any edit.
 */
export function backToTemplate(current: Dashboard, t: Template): Dashboard {
  const doc: Dashboard = JSON.parse(JSON.stringify(t.dashboard))
  const tags = new Set(current.metadata.tags ?? [])
  tags.add(TEMPLATE_TAG + t.id)
  return { ...doc, metadata: { ...current.metadata, tags: [...tags] } }
}
