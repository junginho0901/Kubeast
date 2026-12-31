// What a panel's and a dashboard's links are read from (their components are in panelLinks.tsx and DashboardLinks.tsx).
import type { Link, Panel } from './model'

/** Grafana's link icons the console draws. */
export const LINK_ICONS = ['dashboard', 'question', 'info', 'bolt', 'doc', 'cloud'] as const

export function panelLinksOf(panel: Panel | undefined): (Link & { includeVars?: boolean; keepTime?: boolean })[] {
  const raw = (panel?.ext ?? {}).links
  if (!Array.isArray(raw)) return []
  return raw.flatMap((l) => {
    const o = (l ?? {}) as { title?: unknown; url?: unknown; targetBlank?: unknown; keepTime?: unknown; includeVars?: unknown }
    return typeof o.url === 'string' && o.url !== ''
      ? [{ url: o.url, ...(typeof o.title === 'string' ? { title: o.title } : {}), ...(o.targetBlank === true ? { newTab: true } : {}), ...(o.keepTime === true ? { keepTime: true } : {}), ...(o.includeVars === true ? { includeVars: true } : {}) }]
      : []
  })
}

/** A link's icon and description as an import keeps them in the dashboard's ext, by the link's place in its list. */
export function linkLooksOf(ext: Record<string, unknown> | undefined, links: number): { icon?: string; tooltip?: string }[] {
  return Array.from({ length: links }, (_, i) => {
    const icon = ext?.[`links[${i}].icon`]
    const tooltip = ext?.[`links[${i}].tooltip`]
    return { ...(typeof icon === 'string' && (LINK_ICONS as readonly string[]).includes(icon) ? { icon } : {}), ...(typeof tooltip === 'string' && tooltip !== '' ? { tooltip } : {}) }
  })
}
