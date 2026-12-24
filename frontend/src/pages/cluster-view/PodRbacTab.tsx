// Pod 상세 모달의 RBAC 탭. ClusterView.tsx 에서 추출 (Phase 3.1.d).
//
// 자체 useState (include 토글) + useQuery (rbac fetch) + tr 의존 helper
// (formatMatchReason / getBindingMatchPathText) 보유. 순수 함수는 rbacUtils.ts 에서 import.

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/services/api'
import { useAIContext } from '@/hooks/useAIContext'
import { failureFields } from '@/utils/aiContext/readFailure'
import { useWatchChanges } from '@/services/useWatchChanges'
import { Badge } from '@/components/ui/Badge'
import { Callout } from '@/components/ui/Callout'
import { Checkbox } from '@/components/ui/Checkbox'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { Table, TableBody, TableHead, Th } from '@/components/ui/Table'
import {
  buildRbacPermissionSummary,
  podRbacAIContext,
  rbacApiGroupsText,
  rbacBindingList,
  rbacWatchPaths,
  type RbacBindingList,
} from './rbacUtils'
import { Divider } from '@/components/ui/Divider'

interface PodLike {
  name: string
  namespace: string
}

interface Props {
  pod: PodLike
  tr: (key: string, fallback: string, options?: Record<string, any>) => string
}

type Tr = Props['tr']

function RbacRule({ rule, surface, tr }: { rule: any; surface: string; tr: Tr }) {
  const urls: string[] = rule.non_resource_urls || []
  const resources: string[] = rule.resources || []
  const names: string[] = rule.resource_names || []
  const none = tr('clusterView.rbac.none', 'None')
  return (
    <div data-testid="pod-rbac-rule" className={`${surface} border-b py-3 text-sm`}>
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap gap-2">
          <span className="text-fg-neutral-muted">{tr('clusterView.rbac.verbsLabel', 'verbs')}</span>
          <span className="text-fg-neutral font-mono wrap-break-word">{(rule.verbs || []).join(', ') || none}</span>
        </div>
        {/* A rule of URLs names no resource or API group. */}
        {(urls.length === 0 || resources.length > 0) && (
          <div className="flex flex-wrap gap-2">
            <span className="text-fg-neutral-muted">{tr('clusterView.rbac.resourcesLabel', 'resources')}</span>
            <span className="text-fg-neutral font-mono wrap-break-word">{resources.join(', ') || none}</span>
            <span className="text-fg-neutral-subtle">{tr('clusterView.rbac.apiGroupsLabel', 'apiGroups')}</span>
            <span className="text-fg-neutral font-mono wrap-break-word">{rbacApiGroupsText(rule.api_groups)}</span>
          </div>
        )}
        {urls.length > 0 && (
          <div className="flex flex-wrap gap-2">
            <span className="text-fg-neutral-muted">{tr('clusterView.rbac.nonResourceUrlsLabel', 'nonResourceURLs')}</span>
            <span className="text-fg-neutral font-mono wrap-break-word">{urls.join(', ')}</span>
          </div>
        )}
        {names.length > 0 && (
          <div className="flex flex-wrap gap-2">
            <span className="text-fg-neutral-muted">{tr('clusterView.rbac.resourceNamesLabel', 'resourceNames')}</span>
            <span className="text-fg-neutral font-mono wrap-break-word">{names.join(', ')}</span>
          </div>
        )}
      </div>
    </div>
  )
}

