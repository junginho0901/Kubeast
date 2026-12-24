import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/services/api'
import { retryUnlessRefused } from '@/services/queryDefaults'
import { InfoSection, InfoRow, SummaryBadge, KeyValueTags, EventsSection, Th, Tx, SummaryRow, SectionLoading, SectionEmpty, SectionFailed } from './DetailCommon'
import { fmtRel } from './detailFormat'
import { limitRangeViolationsLayer, limitRangeViolationsSummary, violatingPodCount, violationsUnread } from './limitRangeViolations'
import { useDetailLabel } from './useDetailLabel'
import { useDrawerFollowsObject } from './useDrawerFollowsObject'
import { useDrawerFollowsEvents } from './useDrawerFollowsEvents'
import { usePagination } from './usePagination'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { openOnPress } from '@/components/openOnPress'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { DescribeFailure, DescribeStale } from './DescribeFailure'
import { Table, TableHead, TableBody } from '@/components/ui/Table'
import { Divider } from '@/components/ui/Divider'

interface Props {
  name: string
  namespace: string
  rawJson?: Record<string, unknown>
}

const typeColors: Record<string, 'green' | 'amber' | 'red' | 'default'> = {
  Container: 'default',
  Pod: 'default',
  PersistentVolumeClaim: 'default',
}

