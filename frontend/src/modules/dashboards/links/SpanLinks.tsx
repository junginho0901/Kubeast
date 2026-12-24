import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { LinkButton } from '@/components/ui/LinkButton'
import { ActionButton } from '@/components/ui/ActionButton'
import { Activity, Box, FileText } from '@/components/ui/icons'

import { getCurrentClusterID } from '@/services/clusterRef'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import type { SpanLike } from '@/utils/signalLinks'
import '../strings'
import type { SpanLinksState } from '../traces/traceLayer'
import { SPAN_LINK_KINDS, spanLinkResult, type SpanLinkKind, type SpanLinkResult } from './spanLinkResult'

export interface SpanLinksProps {
  span: SpanLike
  // the trace the span belongs to, and the cluster it was read on (the trace view's)
  traceId: string
  cluster: string
  // told the open span and the state of its links (asking, or what a click left in place) and null when this panel
  // closes: the trace drawer passes them on to the floating chat
  onState?: (state: SpanLinksState | null) => void
}

const ICONS = { spanToLogs: FileText, spanToMetrics: Activity, spanToPod: Box } as const
const LABELS: Record<SpanLinkKind, string> = { spanToLogs: 'dashboards.links.logs', spanToMetrics: 'dashboards.links.metrics', spanToPod: 'dashboards.links.pod' }

// A span's links in the trace view's span panel (TraceWaterfall's renderSpanActions): its logs, its metrics and its
// pod's drawer. Drawing them asks nothing; a click asks the pool for that one link and goes where it points, or says in
// place why there is none, that the lines are tied by no trace ID, or which queries the span's metrics are.
export default function SpanLinks({ span, traceId, cluster, onState }: SpanLinksProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { open } = useResourceDetail()
  const [asking, setAsking] = useState<SpanLinkKind | null>(null)
  const [result, setResult] = useState<SpanLinkResult | null>(null)

  const { spanId, name, service, namespace } = span
  useEffect(() => {
    onState?.({ span: { spanId, name, service, namespace }, asking, result })
  }, [onState, spanId, name, service, namespace, asking, result])
  useEffect(() => () => onState?.(null), [onState])

  const click = async (kind: SpanLinkKind) => {
    setAsking(kind)
    setResult(null)
    const askedOn = getCurrentClusterID()
    const r = await spanLinkResult(kind, span, traceId, cluster)
    setAsking(null)
    // the screen and the drawer read the selected cluster: a switch meanwhile is not undone, nor that one's Pod of the name opened
    if ((r.state === 'go' || r.state === 'pod') && getCurrentClusterID() !== askedOn) return
    if (r.state === 'go') return navigate(r.href)
    if (r.state === 'pod') return open({ kind: 'Pod', namespace: r.namespace, name: r.pod })
    setResult(r)
  }

  return (
    <div className="flex flex-col gap-1.5" data-testid="span-links">
      <div role="group" aria-label={t('dashboards.links.group')} className="flex flex-wrap items-center gap-2">
        {SPAN_LINK_KINDS.map((kind) => {
          const Icon = ICONS[kind]
          return (
            <ActionButton size="xsmall"
              key={kind}
             
              
              data-testid={`span-link-${kind}`}
              loading={asking === kind}
              disabled={asking !== null}
              onClick={() => void click(kind)}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {asking === kind ? t('dashboards.links.asking') : t(LABELS[kind])}
            </ActionButton>
          )
        })}
      </div>
      <div role="status" aria-live="polite" className="text-xs">
        {result && <SpanLinkNote result={result} />}
      </div>
    </div>
  )
}

/** What a click that went nowhere says: why not, that the lines are approximate, or the queries of the span's metrics. */
export function SpanLinkNote({ result }: { result: SpanLinkResult }) {
  const { t } = useTranslation()
  switch (result.state) {
    case 'off':
      return <p className="text-fg-neutral-muted" data-testid="span-link-reason" data-kind={result.kind}>{t('dashboards.links.off', { reason: result.reason })}</p>
    case 'failed':
      return <p className="text-fg-critical" data-testid="span-link-reason" data-kind={result.kind}>{t('dashboards.links.failed', { reason: result.reason })}</p>
    case 'approximate':
      return (
        <p className="text-fg-warning-contrast" data-testid="span-link-approximate">
          {t('dashboards.links.approximate')}{' '}
          {result.dropped.length > 0 && <>{t('dashboards.links.dropped', { labels: result.dropped.join(', ') })}{' '}</>}
          <LinkButton to={result.href} className="underline" data-testid="span-link-open-lines">{t('dashboards.links.openLines')}</LinkButton>
        </p>
      )
    case 'menu':
      return (
        <div className="flex flex-col gap-1" data-testid="span-link-metrics-menu">
          <ul className="flex flex-wrap gap-x-3 gap-y-1">
            {result.queries.map((q) => (
              <li key={`${q.store}-${q.name}`}>
                <LinkButton to={q.href} className="underline" data-testid="span-link-metric-query" data-store={q.store}>{q.name}</LinkButton>
              </li>
            ))}
          </ul>
          {result.off.map((o) => (
            <p key={o.name} className="text-fg-neutral-muted" data-testid="span-link-metric-off">{t('dashboards.links.metricsOff', { name: o.name, reason: o.reason })}</p>
          ))}
        </div>
      )
    default:
      return null
  }
}
