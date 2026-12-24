import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api } from '@/services/api'
import { InfoSection, InfoRow, StatusBadge, KeyValueTags, EventsSection, Th, Tx, SectionLoading, SectionEmpty } from './DetailCommon'
import { fmtRel, fmtTs } from './detailFormat'
import { useDrawerFollowsObject } from './useDrawerFollowsObject'
import { useDrawerFollowsEvents } from './useDrawerFollowsEvents'
import { useNamespacePodTable } from './useNamespacePodTable'
import { podsCount } from './useServerPods'
import { PodsReadNote } from './PodsReadNote'
import { ResourceLink } from './ResourceLink'
import { BindingSubjects } from './role-info/BindingSubjects'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { openOnPress } from '@/components/openOnPress'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { podTableStatus, podStatusTone } from '@/pages/workloads/pods/podHelpers'
import { DescribeFailure, DescribeStale } from './DescribeFailure'
import { Table, TableHead, TableBody } from '@/components/ui/Table'

interface Props {
  name: string
  namespace: string
  rawJson?: Record<string, unknown>
}

export default function RoleBindingInfo({ name, namespace, rawJson }: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string) => t(key, { defaultValue: fallback })
  const { open: openDetail } = useResourceDetail()

  const { data: describe, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['rolebinding-describe', namespace, name],
    queryFn: () => api.describeRoleBinding(namespace, name),
    enabled: !!namespace && !!name,
    retry: false,
  })
  useDrawerFollowsObject({
    enabled: !!namespace && !!name,
    describeKey: ['rolebinding-describe', namespace, name],
    path: `/apis/rbac.authorization.k8s.io/v1/namespaces/${namespace}/rolebindings`,
    name,
  })
  useDrawerFollowsEvents({ describeKey: ['rolebinding-describe', namespace, name], answer: describe, kind: 'RoleBinding', namespace, name })

  useResourceDetailOverlay({ kind: 'RoleBinding', name, namespace, describe })

  const meta = (rawJson?.metadata ?? {}) as Record<string, unknown>
  const labels = (describe?.labels as Record<string, string> | undefined) ?? (meta.labels as Record<string, string> | undefined) ?? {}
  const annotations = (describe?.annotations as Record<string, string> | undefined) ?? (meta.annotations as Record<string, string> | undefined) ?? {}
  const createdAt = (describe?.created_at as string | undefined) ?? (meta.creationTimestamp as string | undefined)
  const subjects = Array.isArray(describe?.subjects) ? describe.subjects : []

  // ServiceAccount subjects 가 가리키는 SA 의 ns 의 Pod (serviceAccountName 매칭).
  // RoleBinding 은 ns-scoped 이라 subjects.namespace 가 binding ns 와 같다고 가정.
  const saSubjectNames: string[] = subjects
    .filter((s: any) => s?.kind === 'ServiceAccount' && (s?.namespace ?? namespace) === namespace)
    .map((s: any) => s?.name)
    .filter(Boolean)
  const boundPods = useNamespacePodTable({
    enabled: !!namespace && saSubjectNames.length > 0,
    namespace,
    filter: { service_account: saSubjectNames.map((n: string) => `${namespace}/${n}`).join(',') },
    queryKey: ['rolebinding-bound-pods', namespace, name],
    keeps: (p) => saSubjectNames.includes(p?.service_account_name ?? ''),
    follows: false,
    staleTime: 30_000,
  })

  if (isLoading) return <SectionLoading label={tr('common.loading', 'Loading…')} />
  // nothing below was read: the bindings, keys and versions come from the describe answer only
  if (describeError && !describe) return <DescribeFailure error={describeError} className="py-4" />

  return (
    <div className="space-y-4">
      <DescribeStale error={describeError} readAt={dataUpdatedAt} />
      <InfoSection title="Basic info">
        <div className="space-y-2">
          <InfoRow label="Kind" value="RoleBinding" />
          <InfoRow label="Name" value={name} />
          <InfoRow label="Namespace" value={namespace} />
          <InfoRow label="Created" value={createdAt ? `${fmtTs(createdAt)} (${fmtRel(createdAt)})` : '-'} />
          {describe?.uid && <InfoRow label="UID" value={<span className="font-mono text-xs break-all">{describe.uid}</span>} />}
          {describe?.resource_version && <InfoRow label="Resource version" value={<span className="font-mono text-xs">{describe.resource_version}</span>} />}
        </div>
      </InfoSection>

      <InfoSection title="Role reference">
        <div className="space-y-2">
          <InfoRow label="Kind" value={describe?.role_ref_kind ?? '-'} />
          <InfoRow label="Name" value={describe?.role_ref_name ? <ResourceLink kind={describe?.role_ref_kind ?? 'Role'} name={describe.role_ref_name} namespace={describe?.role_ref_kind === 'ClusterRole' ? undefined : namespace} /> : '-'} />
          <InfoRow label="API group" value={describe?.role_ref_api_group ?? 'rbac.authorization.k8s.io'} />
        </div>
      </InfoSection>

      <BindingSubjects subjects={subjects} namespace={namespace} />

      {saSubjectNames.length > 0 && (
        <InfoSection title="Bound Pods via ServiceAccount subjects ({{n}})" titleValues={{ n: podsCount(boundPods) }}>
          {boundPods.note}
          <PodsReadNote pods={boundPods} list="Bound Pods" />
          {boundPods.unread ? null : boundPods.total === 0 ? (
            <SectionEmpty><Tx>No pod uses any of the bound ServiceAccounts.</Tx></SectionEmpty>
          ) : (
            <div className="overflow-x-auto">
              <Table size="dense">
                <TableHead>
                  <tr>
                    <Th className="text-left py-1">Pod</Th>
                    <Th className="text-left py-1">SA</Th>
                    <Th className="text-left py-1">Status</Th>
                    <Th className="text-left py-1">Node</Th>
                  </tr>
                </TableHead>
                <TableBody>
                  {boundPods.items.map((p) => (
                    <tr
                      key={`${p.namespace}/${p.name}`}
                      className="text-fg-neutral hover:bg-bg-layer-default/40 cursor-pointer"
                      {...openOnPress(() => openDetail({ kind: 'Pod', name: p.name, namespace: p.namespace }))}
                    >
                      <td className="py-1 pr-2 font-mono">{p.name}</td>
                      <td className="py-1 pr-2 font-mono text-fg-neutral-muted">{p.service_account_name}</td>
                      <td className="py-1 pr-2"><StatusBadge status={podTableStatus(p)} tone={podStatusTone(p)} /></td>
                      <td className="py-1 pr-2 truncate max-w-[160px]">{p.node_name || '-'}</td>
                    </tr>
                  ))}
                </TableBody>
              </Table>
              {boundPods.nav}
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
