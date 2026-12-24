import type { DashboardSummary } from '../model'

// The starred dashboards the sidebar lists under the Dashboards line: the first few of the person's own stars, and
// whether there are more than those (the "All starred" line opens the whole list on the Dashboards screen).
export const STARRED_NAV_MAX = 5

export interface StarredNav {
  lines: DashboardSummary[]
  // more stars than lines
  more: boolean
}

export function starredNav(items: readonly DashboardSummary[] | undefined): StarredNav {
  const all = items ?? []
  return { lines: all.slice(0, STARRED_NAV_MAX), more: all.length > STARRED_NAV_MAX }
}

/** Whether the Dashboards screen's address asks for the starred ones only (?starred=1, the "All starred" line). */
export function startsStarredOnly(search: string): boolean {
  return new URLSearchParams(search).get('starred') === '1'
}
