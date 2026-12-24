// The address a dashboard list's row opens: the dashboard, with (as the panel's options ask) the viewing dashboard's
// time range as the two times it shows now and its variables' values as var-<name> pairs, one per value.

export interface DashLinkOptions {
  keepTime: boolean
  includeVars: boolean
}

/** The list panel's two link options (Grafana's "Include current time range" and "Include current template variable values"); both off by default. */
export function dashLinkOptions(options: Record<string, unknown> | undefined): DashLinkOptions {
  return { keepTime: options?.keepTime === true, includeVars: options?.includeVars === true }
}

export function dashListHref(id: string, opts: DashLinkOptions, range: { fromMs: number; toMs: number } | null, vars: { name: string; values: string[] }[]): string {
  const params = new URLSearchParams()
  if (opts.keepTime && range && range.toMs > range.fromMs) {
    params.set('from', String(Math.round(range.fromMs)))
    params.set('to', String(Math.round(range.toMs)))
  }
  if (opts.includeVars) {
    for (const v of vars) for (const value of v.values) params.append(`var-${v.name}`, value)
  }
  const query = params.toString()
  return `/dashboards/${encodeURIComponent(id)}${query ? `?${query}` : ''}`
}
