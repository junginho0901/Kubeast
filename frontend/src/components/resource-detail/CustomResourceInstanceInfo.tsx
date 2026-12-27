import { isClusterGone } from '@/utils/clusterGone'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { usePermission } from '@/hooks/usePermission'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight } from '@/components/ui/icons'
import { api, isForbiddenError } from '@/services/api'
import { InfoSection, InfoRow, KeyValueTags, ConditionsTable, EventsSection, Th, Tx, ObjectUnreadable, SectionLoading } from './DetailCommon'
import { podsCount } from './useServerPods'
import { PodsReadNote } from './PodsReadNote'
import { fmtRel, fmtTs } from './detailFormat'
import { usePagination } from './usePagination'
import { formatAge, formatTime } from '@/utils/time'
import { printerCellText, type PrinterCell } from '@/pages/custom-resources/printerCells'
import { otherFields } from './crDetail'

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { openOnPress } from '@/components/openOnPress'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { LIVE_ROWS_MAX, useWatchChanges } from '@/services/useWatchChanges'
import { useDrawerFollowsEvents } from './useDrawerFollowsEvents'
import { DescribeFailure, DescribeStale } from './DescribeFailure'
import { Table, TableHead, TableBody } from '@/components/ui/Table'
import { ValueChip } from '@/components/ui/ValueChip'
import { ListItem } from '@/components/ui/ListItem'

interface Props {
  name: string
  namespace?: string
  rawJson?: Record<string, unknown>
}

/** Collapsible JSON block for large objects */
function CollapsibleJson({ label, data }: { label: string; data: unknown }) {
  const [open, setOpen] = useState(false)
  const json = JSON.stringify(data, null, 2)
  const lineCount = json.split('\n').length
  const preview = lineCount > 3
    ? json.split('\n').slice(0, 3).join('\n') + '\n  ...'
    : json

  return (
    <div data-detail-card="" data-json-box="" className="rounded-lg bg-bg-layer-default">
      <ListItem
        onPress={() => setOpen(!open)}
        className="px-3 py-2 text-xs"
        suffix={<span className="inline-flex items-center gap-1 text-fg-neutral-subtle text-xs">{open ? <ChevronDown className="w-3 h-3" aria-hidden /> : <ChevronRight className="w-3 h-3" aria-hidden />}<Tx>{open ? 'collapse' : 'expand'}</Tx></span>}
      >
        <span className="text-fg-neutral-muted font-medium">{label} <span className="text-fg-neutral-muted ml-1"><Tx text="({{n}} keys)" values={{ n: typeof data === 'object' && data ? Object.keys(data as object).length : 0 }} /></span></span>
      </ListItem>
      <div className="px-3 pb-2">
        <pre className="text-xs font-mono text-fg-neutral whitespace-pre-wrap break-all max-h-[400px] overflow-y-auto">
          {open ? json : preview}
        </pre>
      </div>
    </div>
  )
}

function renderValue(value: unknown, depth = 0): React.ReactNode {
  if (value === null || value === undefined) return <span className="text-fg-neutral-subtle">-</span>
  if (typeof value === 'boolean') return <span className="font-mono text-xs">{value.toString()}</span>
  if (typeof value === 'number') return <span className="font-mono text-xs">{value}</span>
  if (typeof value === 'string') {
    // an RFC 3339 time (lastSyncTime …) reads like every other time on screen, the value as written on hover
    if (RFC3339.test(value) && formatTime(value) !== '-') {
      return <span className="font-mono text-xs" title={value}>{`${formatTime(value)} (${formatAge(value)})`}</span>
    }
    if (value.length > 200) {
      return <span className="font-mono text-xs break-all whitespace-pre-wrap">{value}</span>
    }
    return <span className="font-mono text-xs wrap-break-word">{value}</span>
  }

  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="text-fg-neutral-subtle">[]</span>
    if (value.every(v => typeof v === 'string' || typeof v === 'number')) {
      return (
        <div className="inline-flex flex-wrap gap-1">
          {value.map((v, i) => (
            <ValueChip mono key={i} data-detail-chip="" className="break-all">
              {String(v)}
            </ValueChip>
          ))}
        </div>
      )
    }
    // Large array → collapsible JSON
    if (value.length > 5) {
      return <CollapsibleJson label={`Array[${value.length}]`} data={value} />
    }
    return (
      <div className="space-y-1.5 mt-1">
        {value.map((item, i) => (
          <div key={i} data-detail-card="" className="border-b border-stroke-neutral-muted last:border-b-0 py-2">
            {renderValue(item, depth + 1)}
          </div>
        ))}
      </div>
    )
  }

  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    if (entries.length === 0) return <span className="text-fg-neutral-subtle">{'{}'}</span>

    // Large objects or nested depth → full-width collapsible JSON block
    if (entries.length > 6 || depth >= 2) {
      return <CollapsibleJson label={`Object`} data={value} />
    }

    // Small objects at shallow depth → inline key-value rows (full-width, no nested grid)
    return (
      <div className="space-y-1 mt-1">
        {entries.map(([k, v]) => (
          <div key={k} className="text-xs">
            <span className="text-fg-neutral-subtle mr-2">{k}:</span>
            <span className="text-fg-neutral font-mono">{renderValue(v, depth + 1)}</span>
          </div>
        ))}
      </div>
    )
  }

  return <span className="font-mono text-xs">{String(value)}</span>
}

