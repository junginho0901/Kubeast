import { useQuery } from '@tanstack/react-query'
import { api } from '@/services/api'
import { retryUnlessRefused } from '@/services/queryDefaults'
import { InfoSection, InfoRow, SummaryBadge, KeyValueTags, EventsSection, Th, Tx, SummaryRow, SectionLoading, SectionEmpty } from './DetailCommon'
import { fmtRel } from './detailFormat'
import { useDrawerFollowsObject } from './useDrawerFollowsObject'
import { useDrawerFollowsEvents } from './useDrawerFollowsEvents'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { quotaPercent } from '@/utils/resourceQuantity'
import { DescribeFailure, DescribeStale } from './DescribeFailure'
import { Table, TableHead, TableBody } from '@/components/ui/Table'
import { Badge } from '@/components/ui/Badge'
import { ValueChip } from '@/components/ui/ValueChip'
import type { Tone } from '@/components/ui/badgeTone'

interface Props {
  name: string
  namespace: string
  rawJson?: Record<string, unknown>
}

export default function ResourceQuotaInfo({ name, namespace }: Props) {
  const { data: desc, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['resourcequota-describe', namespace, name],
    queryFn: () => api.describeResourceQuota(namespace, name),
    staleTime: 10_000,
    retry: retryUnlessRefused(1),
  })
  useDrawerFollowsObject({
    enabled: !!namespace && !!name,
    describeKey: ['resourcequota-describe', namespace, name],
    path: `/api/v1/namespaces/${namespace}/resourcequotas`,
    name,
  })
  useDrawerFollowsEvents({ describeKey: ['resourcequota-describe', namespace, name], answer: desc, kind: 'ResourceQuota', namespace, name })

  useResourceDetailOverlay({ kind: 'ResourceQuota', name, namespace, describe: desc })

  if (isLoading) {
    return <SectionLoading />
  }

  if (!desc) {
    // a read that failed is not an object with no data
    if (describeError) return <DescribeFailure error={describeError} className="py-4" />
    return <SectionEmpty><Tx>No data</Tx></SectionEmpty>
  }

  const statusHard: Record<string, string> = desc.status_hard || {}
  const statusUsed: Record<string, string> = desc.status_used || {}
  const scopes: string[] = desc.scopes || []
  const scopeSelector: any[] = desc.scope_selector || []
  const resourceKeys = Object.keys(statusHard)

  return (
    <div className="space-y-4">
      <DescribeStale error={describeError} readAt={dataUpdatedAt} />
      {/* Summary Badges */}
      <SummaryRow>
        <SummaryBadge label="Resources" value={resourceKeys.length} color={resourceKeys.length > 0 ? 'green' : 'default'} />
        {scopes.length > 0 && (
          <SummaryBadge label="Scopes" value={scopes.length} color="default" />
        )}
      </SummaryRow>

      {/* Summary */}
      <InfoSection title="Summary">
        <div className="space-y-2">
          <InfoRow label="Name" value={name} />
          <InfoRow label="Namespace" value={namespace} />
          <InfoRow label="UID" value={desc.uid || '-'} />
          <InfoRow label="Created" value={fmtRel(desc.created_at)} />
        </div>
      </InfoSection>

      {/* Resource Usage */}
      <InfoSection title="Resource usage">
        {resourceKeys.length === 0 ? (
          <SectionEmpty />
        ) : (
          <div className="overflow-x-auto">
            <Table size="dense" fixed className="min-w-[480px]">
              <TableHead>
                <tr>
                  <Th className="text-left py-2 w-[35%]">Resource</Th>
                  <Th className="text-left py-2 w-[20%]">Used</Th>
                  <Th className="text-left py-2 w-[20%]">Hard</Th>
                  <Th className="text-left py-2 w-[25%]">Usage %</Th>
                </tr>
              </TableHead>
              <TableBody>
                {resourceKeys.map((key) => {
                  const used = statusUsed[key]
                  const hard = statusHard[key]
                  const pct = quotaPercent(used, hard)
                  const tone: Tone = pct == null ? 'neutral' : pct > 90 ? 'critical' : pct > 70 ? 'warning' : 'positive'
                  return (
                    <tr key={key} className="text-fg-neutral">
                      <td className="py-2 pr-2 font-medium break-all whitespace-normal align-top">{key}</td>
                      <td className="py-2 pr-2 align-top">{used ?? '-'}</td>
                      <td className="py-2 pr-2 align-top">{hard ?? '-'}</td>
                      <td className="py-2 pr-2 align-top">
                        {pct == null ? <span className="text-fg-neutral-subtle">-</span> : <Badge tone={tone}>{pct}%</Badge>}
                      </td>
                    </tr>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </InfoSection>

      {/* Scopes */}
      {scopes.length > 0 && (
        <InfoSection title="Scopes">
          <div className="flex flex-wrap gap-2 text-xs text-fg-neutral">
            {scopes.map((scope, idx) => (
              <ValueChip key={`${scope}-${idx}`} data-detail-tag="" className="break-all items-center">
                {scope}
              </ValueChip>
            ))}
          </div>
        </InfoSection>
      )}

      {/* Scope Selector */}
      {scopeSelector.length > 0 && (
        <InfoSection title="Scope selector">
          <div className="space-y-2">
            {scopeSelector.map((expr: any, idx: number) => (
              <div key={idx} data-detail-card="" className="text-xs text-fg-neutral border-t border-stroke-neutral-muted py-2">
                <InfoRow label="Scope name" value={expr.scope_name || expr.scopeName || '-'} />
                <InfoRow label="Operator" value={expr.operator || '-'} />
                {(expr.values || []).length > 0 && (
                  <InfoRow label="Values" value={(expr.values as string[]).join(', ')} />
                )}
              </div>
            ))}
          </div>
        </InfoSection>
      )}

      {/* Events */}
      <EventsSection events={desc.events} error={desc.events_error} />

      {/* Labels & Annotations */}
      <InfoSection title="Labels">
        <KeyValueTags data={desc.labels} />
      </InfoSection>

      <InfoSection title="Annotations">
        <KeyValueTags data={desc.annotations} />
      </InfoSection>
    </div>
  )
}
