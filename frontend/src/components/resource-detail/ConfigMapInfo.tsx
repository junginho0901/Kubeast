import { useState, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api } from '@/services/api'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { openOnPress } from '@/components/openOnPress'
import { podTableStatus, podStatusTone } from '@/pages/workloads/pods/podHelpers'
import { InfoSection, InfoRow, KeyValueTags, EventsSection, StatusBadge, Th, Tx, SectionLoading, SectionEmpty } from './DetailCommon'
import { fmtRel, fmtTs } from './detailFormat'
import { useDetailLabel } from './useDetailLabel'
import { useNamespacePodTable } from './useNamespacePodTable'
import { podsCount } from './useServerPods'
import { PodsReadNote } from './PodsReadNote'
import { useDrawerFollowsEvents } from './useDrawerFollowsEvents'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { DescribeFailure, DescribeStale } from './DescribeFailure'
import { Table, TableHead, TableBody } from '@/components/ui/Table'
import { ValueChip } from '@/components/ui/ValueChip'
import { ActionButton } from '@/components/ui/ActionButton'
import { TextField } from '@/components/ui/TextField'
import { ListItem } from '@/components/ui/ListItem'

interface Props {
  name: string
  namespace: string
  rawJson?: Record<string, unknown>
}

export default function ConfigMapInfo({ name, namespace, rawJson }: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string) => t(key, { defaultValue: fallback })
  const dl = useDetailLabel()
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set())
  const { open: openDetail } = useResourceDetail()

  const { data: describe, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['configmap-describe', namespace, name],
    queryFn: () => api.describeConfigMap(namespace, name),
    enabled: !!namespace && !!name,
    retry: false,
  })
  useDrawerFollowsEvents({ describeKey: ['configmap-describe', namespace, name], answer: describe, kind: 'ConfigMap', namespace, name })

  useResourceDetailOverlay({ kind: 'ConfigMap', name, namespace, describe })

  const podsEnabled = !!namespace && !!name
  const usingPods = useNamespacePodTable({
    enabled: podsEnabled,
    namespace,
    filter: { config_map: name },
    queryKey: ['cm-used-by-pods', namespace, name],
    keeps: (p) => (Array.isArray(p?.config_map_refs) ? p.config_map_refs : []).includes(name),
  })

  const meta = (rawJson?.metadata ?? {}) as Record<string, unknown>
  const labels = (describe?.labels as Record<string, string> | undefined) ?? (meta.labels as Record<string, string> | undefined) ?? {}
  const annotations = (describe?.annotations as Record<string, string> | undefined) ?? (meta.annotations as Record<string, string> | undefined) ?? {}
  const createdAt = (describe?.created_at as string | undefined) ?? (meta.creationTimestamp as string | undefined)
  const dataEntries = (describe?.data as Record<string, string> | undefined) ?? {}
  const dataKeys = Array.isArray(describe?.data_keys) ? describe.data_keys : Object.keys(dataEntries)
  const binaryKeys = Array.isArray(describe?.binary_keys) ? describe.binary_keys : []
  // keys whose values came with parts hidden: the length of what came is not the value's
  const hiddenKeys: string[] = Array.isArray(describe?.hidden_keys) ? describe.hidden_keys : []

  const [dataSearch, setDataSearch] = useState('')
  const [dataPage, setDataPage] = useState(1)
  const DATA_PER_PAGE = 10

  const filteredDataKeys = useMemo(() => {
    if (!dataSearch.trim()) return dataKeys as string[]
    const q = dataSearch.toLowerCase()
    return (dataKeys as string[]).filter((k: string) => k.toLowerCase().includes(q))
  }, [dataKeys, dataSearch])

  const pagedDataKeys = useMemo(() => {
    const start = (dataPage - 1) * DATA_PER_PAGE
    return filteredDataKeys.slice(start, start + DATA_PER_PAGE)
  }, [filteredDataKeys, dataPage])

  const dataTotalPages = Math.max(1, Math.ceil(filteredDataKeys.length / DATA_PER_PAGE))

  const toggleKey = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  if (isLoading) return <SectionLoading label={tr('common.loading', 'Loading…')} />
  // nothing below was read: the bindings, keys and versions come from the describe answer only
  if (describeError && !describe) return <DescribeFailure error={describeError} className="py-4" />

  return (
    <div className="space-y-4">
      <DescribeStale error={describeError} readAt={dataUpdatedAt} />
      {hiddenKeys.length > 0 && (
        <p className="text-xs text-fg-neutral-muted" data-testid="configmap-hidden-note">{t('configMapInfo.hiddenNote')}</p>
      )}
      <InfoSection title="Basic info">
        <div className="space-y-2">
          <InfoRow label="Kind" value="ConfigMap" />
          <InfoRow label="Name" value={name} />
          <InfoRow label="Namespace" value={namespace} />
          <InfoRow label="Created" value={createdAt ? `${fmtTs(createdAt)} (${fmtRel(createdAt)})` : '-'} />
          {describe?.uid && <InfoRow label="UID" value={<span className="font-mono text-xs break-all">{describe.uid}</span>} />}
          {describe?.resource_version && <InfoRow label="Resource version" value={<span className="font-mono text-xs">{describe.resource_version}</span>} />}
          <InfoRow label="Data keys" value={String(dataKeys.length)} />
          {binaryKeys.length > 0 && <InfoRow label="Binary keys" value={String(describe?.binary_count ?? binaryKeys.length)} />}
          {(describe as any)?.immutable !== undefined && <InfoRow label="Immutable" value={(describe as any).immutable ? 'Yes' : 'No'} />}
        </div>
      </InfoSection>

      <InfoSection title="Data ({{n}}{{total}})" titleValues={{ n: filteredDataKeys.length, total: dataSearch ? ` / ${dataKeys.length}` : '' }}>
        {dataKeys.length > DATA_PER_PAGE && (
          <div className="mb-2">
            <TextField
              placeholder={dl('Search keys...')}
              value={dataSearch}
              onChange={(e) => { setDataSearch(e.target.value); setDataPage(1) }}
              size="small"
              className="w-full"
            />
          </div>
        )}

        {pagedDataKeys.length > 0 ? (
          <div className="space-y-1.5">
            {pagedDataKeys.map((key: string) => {
              const value = dataEntries[key]
              const isExpanded = expandedKeys.has(key)
              const isLong = value && value.length > 200

              return (
                <div key={key} data-detail-card="" className="border-b border-stroke-neutral-muted last:border-b-0">
                  <ListItem
                    onPress={() => toggleKey(key)}
                    className="px-3 py-2"
                    suffix={<span className="text-xs text-fg-neutral-subtle">{hiddenKeys.includes(key) ? t('configMapInfo.partlyHidden') : value ? dl('{{n}} chars', { n: value.length }) : dl('empty')}</span>}
                  >
                    <span className="font-mono text-xs text-fg-neutral break-all">{key}</span>
                  </ListItem>
                  {isExpanded && (
                    <div className="px-3 pb-2 border-t border-stroke-neutral-muted">
                      <pre className={`text-xs text-fg-neutral whitespace-pre-wrap wrap-break-word mt-1.5 ${isLong ? 'max-h-[300px] overflow-y-auto' : ''}`}>
                        {value || <span className="text-fg-neutral-muted italic"><Tx>(empty)</Tx></span>}
                      </pre>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ) : (
          <SectionEmpty>{dataSearch ? t('common.noSearchResults', { defaultValue: 'No results found.' }) : <Tx>No data entries.</Tx>}</SectionEmpty>
        )}

        {filteredDataKeys.length > DATA_PER_PAGE && (
          <div className="flex items-center justify-between mt-2">
            <span className="text-xs text-fg-neutral-subtle">{dataPage} / {dataTotalPages}</span>
            <div className="flex gap-1">
              <ActionButton size="tiny" onClick={() => setDataPage((p) => Math.max(1, p - 1))} disabled={dataPage <= 1}><Tx>Prev</Tx></ActionButton>
              <ActionButton size="tiny" onClick={() => setDataPage((p) => Math.min(dataTotalPages, p + 1))} disabled={dataPage >= dataTotalPages}><Tx>Next</Tx></ActionButton>
            </div>
          </div>
        )}
      </InfoSection>

      {binaryKeys.length > 0 && (
        <InfoSection title="Binary data keys ({{n}})" titleValues={{ n: binaryKeys.length }}>
          <div className="flex flex-wrap gap-1">
            {binaryKeys.map((key: string) => (
              <ValueChip mono key={key} data-detail-chip="">
                {key}
              </ValueChip>
            ))}
          </div>
        </InfoSection>
      )}

      {podsEnabled && (
        <InfoSection title="Used by Pods ({{n}})" titleValues={{ n: podsCount(usingPods) }}>
          {usingPods.note}
          <PodsReadNote pods={usingPods} />
          {usingPods.unread ? null : usingPods.total === 0 ? (
            <SectionEmpty><Tx>No pod in this namespace references this ConfigMap.</Tx></SectionEmpty>
          ) : (
            <div className="overflow-x-auto">
              <Table size="dense">
                <TableHead>
                  <tr>
                    <Th className="text-left py-1">Pod</Th>
                    <Th className="text-left py-1">Status</Th>
                    <Th className="text-left py-1">Ready</Th>
                    <Th className="text-left py-1">Node</Th>
                    <Th className="text-left py-1">Age</Th>
                  </tr>
                </TableHead>
                <TableBody>
                  {usingPods.items.map((p) => (
                    <tr
                      key={`${p.namespace}/${p.name}`}
                      className="text-fg-neutral hover:bg-bg-layer-default/40 cursor-pointer"
                      {...openOnPress(() => openDetail({ kind: 'Pod', name: p.name, namespace: p.namespace }))}
                    >
                      <td className="py-1 pr-2 font-mono">{p.name}</td>
                      <td className="py-1 pr-2"><StatusBadge status={podTableStatus(p)} tone={podStatusTone(p)} /></td>
                      <td className="py-1 pr-2">{p.ready ?? '-'}</td>
                      <td className="py-1 pr-2 truncate max-w-[160px]">{p.node_name || '-'}</td>
                      <td className="py-1 pr-2 text-fg-neutral-muted">{fmtRel(p.created_at)}</td>
                    </tr>
                  ))}
                </TableBody>
              </Table>
              {usingPods.nav}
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

      <EventsSection events={describe?.events} error={describe?.events_error} loading={isLoading} />
    </div>
  )
}