export default function CustomResourceInstanceInfo({ name, namespace, rawJson }: Props) {
  const limited = !!usePermission().clusterNamespaces?.length // the lists here then hold those namespaces only
  const { t } = useTranslation()
  const tr = (key: string, fallback: string) => t(key, { defaultValue: fallback })
  const { open: openDetail } = useResourceDetail()

  const group = (rawJson?.group as string) || ''
  const version = (rawJson?.version as string) || ''
  const crdName = (rawJson?.crd_name as string) || ''
  const plural = crdName ? crdName.split('.')[0] : ''

  const { data: describe, isLoading, error, dataUpdatedAt } = useQuery({
    queryKey: ['cr-instance-describe', group, version, plural, namespace || '-', name],
    queryFn: () => api.describeCustomResourceInstance(group, version, plural, namespace || '-', name),
    enabled: !!name && !!group && !!version && !!plural,
    retry: false,
  })
  // The answer holds the columns the API server prints, which no frame does.
  useWatchChanges({
    enabled: !!describe,
    paths: [namespace ? `/apis/${group}/${version}/namespaces/${namespace}/${plural}` : `/apis/${group}/${version}/${plural}`],
    fieldSelector: `metadata.name=${name}`,
    read: [['cr-instance-describe', group, version, plural, namespace || '-', name]],
    clusterWide: !namespace,
  })

  const crKind = (describe?.kind as string | undefined) || (rawJson?.kind as string | undefined) || 'CustomResource'
  // the answer read the events by the object's own kind (k8s-service DescribeCustomResourceInstance)
  useDrawerFollowsEvents({
    describeKey: ['cr-instance-describe', group, version, plural, namespace || '-', name],
    answer: describe,
    kind: (describe?.kind as string | undefined) ?? '',
    namespace,
    name,
  })
  useResourceDetailOverlay({ kind: crKind, name, namespace, describe, apiVersion: group && version ? `${group}/${version}` : undefined })

  // Peer instances — same CRD's other instances (exclude self).
  const { data: allInstances, error: peersError } = useQuery({
    queryKey: ['cri-peer', group, version, plural],
    queryFn: () => api.getCustomResourceInstances(group, version, plural),
    enabled: !!group && !!version && !!plural,
    staleTime: 30_000,
    retry: false,
  })
  // The other instances come and go as the CRD drawer's table follows them: read again when the kind changes, up to the
  // rows a table follows (the same watch as that table and the Custom Resources page's chosen kind).
  const followsPeers = Array.isArray(allInstances) && allInstances.length <= LIVE_ROWS_MAX
  useWatchChanges({
    enabled: followsPeers,
    paths: [`/apis/${group}/${version}/${plural}`],
    read: [['cri-peer', group, version, plural]],
    clusterWide: !namespace,
  })
  const peerInstances = (Array.isArray(allInstances) ? allInstances : [])
    .filter((it: any) => {
      const itName = it?.name ?? it?.metadata?.name
      const itNs = it?.namespace ?? it?.metadata?.namespace ?? ''
      return !(itName === name && itNs === (namespace ?? ''))
    })
  const { items: pagedPeerInstances, nav: peerInstancesNav } = usePagination(peerInstances, 10)

  // the CRD's printer columns as the API server printed this object for kubectl at this version — the list's row
  const printerCells = (Array.isArray(describe?.printer_cells) ? describe.printer_cells : []) as PrinterCell[]

  const labels = (describe?.labels as Record<string, string> | undefined) ?? {}
  const annotations = (describe?.annotations as Record<string, string> | undefined) ?? {}
  const createdAt = describe?.created_at as string | undefined
  const spec = describe?.spec as Record<string, unknown> | undefined
  const status = describe?.status as Record<string, unknown> | undefined
  const ownerRefs = Array.isArray(describe?.owner_references) ? describe.owner_references : []
  const finalizers = Array.isArray(describe?.finalizers) ? describe.finalizers : []
  const conditions = Array.isArray(status?.conditions) ? status.conditions : []
  const statusFields = Object.entries(status ?? {}).filter(([k]) => k !== 'conditions')
  const topFields = otherFields(describe?.fields)
  // the description of a field, from the CRD's schema, once that is read
  const crdField = (path: string) => (crdName && group && version ? { apiVersion: `${group}/${version}`, kind: crKind, path, crd: crdName } : undefined)

  if (isLoading) return <SectionLoading label={tr('common.loading', 'Loading…')} />
  // refused or gone: the drawers' notice; any other failure draws what it has, as before
  const gone = (error as { response?: { status?: number } } | null)?.response?.status === 404 && !isClusterGone(error)
  if (isForbiddenError(error) || gone) return <ObjectUnreadable kind={crKind} name={name} namespace={namespace} notFound={gone} />

  return (
    <div className="space-y-4">
      {/* any other failure: the reason; what shows is the row, and the spec, status and conditions it does not hold stay out */}
      <DescribeFailure error={describe ? null : error} showingRow />
      <DescribeStale error={error} readAt={dataUpdatedAt} />
      <InfoSection title={tr('crInstanceInfo.basicInfo', 'Basic info')}>
        <div className="space-y-2">
          <InfoRow label="Kind" value={describe?.kind || rawJson?.kind as string || '-'} />
          <InfoRow label="Name" value={name} />
          {namespace && <InfoRow label="Namespace" value={namespace} />}
          <InfoRow label="API version" value={describe?.api_version || `${group}/${version}`} />
          <InfoRow label="CRD" value={crdName || '-'} />
          <InfoRow label="Created" value={createdAt ? `${fmtTs(createdAt)} (${fmtRel(createdAt)})` : '-'} />
          {describe?.uid && <InfoRow label="UID" value={<span className="font-mono text-xs break-all">{describe.uid}</span>} />}
          {describe?.resource_version && <InfoRow label="Resource version" value={<span className="font-mono text-xs">{describe.resource_version}</span>} />}
        </div>
      </InfoSection>

      {/* Additional Printer Columns (the API server's Table of the CRD's columns) */}
      {printerCells.length > 0 && (
        <InfoSection title={tr('crInstanceInfo.printerColumns', 'Additional info')}>
          <div className="space-y-2">
            {printerCells.map((cell) => (
              <InfoRow
                key={cell.name}
                label={cell.name}
                asIs
                value={<span className="font-mono text-xs">{printerCellText(cell, tr('common.yes', 'Yes'), tr('common.no', 'No'))}</span>}
              />
            ))}
          </div>
        </InfoSection>
      )}

      {/* Spec */}
      {spec && Object.keys(spec).length > 0 && (
        <InfoSection title={tr('crInstanceInfo.spec', 'Spec')}>
          <div className="space-y-2">
            {Object.entries(spec).map(([key, value]) => (
              <InfoRow key={key} label={key} value={renderValue(value)} field={crdField(`spec.${key}`)} />
            ))}
          </div>
        </InfoSection>
      )}

      {/* Status */}
      {statusFields.length > 0 && (
        <InfoSection title={tr('crInstanceInfo.status', 'Status')}>
          <div className="space-y-2">
            {statusFields.map(([key, value]) => (
              <InfoRow key={key} label={key} value={renderValue(value)} field={crdField(`status.${key}`)} />
            ))}
          </div>
        </InfoSection>
      )}

      {/* The fields beside spec and status (a PolicyReport's results, scope, summary), as kubectl describe lists them */}
      {topFields.length > 0 && (
        <InfoSection title={tr('crInstanceInfo.otherFields', 'Other fields')}>
          <div className="space-y-2">
            {topFields.map(([key, value]) => (
              <InfoRow key={key} label={key} value={renderValue(value)} field={crdField(key)} />
            ))}
          </div>
        </InfoSection>
      )}

      {/* Conditions */}
      {conditions.length > 0 && (
        <InfoSection title={tr('crInstanceInfo.conditions', 'Conditions')}>
          <ConditionsTable conditions={conditions} />
        </InfoSection>
      )}

      {/* Owner References */}
      {ownerRefs.length > 0 && (
        <InfoSection title={tr('crInstanceInfo.ownerReferences', 'Owner references')}>
          <div className="space-y-2">
            {ownerRefs.map((ref: any, idx: number) => (
              <div key={idx} data-detail-card="" className="border-b border-stroke-neutral-muted last:border-b-0 py-3 break-words text-xs text-fg-neutral space-y-1">
                <div><span className="text-fg-neutral-subtle mr-2"><Tx>Kind:</Tx></span>{ref.kind}</div>
                <div><span className="text-fg-neutral-subtle mr-2"><Tx>Name:</Tx></span>{ref.name}</div>
              </div>
            ))}
          </div>
        </InfoSection>
      )}

      {/* Finalizers */}
      {finalizers.length > 0 && (
        <InfoSection title={tr('crInstanceInfo.finalizers', 'Finalizers')}>
          <div className="inline-flex flex-wrap gap-1">
            {finalizers.map((f: string) => (
              <ValueChip mono key={f} data-detail-chip="" className="break-all">{f}</ValueChip>
            ))}
          </div>
        </InfoSection>
      )}

      {/* Managed Fields (server-side apply) */}
      {Array.isArray(describe?.managed_fields) && describe.managed_fields.length > 0 && (
        <InfoSection title="Managed fields ({{n}})" titleValues={{ n: describe.managed_fields.length }}>
          <div className="overflow-x-auto">
            <Table size="dense">
              <TableHead>
                <tr>
                  <Th className="text-left py-1">Manager</Th>
                  <Th className="text-left py-1">Operation</Th>
                  <Th className="text-left py-1">Subresource</Th>
                  <Th className="text-left py-1">Time</Th>
                </tr>
              </TableHead>
              <TableBody>
                {(describe.managed_fields as Array<Record<string, unknown>>).map((mf, i) => (
                  <tr key={i} className="text-fg-neutral">
                    <td className="py-1 pr-2 font-mono">{String(mf?.manager || '-')}</td>
                    <td className="py-1 pr-2">{String(mf?.operation || '-')}</td>
                    <td className="py-1 pr-2">{String(mf?.subresource || '-')}</td>
                    <td className="py-1 pr-2 text-fg-neutral-muted">{mf?.time ? fmtRel(String(mf.time)) : '-'}</td>
                  </tr>
                ))}
              </TableBody>
            </Table>
          </div>
        </InfoSection>
      )}

      {/* Events */}
      <EventsSection title={tr('crInstanceInfo.events', 'Events')} events={describe?.events} error={describe?.events_error} loading={isLoading} />

      {plural && (
        <InfoSection title="Peer instances ({{n}})" titleValues={{ n: podsCount({ unread: !Array.isArray(allInstances), total: peerInstances.length }) }}>
          <PodsReadNote pods={{ unread: !Array.isArray(allInstances), error: peersError }} list="Peer instances" />
          {Array.isArray(allInstances) && !followsPeers && (
            <p className="mb-2 text-xs text-fg-neutral-muted">{t('crdInfo.notLive', { defaultValue: 'A table of more than {{max}} objects does not update live. Close and open this window to read it again.', max: LIVE_ROWS_MAX })}</p>
          )}
          {!Array.isArray(allInstances) ? null : peerInstances.length === 0 ? (
            <p className="text-xs text-fg-neutral-muted">{limited && namespace ? <Tx text="No other instance of {{kind}} in the namespaces you see." values={{ kind: crKind }} /> : <Tx text="No other instance of {{kind}} in the cluster." values={{ kind: crKind }} />}</p>
          ) : (
            <div className="overflow-x-auto">
              <Table size="dense">
                <TableHead>
                  <tr>
                    <Th className="text-left py-1">Namespace</Th>
                    <Th className="text-left py-1">Name</Th>
                    <Th className="text-left py-1">Age</Th>
                  </tr>
                </TableHead>
                <TableBody>
                  {pagedPeerInstances.map((it: any) => {
                    const itName = it?.name ?? it?.metadata?.name
                    const itNs = it?.namespace ?? it?.metadata?.namespace ?? ''
                    const itCreated = it?.created_at ?? it?.metadata?.creationTimestamp
                    return (
                      <tr
                        key={`${itNs}/${itName}`}
                        className="text-fg-neutral hover:bg-bg-layer-default/40 cursor-pointer"
                        {...openOnPress(() => openDetail({ kind: 'CustomResourceInstance', name: itName, namespace: itNs, rawJson: { ...it, kind: crKind, group, version, crd_name: crdName } as any }))}
                      >
                        <td className="py-1 pr-2 font-mono">{itNs || '-'}</td>
                        <td className="py-1 pr-2 font-mono">{itName}</td>
                        <td className="py-1 pr-2 text-fg-neutral-muted">{itCreated ? fmtRel(itCreated) : '-'}</td>
                      </tr>
                    )
                  })}
                </TableBody>
              </Table>
              {peerInstancesNav}
            </div>
          )}
        </InfoSection>
      )}

      {Object.keys(labels).length > 0 && (
        <InfoSection title="Labels">
          <KeyValueTags data={labels} />
        </InfoSection>
      )}

      {Object.keys(annotations).length > 0 && (
        <InfoSection title="Annotations">
          <KeyValueTags data={annotations} />
        </InfoSection>
      )}
    </div>
  )
}
