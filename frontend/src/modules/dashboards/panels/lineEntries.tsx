import type { TFunction } from 'i18next'
import { Box, ExternalLink, Waypoints } from '@/components/ui/icons'

import type { LineLinkTargets } from './lineLinks'
import type { MenuEntry } from './valueItems'

export interface LineActions {
  trace: (search: string) => void
  pod: (namespace: string, pod: string) => void
}

/** A line's menu entries: its trace (①) and its Pod's drawer (②), each only where the line has what it needs. */
export function lineEntries(target: LineLinkTargets, act: LineActions, t: TFunction): MenuEntry[] {
  const { trace, pod } = target
  const out: MenuEntry[] = []
  if (trace?.search !== undefined) {
    const search = trace.search
    out.push({ key: 'trace', testId: 'logs-panel-trace', ariaLabel: t('dashboards.links.lineTraceTitle', { traceId: trace.id }), onSelect: () => act.trace(search),
      label: <><Waypoints aria-hidden className="h-3 w-3 shrink-0" />{t('dashboards.links.lineTrace')}</> })
  }
  if (trace?.href) {
    out.push({ key: 'trace-out', testId: 'logs-panel-trace-out', ariaLabel: t('dashboards.links.lineTraceOut', { traceId: trace.id }), href: trace.href, newTab: true,
      label: <><ExternalLink aria-hidden className="h-3 w-3 shrink-0" />{t('dashboards.links.lineTrace')}</> })
  }
  if (pod) {
    out.push({ key: 'pod', testId: 'logs-panel-pod', ariaLabel: t('dashboards.links.linePodTitle', { namespace: pod.namespace, pod: pod.pod }), onSelect: () => act.pod(pod.namespace, pod.pod),
      label: <><Box aria-hidden className="h-3 w-3 shrink-0" />{t('dashboards.links.linePod')}</> })
  }
  return out
}
