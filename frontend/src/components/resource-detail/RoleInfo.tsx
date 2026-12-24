import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api } from '@/services/api'
import { InfoSection, InfoRow, KeyValueTags, EventsSection, Th, Tx, SectionLoading, SectionEmpty } from './DetailCommon'
import { fmtRel, fmtTs } from './detailFormat'
import { usePagination } from './usePagination'
import { ResourceLink } from './ResourceLink'
import { useDrawerFollowsEvents } from './useDrawerFollowsEvents'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { useReverseRoleBindings } from './role-info/useReverseRoleBindings'
import { subjectsText, unreadableText } from './role-info/referencedBy'
import { ruleApiGroupsText } from './role-info/ruleText'
import { DescribeFailure, DescribeStale } from './DescribeFailure'
import { Table, TableHead, TableBody } from '@/components/ui/Table'
import { ValueChip } from '@/components/ui/ValueChip'
import { Callout } from '@/components/ui/Callout'

interface Props {
  name: string
  namespace: string
  rawJson?: Record<string, unknown>
}

export default function RoleInfo({ name, namespace, rawJson }: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string) => t(key, { defaultValue: fallback })

  const { data: describe, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['role-describe', namespace, name],
    queryFn: () => api.describeRole(namespace, name),
    enabled: !!namespace && !!name,
    retry: false,
  })
  useDrawerFollowsEvents({ describeKey: ['role-describe', namespace, name], answer: describe, kind: 'Role', namespace, name })

  useResourceDetailOverlay({ kind: 'Role', name, namespace, describe })

  const { bindings: referencedBy, error: rbError } = useReverseRoleBindings({ kind: 'Role', namespace, name })
  const { items: pagedReferencedBy, nav: referencedByNav } = usePagination(referencedBy, 10)

  const meta = (rawJson?.metadata ?? {}) as Record<string, unknown>
  const labels = (describe?.labels as Record<string, string> | undefined) ?? (meta.labels as Record<string, string> | undefined) ?? {}
  const annotations = (describe?.annotations as Record<string, string> | undefined) ?? (meta.annotations as Record<string, string> | undefined) ?? {}
  const createdAt = (describe?.created_at as string | undefined) ?? (meta.creationTimestamp as string | undefined)
  const rules = Array.isArray(describe?.rules) ? describe.rules : []

  // Detect overlapping rules — same (apiGroup, resource) covered by multiple
  // rules. Often unintentional duplication that obscures the effective verb set
  // and makes least-privilege review harder.
  const ruleConflicts: Array<{ apiGroup: string; resource: string; rules: number[] }> = (() => {
    const map = new Map<string, number[]>()
    for (let i = 0; i < rules.length; i++) {
      const r: any = rules[i]
      const groups: string[] = Array.isArray(r?.apiGroups) ? r.apiGroups : ['']
      const resources: string[] = Array.isArray(r?.resources) ? r.resources : []
      for (const g of groups.length === 0 ? [''] : groups) {
        for (const res of resources) {
          const key = `${g}|${res}`
          const list = map.get(key)
          if (list) list.push(i)
          else map.set(key, [i])
        }
      }
    }
    const out: Array<{ apiGroup: string; resource: string; rules: number[] }> = []
    for (const [key, indices] of map) {
      if (indices.length < 2) continue
      const [g, r] = key.split('|')
      out.push({ apiGroup: g, resource: r, rules: indices })
    }
    return out
  })()

  if (isLoading) return <SectionLoading label={tr('common.loading', 'Loading…')} />

  return (
    <div className="space-y-4">
      <DescribeStale error={describeError} readAt={dataUpdatedAt} />
      {!describe && <DescribeFailure error={describeError} showingRow />}
      <InfoSection title="Basic info">
        <div className="space-y-2">
          <InfoRow label="Kind" value="Role" />
          <InfoRow label="Name" value={name} />
          <InfoRow label="Namespace" value={namespace} />
          <InfoRow label="Created" value={createdAt ? `${fmtTs(createdAt)} (${fmtRel(createdAt)})` : '-'} />
          {describe?.uid && <InfoRow label="UID" value={<span className="font-mono text-xs break-all">{describe.uid}</span>} />}
          {describe?.resource_version && <InfoRow label="Resource version" value={<span className="font-mono text-xs">{describe.resource_version}</span>} />}
          <InfoRow label="Rules count" value={describe ? String(describe.rules_count ?? rules.length) : '—'} />
        </div>
      </InfoSection>

      {rules.length > 0 && (
        <InfoSection title="Rules">
          <div className="space-y-2" data-list-bounded="rules of one object">
            {rules.map((rule: any, idx: number) => {
              const resources = Array.isArray(rule.resources) ? rule.resources : []
              const verbs = Array.isArray(rule.verbs) ? rule.verbs : []
              const resourceNames = Array.isArray(rule.resourceNames) ? rule.resourceNames : []

              return (
                <div key={idx} data-detail-card="" className="border-b border-stroke-neutral-muted last:border-b-0 py-3 space-y-2">
                  <div className="text-xs text-fg-neutral space-y-1.5 break-words">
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
                  </div>
                </div>
              )
            })}
          </div>
        </InfoSection>
      )}

      {ruleConflicts.length > 0 && (
        <InfoSection title="Rule conflict warnings ({{n}})" titleValues={{ n: ruleConflicts.length }}>
          <p className="text-xs text-fg-warning-contrast mb-2">
            <Tx>Same (apiGroup, resource) is covered by multiple rules — verbs are unioned at evaluation time but the duplication may be unintentional.</Tx></p>
          <div className="overflow-x-auto">
            <Table size="dense">
              <TableHead>
                <tr>
                  <Th className="text-left py-1">API group</Th>
                  <Th className="text-left py-1">Resource</Th>
                  <Th className="text-left py-1">Rules</Th>
                </tr>
              </TableHead>
              <TableBody>
                {ruleConflicts.map((c, i) => (
                  <tr key={i} className="text-fg-neutral">
                    <td className="py-1 pr-2 font-mono">{c.apiGroup || '""'}</td>
                    <td className="py-1 pr-2 font-mono">{c.resource}</td>
                    <td className="py-1 pr-2 font-mono">#{c.rules.map((r) => r + 1).join(', #')}</td>
                  </tr>
                ))}
              </TableBody>
            </Table>
          </div>
        </InfoSection>
      )}

      <InfoSection title={rbError ? 'Referenced by RoleBindings' : 'Referenced by RoleBindings ({{n}})'} titleValues={{ n: referencedBy.length }}>
        {rbError ? (
          <Callout tone="warning" role="alert" data-testid="referenced-by-read-failed"><Tx text={unreadableText(rbError.forbidden)} values={{ kind: 'RoleBindings', role: 'Role', reason: rbError.message }} /></Callout>
        ) : referencedBy.length === 0 ? (
          <SectionEmpty><Tx>No RoleBinding in this namespace references this Role.</Tx></SectionEmpty>
        ) : (
          <div className="overflow-x-auto">
            <Table size="dense">
              <TableHead>
                <tr>
                  <Th className="text-left py-1">RoleBinding</Th>
                  <Th className="text-left py-1">Subjects</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedReferencedBy.map((b) => (
                  <tr key={`${b.namespace}/${b.name}`} className="text-fg-neutral">
                    <td className="py-1 pr-2">
                      <ResourceLink kind="RoleBinding" name={b.name} namespace={b.namespace} />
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
