import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api } from '@/services/api'
import { InfoSection, InfoRow, KeyValueTags, EventsSection, Th, Tx, SectionLoading, SectionEmpty } from './DetailCommon'
import { fmtRel, fmtTs } from './detailFormat'
import { usePagination } from './usePagination'
import { ResourceLink } from './ResourceLink'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { usePermission } from '@/hooks/usePermission'
import { useDrawerFollowsObject } from './useDrawerFollowsObject'
import { useDrawerFollowsEvents } from './useDrawerFollowsEvents'
import { useReverseRoleBindings } from './role-info/useReverseRoleBindings'
import { ruleApiGroupsText } from './role-info/ruleText'
import { referencedByContext, subjectsText, unreadableText } from './role-info/referencedBy'
import { DescribeFailure, DescribeStale } from './DescribeFailure'
import { Table, TableHead, TableBody } from '@/components/ui/Table'
import { ValueChip } from '@/components/ui/ValueChip'
import { Callout } from '@/components/ui/Callout'

interface Props {
  name: string
  rawJson?: Record<string, unknown>
}

export default function ClusterRoleInfo({ name, rawJson }: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string) => t(key, { defaultValue: fallback })

  const { data: describe, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['clusterrole-describe', name],
    queryFn: () => api.describeClusterRole(name),
    enabled: !!name,
    retry: false,
  })
  useDrawerFollowsObject({
    enabled: !!name,
    describeKey: ['clusterrole-describe', name],
    path: '/apis/rbac.authorization.k8s.io/v1/clusterroles',
    name,
  })
  useDrawerFollowsEvents({ describeKey: ['clusterrole-describe', name], answer: describe, kind: 'ClusterRole', name })

  const { bindings: referencedBy, error: crbError } = useReverseRoleBindings({ kind: 'ClusterRole', name })
  const { items: pagedReferencedBy, nav: referencedByNav } = usePagination(referencedBy, 10)
  // RoleBindings of every namespace may grant this ClusterRole there too (RBAC: "A RoleBinding can also reference a ClusterRole")
  const { bindings: roleBindings, error: rbError } = useReverseRoleBindings({ kind: 'ClusterRole', name, via: 'RoleBinding' })
  const { items: pagedRoleBindings, nav: roleBindingsNav } = usePagination(roleBindings, 10)
  const { clusterNamespaces } = usePermission()

  const extras = useMemo(
    () => referencedByContext({ bindings: referencedBy, error: crbError?.message }, { bindings: roleBindings, error: rbError?.message }, clusterNamespaces),
    [referencedBy, crbError, roleBindings, rbError, clusterNamespaces],
  )
  useResourceDetailOverlay({ kind: 'ClusterRole', name, describe, extras })

  const meta = (rawJson?.metadata ?? {}) as Record<string, unknown>
  const labels = (describe?.labels as Record<string, string> | undefined) ?? (meta.labels as Record<string, string> | undefined) ?? {}
  const annotations = (describe?.annotations as Record<string, string> | undefined) ?? (meta.annotations as Record<string, string> | undefined) ?? {}
  const createdAt = (describe?.created_at as string | undefined) ?? (meta.creationTimestamp as string | undefined)
  const rules = Array.isArray(describe?.rules) ? describe.rules : []
  // the rule as the API writes it: { clusterRoleSelectors: [{ matchLabels, matchExpressions }] }
  const aggregationRule = Array.isArray(describe?.aggregation_rule?.clusterRoleSelectors) ? describe.aggregation_rule.clusterRoleSelectors : []

  if (isLoading) return <SectionLoading label={tr('common.loading', 'Loading…')} />

  return (
    <div className="space-y-4">
      <DescribeStale error={describeError} readAt={dataUpdatedAt} />
      {!describe && <DescribeFailure error={describeError} showingRow />}
      <InfoSection title="Basic info">
        <div className="space-y-2">
          <InfoRow label="Kind" value="ClusterRole" />
          <InfoRow label="Name" value={name} />
          <InfoRow label="Created" value={createdAt ? `${fmtTs(createdAt)} (${fmtRel(createdAt)})` : '-'} />
          {describe?.uid && <InfoRow label="UID" value={<span className="font-mono text-xs break-all">{describe.uid}</span>} />}
          {describe?.resource_version && <InfoRow label="Resource version" value={<span className="font-mono text-xs">{describe.resource_version}</span>} />}
          <InfoRow label="Rules count" value={describe ? String(describe.rules_count ?? rules.length) : '—'} />
        </div>
      </InfoSection>

      {aggregationRule.length > 0 && (
        <InfoSection title="Aggregation rule">
          <div className="space-y-2">
            {aggregationRule.map((sel: any, idx: number) => {
              const matchLabels = sel.matchLabels as Record<string, string> | undefined
              const matchExpressions: any[] = Array.isArray(sel.matchExpressions) ? sel.matchExpressions : []
              return (
                <div key={idx} data-detail-card="" className="border-b border-stroke-neutral-muted last:border-b-0 py-3 space-y-1.5">
                  <div className="text-xs text-fg-neutral">
                    <span className="text-xs text-fg-neutral-subtle mr-2"><Tx>Match labels:</Tx></span>
                    {matchLabels && Object.keys(matchLabels).length > 0 ? (
                      <div className="inline-flex flex-wrap gap-1 mt-0.5">
                        {Object.entries(matchLabels).map(([k, v]) => (
                          <ValueChip mono key={k} data-detail-chip="" className="break-all">
                            {k}={v}
                          </ValueChip>
                        ))}
                      </div>
                    ) : (
                      <span className="font-mono">-</span>
                    )}
                  </div>
                  {matchExpressions.length > 0 && (
                    <div className="text-xs text-fg-neutral">
                      <span className="text-xs text-fg-neutral-subtle mr-2"><Tx>Match expressions:</Tx></span>
                      <div className="inline-flex flex-wrap gap-1 mt-0.5">
                        {matchExpressions.map((e: any, i: number) => (
                          <ValueChip mono key={i} data-detail-chip="" className="break-all">
                            {`${e?.key} ${e?.operator} [${Array.isArray(e?.values) ? e.values.join(', ') : ''}]`}
                          </ValueChip>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </InfoSection>
      )}

      {rules.length > 0 && (
        <InfoSection title="Rules">
          <div className="space-y-2" data-list-bounded="rules of one object">
            {rules.map((rule: any, idx: number) => {
              const resources = Array.isArray(rule.resources) ? rule.resources : []
              const verbs = Array.isArray(rule.verbs) ? rule.verbs : []
              const resourceNames = Array.isArray(rule.resourceNames) ? rule.resourceNames : []
              const nonResourceURLs = Array.isArray(rule.nonResourceURLs) ? rule.nonResourceURLs : []

              return (
                <div key={idx} data-detail-card="" className="border-b border-stroke-neutral-muted last:border-b-0 py-3 space-y-2">
                  <div className="text-xs text-fg-neutral space-y-1.5">
                    <div>
                      <span className="text-xs text-fg-neutral-subtle mr-2"><Tx>API groups:</Tx></span>
                      <span className="font-mono">{ruleApiGroupsText(rule.apiGroups)}</span>
                    </div>
                    <div>
                      <span className="text-xs text-fg-neutral-subtle mr-2"><Tx>Resources:</Tx></span>
                      <span className="font-mono">{resources.join(', ') || '-'}</span>
                    </div>
                    <div>
                      <span className="text-xs text-fg-neutral-subtle mr-2"><Tx>Verbs:</Tx></span>
                      <div className="inline-flex flex-wrap gap-1 mt-0.5">
                        {verbs.map((verb: string) => (
                          <ValueChip mono key={verb} data-detail-chip="" className="break-all">
                            {verb}
                          </ValueChip>
                        ))}
                      </div>
                    </div>
                    {resourceNames.length > 0 && (
                      <div>
                        <span className="text-xs text-fg-neutral-subtle mr-2"><Tx>Resource names:</Tx></span>
                        <span className="font-mono">{resourceNames.join(', ')}</span>
                      </div>
                    )}
                    {nonResourceURLs.length > 0 && (
                      <div>
                        <span className="text-xs text-fg-neutral-subtle mr-2"><Tx>Non-resource URLs:</Tx></span>
                        <span className="font-mono">{nonResourceURLs.join(', ')}</span>
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </InfoSection>
      )}

      <InfoSection title={crbError ? 'Referenced by ClusterRoleBindings' : 'Referenced by ClusterRoleBindings ({{n}})'} titleValues={{ n: referencedBy.length }}>
        {crbError ? (
          <Callout tone="warning" role="alert" data-testid="referenced-by-read-failed"><Tx text={unreadableText(crbError.forbidden)} values={{ kind: 'ClusterRoleBindings', role: 'ClusterRole', reason: crbError.message }} /></Callout>
        ) : referencedBy.length === 0 ? (
          <SectionEmpty><Tx>No ClusterRoleBinding references this ClusterRole.</Tx></SectionEmpty>
        ) : (
          <div className="overflow-x-auto">
            <Table size="dense">
              <TableHead>
                <tr>
                  <Th className="text-left py-1">ClusterRoleBinding</Th>
                  <Th className="text-left py-1">Subjects</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedReferencedBy.map((b) => (
                  <tr key={b.name} className="text-fg-neutral">
                    <td className="py-1 pr-2">
                      <ResourceLink kind="ClusterRoleBinding" name={b.name} />
                    </td>
                    <td className="py-1 pr-2 text-fg-neutral">{subjectsText(b.subjects)}</td>
                  </tr>
                ))}
              </TableBody>
            </Table>
            {referencedByNav}
          </div>
        )}
      </InfoSection>

      <InfoSection title={rbError ? 'Referenced by RoleBindings' : 'Referenced by RoleBindings ({{n}})'} titleValues={{ n: roleBindings.length }}>
        {clusterNamespaces && clusterNamespaces.length > 0 && (
          <p className="mb-2 text-xs text-fg-warning-contrast">
            <Tx text="Your access to this cluster covers only the namespaces {{namespaces}}, so only RoleBindings there are listed; how many RoleBindings in other namespaces reference this ClusterRole is not known." values={{ namespaces: clusterNamespaces.join(', ') }} />
          </p>
        )}
        {rbError ? (
          <Callout tone="warning" role="alert" data-testid="referenced-by-read-failed"><Tx text={unreadableText(rbError.forbidden)} values={{ kind: 'RoleBindings', role: 'ClusterRole', reason: rbError.message }} /></Callout>
        ) : roleBindings.length === 0 ? (
          <SectionEmpty><Tx>No RoleBinding references this ClusterRole.</Tx></SectionEmpty>
        ) : (
          <div className="overflow-x-auto">
            <Table size="dense">
              <TableHead>
                <tr>
                  <Th className="text-left py-1">Namespace</Th>
                  <Th className="text-left py-1">RoleBinding</Th>
                  <Th className="text-left py-1">Subjects</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedRoleBindings.map((b) => (
                  <tr key={`${b.namespace}/${b.name}`} className="text-fg-neutral">
                    <td className="py-1 pr-2">{b.namespace || '-'}</td>
                    <td className="py-1 pr-2">
                      <ResourceLink kind="RoleBinding" name={b.name} namespace={b.namespace} />
                    </td>
                    <td className="py-1 pr-2 text-fg-neutral">{subjectsText(b.subjects)}</td>
                  </tr>
                ))}
              </TableBody>
            </Table>
            {roleBindingsNav}
          </div>
        )}
      </InfoSection>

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
