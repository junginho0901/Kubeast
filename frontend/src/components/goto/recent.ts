// The objects opened lately, kept in this tab only (sessionStorage): kind, namespace and name, so a name never stays in
// the browser past the tab. Logging out clears them.

// `api`: the resource that serves a custom resource instance (<group>/<version>/<plural>), so a Kind two groups serve opens the same object
export type Recent = { cluster: string; kind: string; namespace?: string; name: string; api?: string }

export const RECENT_KEY = 'kubeast.goto.recent'
export const RECENT_MAX = 10

const text = (v: unknown): v is string => typeof v === 'string' && v !== '' && v.length <= 253

export function parseRecent(raw: string | null): Recent[] {
  if (!raw) return []
  try {
    const list: unknown = JSON.parse(raw)
    if (!Array.isArray(list)) return []
    const out: Recent[] = []
    for (const r of list) {
      const o = r as Record<string, unknown> | null
      if (!o || typeof o !== 'object' || !text(o.kind) || !text(o.name) || typeof o.cluster !== 'string') continue
      if (o.namespace !== undefined && !text(o.namespace)) continue
      if (o.api !== undefined && !text(o.api)) continue
      out.push({ cluster: o.cluster, kind: o.kind, name: o.name, ...(o.namespace ? { namespace: o.namespace as string } : {}), ...(o.api ? { api: o.api as string } : {}) })
    }
    return out.slice(0, RECENT_MAX)
  } catch {
    return []
  }
}

const same = (a: Recent, b: Recent) => a.cluster === b.cluster && a.kind === b.kind && a.namespace === b.namespace && a.name === b.name && a.api === b.api

/** The list with `item` first, once, at most RECENT_MAX long. */
export function withRecent(list: Recent[], item: Recent): Recent[] {
  return [item, ...list.filter((r) => !same(r, item))].slice(0, RECENT_MAX)
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const session = (): Store | null => {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage
  } catch {
    return null
  }
}

export function readRecent(store: Store | null = session()): Recent[] {
  try {
    return parseRecent(store?.getItem(RECENT_KEY) ?? null)
  } catch {
    return []
  }
}

export function rememberRecent(item: Recent, store: Store | null = session()): void {
  try {
    store?.setItem(RECENT_KEY, JSON.stringify(withRecent(readRecent(store), item)))
  } catch {
    // a full or blocked store keeps no list
  }
}

export function clearRecent(store: Store | null = session()): void {
  try {
    store?.removeItem(RECENT_KEY)
  } catch {
    // nothing kept
  }
}
