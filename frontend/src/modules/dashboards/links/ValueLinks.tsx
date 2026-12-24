import { useEffect, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { LinkActionButton } from '@/components/ui/ActionButton'
import { ExternalLink } from '@/components/ui/icons'

import { linkFailure, readLineLinks, type LineLinks, type SpanLike } from '@/utils/signalLinks'
import '../strings'
import { valueLinksOf } from './valueHref'

export interface ValueLinksProps {
  span: SpanLike
  cluster: string
  // told how many links the open span has (and 0 when this panel closes): the trace drawer passes it to the floating chat
  onCount?: (count: number) => void
}

// A span's value links (spanToAddress): the addresses the installer wrote, with a span attribute's value in each. The
// rules come with the cluster's links, asked when a span is first opened and kept five minutes (the logs panels' read);
// no store is read. A link opens in a new tab and says where it sends the value. A read that failed says so.
export default function ValueLinks({ span, cluster, onCount }: ValueLinksProps) {
  const { t } = useTranslation()
  const rules = useQuery<LineLinks>({
    queryKey: ['dashboards', 'signalLinks', 'lines', cluster],
    queryFn: ({ signal }) => readLineLinks(cluster, signal),
    staleTime: 5 * 60_000,
    retry: false,
  })
  const items = useMemo(() => valueLinksOf(rules.data?.spanValues, span.attributes), [rules.data, span.attributes])
  const count = items.length
  useEffect(() => {
    onCount?.(count)
    return () => onCount?.(0)
  }, [onCount, count])
  if (rules.isError) return <span role="status" className="text-xs text-fg-critical" data-testid="span-value-links-failed">{t('dashboards.links.failed', { reason: linkFailure(rules.error) })}</span>
  if (count === 0) return null
  return (
    <div role="group" aria-label={t('dashboards.links.group')} className="flex flex-wrap items-center gap-2" data-testid="span-value-links">
      {items.map((l, i) => (
        <LinkActionButton key={`${l.title}-${i}`} size="xsmall" href={l.href} target="_blank" rel="noopener noreferrer" title={t('dashboards.links.valueHint', { host: l.host })} data-testid="span-value-link">
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          {t('dashboards.links.valueOpen', { title: l.title })}
        </LinkActionButton>
      ))}
    </div>
  )
}
