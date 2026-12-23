// What a read of Advanced Search left out, as the toolbar's notices say it: the types whose list failed ("N failed", with
// each reason and, for a list that stopped on a later page, how many objects came first) and the types the server cut at
// the limit ("the first N only", of how many when the server counted them).
export interface SearchRead {
  // kept: the objects of this type from the earlier read, shown again because this read of it failed
  errors: { type: string; error: string; loaded?: number; kept?: number }[]
  cut: { type: string; limit: number; remaining?: number }[]
}

// The same for the floating chat, beside the results: results over part of the objects are not told as complete.
export function searchReadGaps(read: Partial<SearchRead> | undefined): Record<string, unknown> {
  const errors = read?.errors ?? []
  const cut = read?.cut ?? []
  if (errors.length === 0 && cut.length === 0) return {}
  return {
    complete: false,
    failed_types: errors.length
      ? errors.map((e) => ({ type: e.type, reason: e.error, ...(e.loaded !== undefined ? { read_before_failure: e.loaded } : {}), ...(e.kept !== undefined ? { not_read_again: true, objects_from_earlier_read: e.kept } : {}) }))
      : undefined,
    cut_types: cut.length
      ? cut.map((c) => ({ type: c.type, first: c.limit, ...(c.remaining ? { of: c.limit + c.remaining } : {}) }))
      : undefined,
  }
}

/** The gaps in a line of the layer's summary ("" when the read is whole). */
export function searchReadGapsText(read: Partial<SearchRead> | undefined): string {
  const errors = read?.errors ?? []
  const cut = read?.cut ?? []
  return `${errors.length ? ` · kinds failed: ${errors.length} (${errors.map((e) => `${e.type}${e.kept !== undefined ? `, ${e.kept} objects kept from the earlier read` : ''}`).join(', ')})` : ''}${
    cut.length ? ` · kinds read only up to the first ${cut[0].limit}: ${cut.map((c) => c.type).join(', ')}` : ''
  }`
}

/**
 * The objects of one type from the earlier read of the same search, to show again when this read of the type failed.
 * None for a type not read before, or one the cluster now refuses (403): its old objects are not shown.
 */
export function earlierItems(earlier: { byType?: Record<string, unknown[]> } | undefined, type: string, err: unknown): unknown[] | null {
  const status = (err as { response?: { status?: number } } | null | undefined)?.response?.status
  if (status === 403 || status === 401) return null
  // a list that stopped on a later page tells only its text: a refusal there is told by it
  if (typeof err === 'string' && /forbidden|not allowed|permission/i.test(err)) return null
  const kept = earlier?.byType?.[type]
  return kept && kept.length > 0 ? kept : null
}

const placeOf = (o: unknown): string => {
  const m = (o as { metadata?: { namespace?: string; name?: string } } | null)?.metadata
  return `${m?.namespace ?? ''}/${m?.name ?? ''}`
}

// the API server lists in the order of the etcd key, `<namespace>/<name>` compared as text (`monitoring-alpha/x` comes
// before `monitoring/x`, since `-` sorts before `/`)
const comesAfter = (a: string, b: string): boolean => a > b

// A grant limited to namespaces is read namespace by namespace in the order the grant names them, each by name, so the
// text order of `<namespace>/<name>` is not the list's order there.
const afterInGrant = (a: string, b: string, grant: string[]): boolean => {
  const [an, ...ar] = a.split('/')
  const [bn, ...br] = b.split('/')
  const ai = grant.indexOf(an)
  const bi = grant.indexOf(bn)
  if (ai < 0 || bi < 0) return comesAfter(a, b)
  return ai !== bi ? ai > bi : ar.join('/') > br.join('/')
}

const objectKey = (o: unknown): string => {
  const m = (o as { metadata?: { uid?: string; namespace?: string; name?: string } } | null)?.metadata
  return m?.uid || `${m?.namespace ?? ''}/${m?.name ?? ''}`
}

/**
 * A list that stopped on a later page: the pages just read, then the earlier objects of the type that lie past the
 * stop (after the last object just read, in the list's order), so the pages just read are not thrown away and an object
 * since deleted from them does not come back. `kept` counts those earlier ones.
 */
export function mergeStoppedList<T>(fresh: T[], earlier: T[], grantNamespaces?: string[] | null): { items: T[]; kept: number } {
  const seen = new Set(fresh.map(objectKey))
  const last = fresh.length > 0 ? placeOf(fresh[fresh.length - 1]) : null
  const after = grantNamespaces?.length ? (a: string, b: string) => afterInGrant(a, b, grantNamespaces) : comesAfter
  const rest = earlier.filter((o) => !seen.has(objectKey(o)) && (last === null || after(placeOf(o), last)))
  return { items: [...fresh, ...rest], kept: rest.length }
}
