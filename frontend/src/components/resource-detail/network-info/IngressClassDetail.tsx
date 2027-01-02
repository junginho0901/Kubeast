import { useQuery } from '@tanstack/react-query'
import { usePermission } from '@/hooks/usePermission'
import { api } from '@/services/api'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { openOnPress } from '@/components/openOnPress'
import { EventsSection, InfoSection, InfoRow, KeyValueTags, Th, Tx, SectionEmpty } from '../DetailCommon'
import { fmtRel, fmtTs } from '../detailFormat'
import { usePagination } from '../usePagination'
import { useDrawerFollowsEvents } from '../useDrawerFollowsEvents'
import { DescribeFailure, DescribeStale } from '../DescribeFailure'
import { PodsReadNote } from '../PodsReadNote'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { ValueChip } from '@/components/ui/ValueChip'

interface Props {
  name: string
  rawJson?: Record<string, unknown>
}

export default function IngressClassDetail({ name, rawJson }: Props) {
  const limited = !!usePermission().clusterNamespaces?.length // the lists here then hold those namespaces only
  const { open: openDetail } = useResourceDetail()
  // every Ingress of the class (the server cut at 50 before), paged here
  const { data: usedByIngresses, error: usedByError } = useQuery({
    queryKey: ['ingressclass-used-by', name],
    queryFn: () => api.listIngressesByClass(name),
    enabled: !!name,
    staleTime: 10_000,
  })
  // the events kubectl describe lists about the class
  const { data: describe, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['ingressclass-describe', name],
    queryFn: () => api.describeIngressClass(name),
    enabled: !!name,
    retry: false,
  })
  useDrawerFollowsEvents({ describeKey: ['ingressclass-describe', name], answer: describe, kind: 'IngressClass', name })
  const usedList = Array.isArray(usedByIngresses) ? usedByIngresses : []
  const { items: pagedUsedList, nav: usedListNav } = usePagination(usedList, 10)

  const meta = (rawJson?.metadata ?? {}) as Record<string, unknown>
  const spec = (rawJson?.spec ?? {}) as Record<string, unknown>
  const labels = (meta.labels ?? {}) as Record<string, string>
  const annotations = (meta.annotations ?? {}) as Record<string, string>
  const finalizers = (meta.finalizers ?? rawJson?.finalizers ?? []) as string[]
  const isDefault = rawJson?.is_default != null
    ? Boolean(rawJson?.is_default)
    : annotations?.['ingressclass.kubernetes.io/is-default-class'] === 'true'
  const params = (spec.parameters ?? rawJson?.parameters ?? null) as Record<string, unknown> | null
  const paramsText = params
    ? [
        params.kind ? String(params.kind) : null,
        (params.apiGroup ?? params.api_group) ? `.${String(params.apiGroup ?? params.api_group)}` : null,
        params.name ? `/${String(params.name)}` : null,
        params.scope ? ` (${String(params.scope)})` : null,
        params.namespace ? ` ns=${String(params.namespace)}` : null,
      ].filter(Boolean).join('')
    : '-'

  return (
    <>
      <InfoSection title="IngressClass info">
        <DescribeFailure error={describe ? null : describeError} showingRow className="mb-2" />
        <DescribeStale error={describeError} readAt={dataUpdatedAt} />
        <div className="space-y-2">
          <InfoRow label="Name" value={name} />
          <InfoRow label="Controller" value={String(spec.controller ?? rawJson?.controller ?? '-')} />
          <InfoRow label="Default" value={isDefault ? 'Yes' : 'No'} />
          <InfoRow label="Parameters" value={paramsText || '-'} />
          <InfoRow label="Created" value={meta.creationTimestamp ? `${fmtTs(meta.creationTimestamp as string)} (${fmtRel(meta.creationTimestamp as string)})` : '-'} />
        </div>
      </InfoSection>

      <InfoSection title={!Array.isArray(usedByIngresses) ? 'Used by Ingresses' : 'Used by Ingresses ({{n}})'} titleValues={{ n: usedList.length }}>
        <PodsReadNote pods={{ unread: !Array.isArray(usedByIngresses), error: usedByError }} list="Used by Ingresses" />
        {!Array.isArray(usedByIngresses) ? null : usedList.length === 0 ? (
          <SectionEmpty>{limited ? <Tx>No Ingress in the namespaces you see uses this IngressClass.</Tx> : <Tx>No Ingress in the cluster uses this IngressClass.</Tx>}</SectionEmpty>
        ) : (
          <div className="overflow-x-auto">
            <Table size="dense">
              <TableHead>
                <tr>
                  <Th className="text-left py-1">Namespace</Th>
                  <Th className="text-left py-1">Ingress</Th>
                  <Th className="text-left py-1">Age</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedUsedList.map((ing) => (
                  <tr
                    key={`${ing.namespace}/${ing.name}`}
                    className="text-fg-neutral hover:bg-bg-layer-default/40 cursor-pointer"
                    {...openOnPress(() => openDetail({ kind: 'Ingress', name: ing.name, namespace: ing.namespace }))}
                  >
                    <td className="py-1 pr-2 font-mono">{ing.namespace}</td>
                    <td className="py-1 pr-2 font-mono">{ing.name}</td>
                    <td className="py-1 pr-2 text-fg-neutral-muted">{ing.created_at ? fmtRel(ing.created_at) : '-'}</td>
                  </tr>
                ))}
              </TableBody>
            </Table>
            {usedListNav}
          </div>
        )}
      </InfoSection>

      {finalizers.length > 0 && (
        <InfoSection title="Finalizers">
          <div className="flex flex-wrap gap-1.5">
            {finalizers.map((f, i) => (
              <ValueChip key={`${f}-${i}`} data-detail-chip="" className="break-all">{f}</ValueChip>
            ))}
          </div>
        </InfoSection>
      )}

      {Object.keys(labels).length > 0 && <InfoSection title="Labels"><KeyValueTags data={labels} /></InfoSection>}
      {Object.keys(annotations).length > 0 && <InfoSection title="Annotations"><KeyValueTags data={annotations} /></InfoSection>}
      <EventsSection events={describe?.events} error={describe?.events_error} loading={isLoading} />
    </>
  )
}
