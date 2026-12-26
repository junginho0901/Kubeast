import type { HelmReleaseSummary } from '@/services/api'
import { formatTime } from '@/utils/time'
import type { Tone } from '@/components/ui/badgeTone'

export type SortKey =
  | null
  | 'name'
  | 'namespace'
  | 'revision'
  | 'status'
  | 'chart'
  | 'chartVersion'
  | 'appVersion'
  | 'updated'

export type SortDir = 'asc' | 'desc'

export type SummaryCard = [label: string, value: number | string, tone?: Tone]

// Empty state buttons point at Helm's public docs. The "install guide"
// link targets the subchapter most useful to a first-time user
// ("Installing Apps with Helm") rather than the manpage index.
export const HELM_DOCS_URL = 'https://helm.sh/docs/'
export const HELM_INSTALL_GUIDE_URL = 'https://helm.sh/docs/intro/using_helm/'

export function formatUpdated(iso: string): string {
  return formatTime(iso)
}

export function statusBadgeTone(status: string): Tone {
  const s = status.toLowerCase()
  if (s === 'deployed') return 'positive'
  if (s === 'failed') return 'critical'
  if (s.startsWith('pending')) return 'warning'
  return 'neutral'
}

export function sortReleases(
  list: HelmReleaseSummary[],
  sortKey: SortKey,
  sortDir: SortDir,
): HelmReleaseSummary[] {
  if (!sortKey) return list
  const out = [...list]
  const getValue = (r: HelmReleaseSummary): string | number => {
    switch (sortKey) {
      case 'name':
        return r.name
      case 'namespace':
        return r.namespace
      case 'revision':
        return r.revision
      case 'status':
        return r.status
      case 'chart':
        return r.chart
      case 'chartVersion':
        return r.chartVersion
      case 'appVersion':
        return r.appVersion
      case 'updated':
        return r.updated ? new Date(r.updated).getTime() : 0
      default:
        return ''
    }
  }
  out.sort((a, b) => {
    const av = getValue(a)
    const bv = getValue(b)
    if (typeof av === 'number' && typeof bv === 'number') {
      return sortDir === 'asc' ? av - bv : bv - av
    }
    const as = String(av)
    const bs = String(bv)
    // by number inside a version, so 0.10.0 comes after 0.9.1
    const options = sortKey === 'chartVersion' || sortKey === 'appVersion' ? { numeric: true } : undefined
    return sortDir === 'asc' ? as.localeCompare(bs, undefined, options) : bs.localeCompare(as, undefined, options)
  })
  return out
}
