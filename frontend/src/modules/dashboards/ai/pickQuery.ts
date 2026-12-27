/** The query the AI help reads something of, among those of the named stores: the first that is not hidden, else the
 *  first. A query with no store reads the metrics store. */
export function pickQuery<Q extends { store?: string; hide?: boolean }>(queries: readonly Q[], stores: readonly string[]): Q | undefined {
  const of = queries.filter((q) => stores.includes(q.store || 'prometheus'))
  return of.find((q) => !q.hide) ?? of[0]
}
