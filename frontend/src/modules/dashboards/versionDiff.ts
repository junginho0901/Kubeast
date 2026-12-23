import type { Dashboard } from './model'

// What differs between a kept version of a dashboard and its current one, for the history screen: each value of the
// two documents at its path (spec.panels.cpu.title, spec.variables[0].name), the paths one holds and the other does
// not, and the values that differ. Read only; the id and the version number, which always differ, are left out.

export type DiffKind = 'added' | 'removed' | 'changed'

export interface DiffRow {
  kind: DiffKind
  path: string
  // the value's JSON in the version and in the current document (none where the path is not there)
  version?: string
  current?: string
}

export interface VersionDiff {
  rows: DiffRow[]
  // every difference, rows holds the first `limit` of them
  total: number
}

/** The JSON text of a value, cut to `max` characters. */
export function shortJSON(value: unknown, max = 120): string {
  const text = JSON.stringify(value) ?? 'null'
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** Each value of a document at its path, in the document's order: objects by key, lists by index, empty ones whole. */
export function leaves(value: unknown, path = '', out = new Map<string, unknown>()): Map<string, unknown> {
  if (Array.isArray(value) && value.length > 0) {
    value.forEach((v, i) => leaves(v, `${path}[${i}]`, out))
  } else if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0) {
    for (const [k, v] of Object.entries(value)) leaves(v, path ? `${path}.${k}` : k, out)
  } else {
    out.set(path, value)
  }
  return out
}

function withoutIdentity(d: Dashboard): Dashboard {
  const { id: _id, version: _version, ...metadata } = d.metadata
  return { ...d, metadata }
}

/**
 * The differences between version (a kept version's document) and current, at most `limit` rows: the version's paths
 * in its order (removed since, or changed), then the paths only the current one holds (added since).
 */
export function versionDiff(version: Dashboard, current: Dashboard, limit = 200): VersionDiff {
  const before = leaves(withoutIdentity(version))
  const after = leaves(withoutIdentity(current))
  const rows: DiffRow[] = []
  let total = 0
  const add = (row: DiffRow) => {
    total += 1
    if (rows.length < limit) rows.push(row)
  }
  for (const [path, v] of before) {
    if (!after.has(path)) {
      if (!emptiedBelow(v, path, after)) add({ kind: 'removed', path, version: shortJSON(v) })
    } else if (JSON.stringify(after.get(path)) !== JSON.stringify(v)) add({ kind: 'changed', path, version: shortJSON(v), current: shortJSON(after.get(path)) })
  }
  for (const [path, v] of after) if (!before.has(path) && !emptiedBelow(v, path, before)) add({ kind: 'added', path, current: shortJSON(v) })
  return { rows, total }
}

// An empty object or list whose place the other document fills: the values under it are the rows, not the emptiness.
function emptiedBelow(value: unknown, path: string, other: Map<string, unknown>): boolean {
  if (!value || typeof value !== 'object') return false
  for (const p of other.keys()) if (p.startsWith(`${path}.`) || p.startsWith(`${path}[`)) return true
  return false
}