function RbacBindingCard({ binding: b, broad, matching, tr }: { binding: any; broad: boolean; matching: string | null; tr: Tr }) {
  const role = b.resolved_role
  const rules: any[] = role?.rules || []
  const none = tr('clusterView.rbac.none', 'None')
  return (
    <div className={`${broad ? 'border-l-2 border-stroke-warning-solid/30' : 'border-l border-stroke-neutral-muted'} pl-4 py-3`} data-testid="pod-rbac-binding" data-name={b.name}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-fg-neutral font-medium wrap-break-word" data-testid="pod-rbac-binding-name">{b.name}</p>
          <p className="text-sm text-fg-neutral-muted wrap-break-word">
            {b.role_ref?.kind}:{b.role_ref?.name}
          </p>
          {matching && (
            <p className="text-xs text-fg-neutral-subtle mt-1 wrap-break-word">
              {tr('clusterView.rbac.matchingLabel', 'Matching')}: {matching}
            </p>
          )}
        </div>
        <div className="text-right shrink-0">
          <p className="text-sm text-fg-neutral">
            {tr('clusterView.rbac.rulesCount', 'rules: {{count}}', { count: role?.error ? '-' : rules.length })}
          </p>
          {broad && <p className="text-xs text-fg-warning-contrast">{tr('clusterView.rbac.broadLabel', 'Broad')}</p>}
          {role?.error && (
            <p className="text-xs text-fg-warning-contrast">{tr('clusterView.rbac.resolveFailed', 'resolve failed')}</p>
          )}
        </div>
      </div>

      <div className="mt-4 space-y-3">
        <div>
          <p className="text-sm text-fg-neutral-muted mb-1">{tr('clusterView.rbac.subjects', 'Subjects')}</p>
          <div className="flex flex-wrap gap-2">
            {(b.subjects || []).map((s: any, idx: number) => (
              <Badge
                key={idx}
                className="whitespace-normal wrap-break-word"
                title={`${s.kind || ''} ${s.namespace ? `${s.namespace}/` : ''}${s.name || ''}`}
              >
                {s.kind}:{s.namespace ? `${s.namespace}/` : ''}{s.name}
              </Badge>
            ))}
          </div>
        </div>

        {role?.error ? (
          <Callout tone="warning">
            <p className="text-sm wrap-break-word">{role.error}</p>
          </Callout>
        ) : (
          <div>
            <p className="text-sm text-fg-neutral-muted mb-2">{tr('clusterView.rbac.rulesLabel', 'Rules')}</p>
            {rules.length ? (
              <div className="space-y-2 max-h-[360px] overflow-y-auto pr-1" data-testid="pod-rbac-rules">
                {rules.map((r: any, idx: number) => (
                  <RbacRule key={idx} rule={r} surface={broad ? 'border-stroke-warning-solid/30' : 'border-stroke-neutral-muted'} tr={tr} />
                ))}
              </div>
            ) : (
              <p className="text-fg-neutral-muted text-sm">{none}</p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

interface SectionProps {
  testId: string
  keyPrefix: string
  title: string
  broadTitle: string
  broadHint: string
  list: RbacBindingList
  includeBroad: boolean
  matchingOf: (binding: any) => string | null
  tr: Tr
}

function RbacBindingSection({ testId, keyPrefix, title, broadTitle, broadHint, list, includeBroad, matchingOf, tr }: SectionProps) {
  return (
    <div className="space-y-3" data-testid={testId}>
      <h4 className="text-section-title text-fg-neutral">{title}</h4>
      {!list.read && (
        <Callout tone="warning">
          <p className="text-sm wrap-break-word">
            {tr('clusterView.rbac.listUnreadable', 'Could not read this list. The cluster answered:')} {list.error}
          </p>
        </Callout>
      )}
      {list.read && list.normal.length > 0 && (
        <div className="space-y-2">
          {list.normal.map((b: any) => (
            <RbacBindingCard key={`${keyPrefix}-${b.name}`} binding={b} broad={false} matching={matchingOf(b)} tr={tr} />
          ))}
        </div>
      )}
      {list.read && list.all.length === 0 && (
        <div className="text-fg-neutral-muted text-sm">{tr('clusterView.rbac.none', 'None')}</div>
      )}

      {includeBroad && list.broad.length > 0 && (
        <div className="border-l-2 border-stroke-warning-solid/30 pl-4 py-3">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-fg-warning-strong font-medium wrap-break-word">{broadTitle}</p>
              <p className="text-xs text-fg-neutral-muted mt-1">{broadHint}</p>
            </div>
            <span className="text-xs text-fg-warning-contrast shrink-0">{tr('clusterView.rbac.broadLabel', 'Broad')}</span>
          </div>

          <div className="mt-3 space-y-2">
            {list.broad.map((b: any) => (
              <RbacBindingCard key={`${keyPrefix}-broad-${b.name}`} binding={b} broad matching={matchingOf(b)} tr={tr} />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

export function PodRbacTab({ pod, tr }: Props) {
  const [includeAuthenticatedGroup, setIncludeAuthenticatedGroup] = useState(false)

  // The toggle asks again and waits for its own answer: the bindings read with the other choice are not this one's.
  const { data: rbacData, isLoading: isRbacLoading, error: rbacError } = useQuery({
    queryKey: ['pod-rbac', pod.namespace, pod.name, includeAuthenticatedGroup],
    queryFn: async () => {
      return await api.getPodRbac(pod.namespace, pod.name, {
        include_authenticated: includeAuthenticatedGroup,
      })
    },
  })
  useWatchChanges({
    enabled: !!rbacData,
    paths: rbacWatchPaths(pod.namespace, rbacData),
    read: [['pod-rbac', pod.namespace, pod.name, includeAuthenticatedGroup]],
  })

  // the tab's failure notice is told with the reason: in place of the bindings when none were read, beside them when a read again failed
  const rbacLayer = (() => {
    if (rbacData) {
      const base = podRbacAIContext(rbacData, pod)
      return rbacError ? { ...base, data: { ...base.data, ...failureFields('refresh', rbacError) } } : base
    }
    if (!rbacError) return null
    return {
      source: 'PodRbacTab', part: true,
      summary: `Pod ${pod.name} (${pod.namespace}) RBAC: ${tr('clusterView.rbac.loadError', 'Could not load RBAC data. Check your permissions and try again.')}`,
      data: { kind: 'Pod', name: pod.name, namespace: pod.namespace, ...failureFields('', rbacError) },
    }
  })()
  useAIContext(rbacLayer, [rbacData, rbacError, pod.name, pod.namespace])

  const formatMatchReason = (reason: string) => {
    switch (reason) {
      case 'serviceaccount':
        return tr('clusterView.rbac.serviceAccountDirect', 'ServiceAccount (direct)')
      case 'user:system:serviceaccount':
        return tr('clusterView.rbac.match.userServiceAccount', 'User(system:serviceaccount)')
      case 'group:serviceaccounts':
        return tr('clusterView.rbac.match.groupServiceAccounts', 'Group(system:serviceaccounts)')
      case 'group:serviceaccounts:namespace':
        return tr('clusterView.rbac.match.groupServiceAccountsNamespace', 'Group(system:serviceaccounts:{{namespace}})', {
          namespace: pod.namespace,
        })
      case 'group:system:authenticated':
        return tr('clusterView.rbac.match.groupAuthenticated', 'Group(system:authenticated)')
      default:
        return reason
    }
  }

  const getBindingMatchPathText = (binding: any) => {
    const matchedBy = binding?.matched_by
    if (!Array.isArray(matchedBy) || matchedBy.length === 0) return null
    const reasons = matchedBy
      .map((m: any) => m?.reason)
      .filter((r: any) => typeof r === 'string' && r.trim())
    if (!reasons.length) return null
    const unique = Array.from(new Set(reasons))
    return unique.map(formatMatchReason).join(' · ')
  }

  const loadErrorDetail: string | undefined = (rbacError as any)?.response?.data?.detail
  const roleBindings = rbacBindingList(rbacData, 'role_bindings')
  const clusterRoleBindings = rbacBindingList(rbacData, 'cluster_role_bindings')
  const serviceAccountName = rbacData?.service_account?.name || '-'

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="text-section-title text-fg-neutral">
            {tr('clusterView.rbac.title', 'RBAC')}
          </h3>
          <Badge
            title={tr(
              'clusterView.rbac.tooltip',
              'This view summarizes RBAC (Role/RoleBinding/ClusterRole/ClusterRoleBinding) only. Actual allow/deny can differ due to Admission (OPA/Gatekeeper), NetworkPolicy/CNI, and controller behavior.',
            )}
          >
            {tr('clusterView.rbac.tooltipLabel', 'Note: RBAC only')}
          </Badge>
        </div>
        <div className="flex flex-col items-end gap-2">
          <Checkbox
            className="select-none"
            checked={includeAuthenticatedGroup}
            onCheckedChange={setIncludeAuthenticatedGroup}
            label={tr('clusterView.rbac.includeAuthenticated', 'Include broad (system:authenticated)')}
          />
          <p className="text-fg-neutral-subtle text-xs text-right max-w-[520px] leading-relaxed">
            {tr(
              'clusterView.rbac.includeAuthenticatedHint',
              'When checked, bindings matched by system:authenticated will be included.',
            )}
          </p>
        </div>
      </div>

      {isRbacLoading && (
        <LoadingSection size={24} label={tr('clusterView.rbac.loading', 'Loading RBAC data…')} />
      )}

      {rbacError && (
        <Callout tone="critical">
          <p className="text-sm">
            {tr('clusterView.rbac.loadError', 'Could not load RBAC data. Check your permissions and try again.')}
          </p>
          {loadErrorDetail && <p className="text-xs mt-1 wrap-break-word">{loadErrorDetail}</p>}
        </Callout>
      )}

      {rbacData && (
        <div className="space-y-6">
          <div>
            <Divider className="mb-4" />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <p className="text-sm text-fg-neutral-muted">
                  {tr('clusterView.rbac.serviceAccountLabel', 'ServiceAccount')}
                </p>
                <p className="text-fg-neutral font-medium break-all">
                  {serviceAccountName}
                  {serviceAccountName === 'default' && (
                    <span className="ml-2 text-xs text-fg-neutral-muted">
                      {tr('clusterView.rbac.defaultLabel', '(default)')}
                    </span>
                  )}
                </p>
                <p className="text-xs text-fg-neutral-subtle mt-1 wrap-break-word" data-testid="pod-rbac-service-account">
                  system:serviceaccount:{rbacData.pod?.namespace || pod.namespace}:{serviceAccountName}
                </p>
              </div>
              <div>
                <p className="text-sm text-fg-neutral-muted">
                  {tr('clusterView.rbac.bindingsLabel', 'Bindings')}
                </p>
                <p className="text-fg-neutral font-medium break-all" data-testid="pod-rbac-binding-counts">
                  {roleBindings.read
                    ? tr('clusterView.rbac.roleBindingCount', 'RoleBinding {{count}}', { count: roleBindings.all.length })
                    : 'RoleBinding -'}
                  {includeAuthenticatedGroup && roleBindings.broad.length > 0 && (
                    <span className="text-fg-neutral-muted text-sm">
                      {' '}
                      {tr('clusterView.rbac.broadCount', '(broad {{count}})', { count: roleBindings.broad.length })}
                    </span>
                  )}
                  {' '}
                  · {clusterRoleBindings.read
                    ? tr('clusterView.rbac.clusterRoleBindingCount', 'ClusterRoleBinding {{count}}', { count: clusterRoleBindings.all.length })
                    : 'ClusterRoleBinding -'}
                  {includeAuthenticatedGroup && clusterRoleBindings.broad.length > 0 && (
                    <span className="text-fg-neutral-muted text-sm">
                      {' '}
                      {tr('clusterView.rbac.broadCount', '(broad {{count}})', { count: clusterRoleBindings.broad.length })}
                    </span>
                  )}
                </p>
              </div>
            </div>

            {Array.isArray(rbacData.errors) && rbacData.errors.length > 0 && (
              <Callout tone="warning" className="mt-4" title={tr('clusterView.rbac.warningTitle', 'Warning')}>
                <ul className="text-sm list-disc pl-5 space-y-1">
                  {rbacData.errors.map((e: string, idx: number) => (
                    <li key={idx} className="wrap-break-word" data-testid="pod-rbac-warning">{e}</li>
                  ))}
                </ul>
              </Callout>
            )}
          </div>

          {(() => {
            const { resourceItems, nonResourceItems, incomplete } = buildRbacPermissionSummary(rbacData)
            const total = resourceItems.length + nonResourceItems.length
            return (
              <div data-testid="pod-rbac-summary">
                <Divider className="mb-4" />
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <h4 className="text-section-title text-fg-neutral">
                      {tr('clusterView.rbac.summary.title', 'Permission summary')}
                    </h4>
                    <p className="text-fg-neutral-muted text-xs mt-1">
                      {tr('clusterView.rbac.summary.subtitle', 'Aggregated from displayed Role/ClusterRole rules.')}
                      {includeAuthenticatedGroup
                        ? ` ${tr('clusterView.rbac.summary.includeBroad', '(including broad)')}`
                        : ` ${tr('clusterView.rbac.summary.excludeBroad', '(excluding broad)')}`}
                    </p>
                  </div>
                  <div className="text-fg-neutral text-sm shrink-0">
                    {incomplete && total === 0 ? '-' : tr('clusterView.rbac.summary.total', '{{count}} items', { count: total })}
                  </div>
                </div>

                {incomplete && (
                  <p className="text-fg-warning-strong text-sm mt-3 wrap-break-word">
                    {tr('clusterView.rbac.summary.incomplete', 'Some bindings or roles could not be read, so permissions may be missing from this list.')}
                  </p>
                )}

                {total === 0 && !incomplete && (
                  <div className="text-fg-neutral-muted text-sm mt-3">
                    {tr('clusterView.rbac.summary.none', 'None')}
                  </div>
                )}

                {total > 0 && (
                  <div className="mt-3 space-y-4">
                    {resourceItems.length > 0 && (
                      <div>
                        <p className="text-fg-neutral-muted text-sm font-medium mb-2">
                          {tr('clusterView.rbac.summary.resources', 'Resources')}
                        </p>
                        <div className="overflow-x-auto">
                          <Table minWidth={720} className="table-auto">
                            <colgroup>
                              <col className="w-1/3" />
                              <col className="w-1/3" />
                              <col className="w-1/3" />
                            </colgroup>
                            <TableHead>
                              <tr>
                                <Th className="py-2! pr-4! pl-0!">{tr('clusterView.rbac.summary.table.apiGroup', 'apiGroup')}</Th>
                                <Th className="py-2! pr-4! pl-0!">{tr('clusterView.rbac.summary.table.resource', 'resource')}</Th>
                                <Th className="py-2! pr-4! pl-0!">{tr('clusterView.rbac.summary.table.verbs', 'verbs')}</Th>
                              </tr>
                            </TableHead>
                            <TableBody data-testid="pod-rbac-resources">
                              {resourceItems.map((it: any, idx: number) => (
                                <tr key={idx}>
                                  <td className="py-2 pr-4 text-fg-neutral font-mono wrap-break-word">{it.apiGroup}</td>
                                  <td className="py-2 pr-4 text-fg-neutral font-mono wrap-break-word">
                                    {it.resource}
                                    {it.resourceNames?.length ? (
                                      <span className="text-fg-neutral-muted text-xs ml-2">
                                        {tr('clusterView.rbac.summary.resourceNames', '(names: {{names}})', {
                                          names: it.resourceNames.join(', '),
                                        })}
                                      </span>
                                    ) : null}
                                  </td>
                                  <td className="py-2 pr-4 text-fg-neutral font-mono wrap-break-word">
                                    {it.verbsList.join(', ') || tr('clusterView.rbac.summary.none', 'None')}
                                  </td>
                                </tr>
                              ))}
                            </TableBody>
                          </Table>
                        </div>
                      </div>
                    )}

                    {nonResourceItems.length > 0 && (
                      <div>
                        <p className="text-fg-neutral-muted text-sm font-medium mb-2">
                          {tr('clusterView.rbac.summary.nonResourceUrls', 'Non-resource URLs')}
                        </p>
                        <div className="overflow-x-auto">
                          <Table minWidth={720} className="table-auto">
                            <colgroup>
                              <col className="w-1/2" />
                              <col className="w-1/2" />
                            </colgroup>
                            <TableHead>
                              <tr>
                                <Th className="py-2! pr-4! pl-0!">{tr('clusterView.rbac.summary.table.url', 'url')}</Th>
                                <Th className="py-2! pr-4! pl-0!">{tr('clusterView.rbac.summary.table.verbs', 'verbs')}</Th>
                              </tr>
                            </TableHead>
                            <TableBody data-testid="pod-rbac-urls">
                              {nonResourceItems.map((it: any, idx: number) => (
                                <tr key={idx}>
                                  <td className="py-2 pr-4 text-fg-neutral font-mono wrap-break-word">{it.nonResourceURL}</td>
                                  <td className="py-2 pr-4 text-fg-neutral font-mono wrap-break-word">
                                    {it.verbsList.join(', ') || tr('clusterView.rbac.summary.none', 'None')}
                                  </td>
                                </tr>
                              ))}
                            </TableBody>
                          </Table>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })()}

          <RbacBindingSection
            testId="pod-rbac-role-bindings"
            keyPrefix="rb"
            title={tr('clusterView.rbac.roleBindingsTitle', 'RoleBindings (Namespace)')}
            broadTitle={tr('clusterView.rbac.broadRoleBindingTitle', 'Broad RoleBinding {{count}} (system:authenticated)', {
              count: roleBindings.broad.length,
            })}
            broadHint={tr(
              'clusterView.rbac.broadRoleBindingHint',
              'This can include most authenticated subjects and may overstate the actual permissions for this pod.',
            )}
            list={roleBindings}
            includeBroad={includeAuthenticatedGroup}
            matchingOf={getBindingMatchPathText}
            tr={tr}
          />

          <RbacBindingSection
            testId="pod-rbac-cluster-role-bindings"
            keyPrefix="crb"
            title={tr('clusterView.rbac.clusterRoleBindingsTitle', 'ClusterRoleBindings (cluster)')}
            broadTitle={tr('clusterView.rbac.broadClusterRoleBindingTitle', 'Broad ClusterRoleBinding {{count}} (system:authenticated)', {
              count: clusterRoleBindings.broad.length,
            })}
            broadHint={tr(
              'clusterView.rbac.broadClusterRoleBindingHint',
              'This can include all authenticated subjects and may add noise. Use only for troubleshooting.',
            )}
            list={clusterRoleBindings}
            includeBroad={includeAuthenticatedGroup}
            matchingOf={getBindingMatchPathText}
            tr={tr}
          />
        </div>
      )}
    </div>
  )
}
