// What the application filter works out in the browser: which rows of a list are one application's.
import type { AppMember, AppMembers } from '@/services/api'
import { appLabels, appSourceText, NO_GROUP, NOT_READ } from '@/utils/appNames'

export type Tr = (key: string, fallback: string, options?: Record<string, unknown>) => string

export const MAX_NAMES = 50
export const MAX_NAMES_LENGTH = 4000
// a Not read object made this lately may be of an owner the server has yet to read: asked again, this long after each answer
export const YOUNG_SECONDS = 600
export const ASK_NOT_READ_AFTER = [10_000, 60_000, 60_000]

export interface FilterRow { name: string; namespace?: string; created_at?: string | null }

/** `app`: an application's key, "(none)" or "(not read)"; null for an object the server no longer has. */
export interface Known { app: string | null; made: number }

export const rowId = (r: FilterRow): string => `${r.namespace ?? ''}/${r.name}`
export const madeAt = (r: FilterRow): number => (r.created_at ? Math.floor(Date.parse(r.created_at) / 1000) || 0 : 0)
export const identity = (r: FilterRow): string => `${rowId(r)}@${madeAt(r)}`
export const askedName = (r: FilterRow): string => (r.namespace ? `${r.namespace}/${r.name}` : r.name)

export const keyOfPlace = (m: AppMembers, place: number): string => (place === -1 ? NO_GROUP : place === -2 ? NOT_READ : m.apps[place]?.key ?? NOT_READ)

/** What an answer says of the row, or undefined: not named there. */
export function answered(m: AppMembers, row: FilterRow): Known | undefined {
  const entry = m.rows?.[row.namespace ?? '']?.[row.name]
  return entry && { app: keyOfPlace(m, entry[0]), made: entry[1] }
}

/** What is known of the row. One made at another time is another object of the same name: not known. */
export function lookup(m: AppMembers, later: ReadonlyMap<string, Known>, row: FilterRow): Known | undefined {
  const known = (later.size ? later.get(rowId(row)) : undefined) ?? answered(m, row)
  if (!known?.made) return known
  const made = madeAt(row)
  return !made || known.made === made ? known : undefined
}

export interface Tally<T> {
  /** the application's rows; a row whose application is not known yet is not among them */
  rows: T[]
  /** how many rows each value of app= holds */
  counts: Map<string, number>
  unknown: T[]
  /** the rows answered Not read */
  notRead: T[]
}

/** One pass over the list's rows, before the application is applied: what to show, to count and to ask. */
export function tallyRows<T extends FilterRow>(rows: readonly T[], app: string, m: AppMembers, later: ReadonlyMap<string, Known>): Tally<T> {
  const out: Tally<T> = { rows: [], counts: new Map(), unknown: [], notRead: [] }
  for (const row of rows) {
    const known = lookup(m, later, row)
    if (!known) {
      out.unknown.push(row)
      continue
    }
    if (known.app === null) continue
    out.counts.set(known.app, (out.counts.get(known.app) ?? 0) + 1)
    if (known.app === NOT_READ) out.notRead.push(row)
    if (known.app === app) out.rows.push(row)
  }
  return out
}

/** The names in the fewest requests that each stay under the address's length. */
export function nameChunks(names: readonly string[]): string[][] {
  const chunks: string[][] = []
  let length = 0
  for (const name of names) {
    const last = chunks[chunks.length - 1]
    if (last && length + 1 + name.length <= MAX_NAMES_LENGTH) {
      last.push(name)
      length += 1 + name.length
    } else {
      chunks.push([name])
      length = name.length
    }
  }
  return chunks
}

export interface AppOption { value: string; label: string; hint: string; count: number; fullHint?: string }

// the picker is as narrow as its field: a label's source is written without its prefix there
const sourceHint = (source: Parameters<typeof appSourceText>[0]): Pick<AppOption, 'hint' | 'fullHint'> => {
  const full = appSourceText(source)
  const hint = full.replace('app.kubernetes.io/', '')
  return hint === full ? { hint } : { hint, fullHint: full }
}

/**
 * The applications with most objects first, then what has none and what was not read. One with no object is left out,
 * unless it is the chosen one.
 */
export function appOptions(m: Pick<AppMembers, 'apps' | 'none' | 'not_read'>, tr: Tr, chosen = ''): AppOption[] {
  // names that repeat are told apart among all the answer's applications
  const labels = appLabels(Object.fromEntries(m.apps.map((a) => [a.key, a])) as Parameters<typeof appLabels>[0])
  const held = (value: string, count: number) => count > 0 || value === chosen
  const apps = m.apps
    .filter((a) => held(a.key, a.count))
    .map((a: AppMember) => ({ value: a.key, label: labels[a.key] ?? a.name, ...sourceHint(a.source as Parameters<typeof appSourceText>[0]), count: a.count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
  if (held(NO_GROUP, m.none)) apps.push({ value: NO_GROUP, label: appWord(NO_GROUP, tr), hint: '', count: m.none })
  if (held(NOT_READ, m.not_read)) apps.push({ value: NOT_READ, label: appWord(NOT_READ, tr), hint: '', count: m.not_read })
  return apps
}

const decoded = (part: string): string => {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

/** The words of a value of app= that the answer does not name: the application's name in the key. */
export function appWord(value: string, tr: Tr): string {
  if (value === NO_GROUP) return tr('resourceGraph.appGroup.noApplication', 'No application')
  if (value === NOT_READ) return tr('resourceGraph.appGroup.notRead', 'Not read')
  const parts = value.split('/')
  // argocd/<name>/<installation>
  if (parts.length === 3 && parts[0] === 'argocd') return decoded(parts[1])
  return decoded(parts[parts.length - 1]) || value
}