export default function LimitRangeInfo({ name, namespace }: Props) {
  const { open: openDetail } = useResourceDetail()
  const dl = useDetailLabel()
  const { data: desc, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['limitrange-describe', namespace, name],
    queryFn: () => api.describeLimitRange(namespace, name),
    staleTime: 10_000,
    retry: retryUnlessRefused(1),
  })
  useDrawerFollowsObject({
    enabled: !!namespace && !!name,
    describeKey: ['limitrange-describe', namespace, name],
    path: `/api/v1/namespaces/${namespace}/limitranges`,
    name,
    alsoRead: [['limitrange-violations', namespace, name]],
  })
  useDrawerFollowsEvents({ describeKey: ['limitrange-describe', namespace, name], answer: desc, kind: 'LimitRange', namespace, name })

  const { data: violations, error: violationsError } = useQuery({
    queryKey: ['limitrange-violations', namespace, name],
    queryFn: () => api.listPodsViolatingLimitRange(namespace, name),
    enabled: !!namespace && !!name,
    staleTime: 10_000,
    // a refusal is an answer: the window says it now, not a second later after asking again
    retry: (failures, error) => failures < 1 && (error as { response?: { status?: number } }).response?.status !== 403,
  })
  const violationList = Array.isArray(violations) ? violations : []
  const podCount = violatingPodCount(violationList)
  const { items: pagedViolations, nav: violationsNav } = usePagination(violationList, 10)

  const answered = Array.isArray(violations) ? violations : undefined
  const unread = useMemo(() => violationsUnread(violationsError), [violationsError])
  const violationsLayer = useMemo(() => limitRangeViolationsLayer(answered, unread), [answered, unread])
  useResourceDetailOverlay({
    kind: 'LimitRange',
    name,
    namespace,
    describe: desc,
    extras: violationsLayer,
    summary: limitRangeViolationsSummary(name, namespace, answered, unread),
  })

  if (isLoading) {
    return <SectionLoading />
  }

  if (!desc) {
    // a read that failed is not an object with no data
    if (describeError) return <DescribeFailure error={describeError} className="py-4" />
    return <SectionEmpty><Tx>No data</Tx></SectionEmpty>
  }

  const limits: any[] = desc.limits || []
  const uniqueTypes = [...new Set(limits.map((l: any) => l.type).filter(Boolean))]

  return (
    <div className="space-y-4">
      <DescribeStale error={describeError} readAt={dataUpdatedAt} />
      {/* Summary Badges */}
      <SummaryRow>
        <SummaryBadge label="Limit types" value={limits.length} color="default" />
        {uniqueTypes.map(t => (
          <SummaryBadge key={t} label={t} value={dl('active')} color={typeColors[t] || 'default'} />
        ))}
        <SummaryBadge
          label="Violating Pods"
          value={answered ? podCount : '-'}
          color={!answered ? 'default' : podCount === 0 ? 'green' : podCount < 5 ? 'amber' : 'red'}
        />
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

      {/* Limits */}
      <InfoSection title="Limits">
        {limits.length > 0 ? (
          <div className="space-y-3">
            {limits.map((lim: any, li: number) => (
              <div key={li} data-detail-card="">
                <Divider className="mb-3" />
                <p className="text-xs text-fg-neutral-muted mb-1"><Tx>Type</Tx>: {lim.type || '-'}</p>
                <div className="overflow-x-auto">
                  <Table size="dense" fixed className="min-w-[480px]">
                    <TableHead>
                      <tr>
                        <Th className="text-left py-1 w-[20%]">Resource</Th>
                        <Th className="text-left py-1 w-[20%]">Min</Th>
                        <Th className="text-left py-1 w-[20%]">Max</Th>
                        <Th className="text-left py-1 w-[20%]">Default</Th>
                        <Th className="text-left py-1 w-[20%]">Default request</Th>
                      </tr>
                    </TableHead>
                    <TableBody>
                      {Object.keys({ ...lim.min, ...lim.max, ...lim.default, ...lim.default_request }).map(res => (
                        <tr key={res} className="text-fg-neutral">
                          <td className="py-1 pr-2 font-mono">{res}</td>
                          <td className="py-1 pr-2">{lim.min?.[res] || '-'}</td>
                          <td className="py-1 pr-2">{lim.max?.[res] || '-'}</td>
                          <td className="py-1 pr-2">{lim.default?.[res] || '-'}</td>
                          <td className="py-1 pr-2">{lim.default_request?.[res] || '-'}</td>
                        </tr>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            ))}
          </div>
        ) : <SectionEmpty />}
      </InfoSection>

      <InfoSection title="Violating Pods ({{n}})" titleValues={{ n: answered ? podCount : '-' }}>
        {!answered && unread ? (
          <SectionFailed data-testid="limitrange-violations-unread">
            <Tx>{unread.status === 403
              ? 'You may not read the pods of this namespace, so this window cannot say which of them violate this LimitRange.'
              : 'Could not read the pods of this namespace, so this window cannot say which of them violate this LimitRange.'}</Tx>
            {unread.detail && <span className="block mt-1 text-fg-neutral-muted">{unread.detail}</span>}
          </SectionFailed>
        ) : !answered ? (
          <SectionLoading />
        ) : violationList.length === 0 ? (
          <SectionEmpty><Tx>No pod in this namespace currently violates this LimitRange.</Tx></SectionEmpty>
        ) : (
          <div className="overflow-x-auto">
            <Table size="dense">
              <TableHead>
                <tr>
                  <Th className="text-left py-1">Pod</Th>
                  <Th className="text-left py-1">Container</Th>
                  <Th className="text-left py-1">Field</Th>
                  <Th className="text-left py-1">Actual</Th>
                  <Th className="text-left py-1">Limit</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedViolations.map((v, i) => (
                  <tr
                    key={i}
                    className="text-fg-neutral hover:bg-bg-layer-default/40 cursor-pointer"
                    {...openOnPress(() => openDetail({ kind: 'Pod', name: v.pod, namespace: v.namespace }))}
                  >
                    <td className="py-1 pr-2 font-mono">{v.pod}</td>
                    <td className="py-1 pr-2 font-mono">{v.container}</td>
                    <td className="py-1 pr-2 font-mono">{v.field}</td>
                    <td className="py-1 pr-2 font-mono text-fg-warning-contrast">{v.actual}</td>
                    <td className="py-1 pr-2 font-mono">{v.limit}</td>
                  </tr>
                ))}
              </TableBody>
            </Table>
            {violationsNav}
          </div>
        )}
      </InfoSection>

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
