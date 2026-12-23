// The address a copied link holds: the page's own address with its time range written as the two times it is now, so the
// link shows what was on the screen. A panel's link names the panel (viewPanel); the dashboard's names none.

export function rangeLink(
  base: string,
  params: URLSearchParams,
  resolved: { fromMs: number; toMs: number } | null,
  panel?: string,
): string {
  const next = new URLSearchParams(params)
  if (panel) next.set('viewPanel', panel)
  else next.delete('viewPanel')
  if (resolved) {
    next.set('from', String(resolved.fromMs))
    next.set('to', String(resolved.toMs))
  }
  next.delete('refresh')
  return `${base}?${next.toString()}`
}
