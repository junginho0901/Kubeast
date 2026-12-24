import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/services/api'
import { ConditionsTable, EventsSection, InfoSection, InfoRow, KeyValueTags, SummaryBadge, Th, NoneText, Tx } from './DetailCommon'
import { fmtRel, fmtTs } from './detailFormat'
import { backendRefGroup, conditionStatus, conditionSummary, formatParentRef, parentRefGroup } from './gatewayDetail'
import { GroupRefLink } from './GroupRefLink'
import { useDrawerFollowsEvents } from './useDrawerFollowsEvents'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import type { GRPCRouteInfo as GRPCRouteRow } from '@/services/api'
import { DescribeFailure, DescribeStale } from './DescribeFailure'

interface Props {
  name: string
  namespace?: string
  rawJson?: Record<string, unknown>
}

// the list's row (gatewayrow.Route) with the object's metadata and events
type GRPCRouteDescribe = GRPCRouteRow & {
  uid?: string | null
  resource_version?: string | null
  generation?: number
  events?: Array<Record<string, unknown>>
  events_error?: string
}

function text(value: unknown): string {
  if (value == null) return '-'
  const s = String(value)
  return s.length > 0 ? s : '-'
}

export default function GRPCRouteInfo({ name, namespace, rawJson }: Props) {
  const enabled = !!name && !!namespace
  const { data: describe, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['grpcroute-describe', namespace, name],
    queryFn: () => api.describeGRPCRoute(namespace as string, name) as Promise<GRPCRouteDescribe>,
    enabled,
    retry: false,
  })
  useDrawerFollowsEvents({ describeKey: ['grpcroute-describe', namespace, name], answer: describe, kind: 'GRPCRoute', namespace, name })

  useResourceDetailOverlay({ kind: 'GRPCRoute', name, namespace, describe })

  const meta = (rawJson?.metadata ?? {}) as Record<string, unknown>
  const spec = (rawJson?.spec ?? {}) as Record<string, unknown>
  const status = (rawJson?.status ?? {}) as Record<string, unknown>

  const hostnames = useMemo(() => {
    if (Array.isArray(describe?.hostnames)) return describe.hostnames
    return Array.isArray(spec?.hostnames) ? (spec.hostnames as string[]) : []
  }, [describe?.hostnames, spec?.hostnames])

  const parentRefs = useMemo(() => {
    if (Array.isArray(describe?.parent_refs)) return describe.parent_refs
    return Array.isArray(spec?.parentRefs) ? (spec.parentRefs as Array<Record<string, any>>) : []
  }, [describe?.parent_refs, spec?.parentRefs])

  const rules = useMemo(() => {
    if (Array.isArray(describe?.rules)) return describe.rules
    return Array.isArray(spec?.rules) ? (spec.rules as Array<Record<string, any>>) : []
  }, [describe?.rules, spec?.rules])

  const parentStatuses = useMemo(() => {
    if (Array.isArray(describe?.parents)) return describe.parents
    return Array.isArray(status?.parents) ? (status.parents as Array<Record<string, any>>) : []
  }, [describe?.parents, status?.parents])

  const conditions = useMemo(() => {
    if (Array.isArray(describe?.conditions)) return describe.conditions
    const collected: Array<Record<string, unknown>> = []
    for (const parent of parentStatuses) {
      const parentConditions = Array.isArray(parent?.conditions) ? parent.conditions : []
      for (const condition of parentConditions) {
        if (condition && typeof condition === 'object') collected.push(condition)
      }
    }
    return collected
  }, [describe?.conditions, parentStatuses])

  const accepted = conditionStatus(conditions, 'Accepted')
  const resolvedRefs = conditionStatus(conditions, 'ResolvedRefs')
  const statusText = describe?.status || conditionSummary(conditions, 'Accepted', 'ResolvedRefs')

  const labels = (describe?.labels ?? (meta.labels as Record<string, string> | undefined) ?? {})
  const annotations = (describe?.annotations ?? (meta.annotations as Record<string, string> | undefined) ?? {})
  const finalizers = Array.isArray(describe?.finalizers)
    ? describe.finalizers
    : (Array.isArray(meta?.finalizers) ? (meta.finalizers as string[]) : [])

  const createdAt = describe?.created_at ?? (meta.creationTimestamp as string | undefined)

  const ruleCount = Number(describe?.rule_count ?? rules.length)
  const parentRefCount = Number(describe?.parent_refs_count ?? parentRefs.length)
  const backendRefCount = Number(describe?.backend_refs_count ?? rules.reduce((sum, rule) => {
    const refs = Array.isArray(rule?.backendRefs) ? rule.backendRefs : (Array.isArray(rule?.backend_refs) ? rule.backend_refs : [])
    return sum + refs.length
  }, 0))

  return (
    <>
      <InfoSection title="GRPCRoute info">
        {isLoading && <p className="text-xs text-slate-400 mb-2"><Tx>Loading GRPCRoute details...</Tx></p>}
        <DescribeFailure error={describe ? null : describeError} showingRow className="mb-2" />
        <DescribeStale error={describeError} readAt={dataUpdatedAt} />
        <div className="flex flex-wrap gap-2 mb-3">
          <SummaryBadge label="Status" value={statusText} color="default" />
          <SummaryBadge label="Accepted" value={accepted} color={accepted === 'True' ? 'green' : 'amber'} />
          <SummaryBadge label="ResolvedRefs" value={resolvedRefs} color={resolvedRefs === 'True' ? 'green' : 'amber'} />
        </div>
        <div className="space-y-2">
          <InfoRow label="Name" value={name} />
          {namespace && <InfoRow label="Namespace" value={namespace} />}
          <InfoRow label="Hostnames" value={hostnames.length > 0 ? hostnames.map((h) => h || '*').join(', ') : '*'} />
          <InfoRow label="Parent refs" value={parentRefCount} />
          <InfoRow label="Rules" value={ruleCount} />
          <InfoRow label="Backend refs" value={backendRefCount} />
          <InfoRow label="Created" value={createdAt ? `${fmtTs(createdAt)} (${fmtRel(createdAt)})` : '-'} />
        </div>
      </InfoSection>

      <InfoSection title="Parent refs">
        {parentRefs.length === 0 ? (
          <p className="text-xs text-slate-400"><NoneText className="" /></p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs table-fixed min-w-[640px]">
              <thead className="text-slate-400">
                <tr>
                  <Th className="text-left py-1 w-[25%]">Name</Th>
                  <Th className="text-left py-1 w-[20%]">Namespace</Th>
                  <Th className="text-left py-1 w-[15%]">Kind</Th>
                  <Th className="text-left py-1 w-[15%]">Group</Th>
                  <Th className="text-left py-1 w-[15%]">Section</Th>
                  <Th className="text-left py-1 w-[10%]">Port</Th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {parentRefs.map((parentRef, idx) => (
                  <tr key={`parent-ref-${idx}`} className="text-slate-200">
                    <td className="py-1 pr-2 wrap-break-word">{parentRef.name ? <GroupRefLink group={parentRefGroup(parentRef)} kind={parentRef.kind || 'Gateway'} name={parentRef.name} namespace={parentRef.namespace || namespace} /> : '-'}</td>
                    <td className="py-1 pr-2 wrap-break-word">{text(parentRef.namespace)}</td>
                    <td className="py-1 pr-2 wrap-break-word">{text(parentRef.kind)}</td>
                    <td className="py-1 pr-2 wrap-break-word">{text(parentRef.group)}</td>
                    <td className="py-1 pr-2 wrap-break-word">{text(parentRef.sectionName || parentRef.section_name)}</td>
                    <td className="py-1 pr-2 wrap-break-word">{text(parentRef.port)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </InfoSection>

      <InfoSection title="Rules">
        {rules.length === 0 ? (
          <p className="text-xs text-slate-400"><NoneText className="" /></p>
        ) : (
          <div className="space-y-3">
            {rules.map((rule, idx) => {
              const matches = Array.isArray(rule?.matches) ? rule.matches : []
              const backendRefs = Array.isArray(rule?.backendRefs) ? rule.backendRefs : (Array.isArray(rule?.backend_refs) ? rule.backend_refs : [])
              const filters = Array.isArray(rule?.filters) ? rule.filters : []

              return (
                <div key={`rule-${idx}`} data-detail-card="" className="border-t border-hairline pt-3">
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
                    <div className="text-slate-200 wrap-break-word"><span className="text-slate-400"><Tx>Matches:</Tx></span> {matches.length}</div>
                    <div className="text-slate-200 wrap-break-word"><span className="text-slate-400"><Tx>Backend refs:</Tx></span> {backendRefs.length}</div>
                    <div className="text-slate-200 wrap-break-word"><span className="text-slate-400"><Tx>Filters:</Tx></span> {filters.length}</div>
                  </div>

                  {matches.length > 0 && (
                    <div className="mt-3 overflow-x-auto">
                      <table className="w-full text-xs table-fixed min-w-[400px]">
                        <thead className="text-slate-400">
                          <tr>
                            <Th className="text-left py-1 w-[40%]">Service</Th>
                            <Th className="text-left py-1 w-[30%]">Method</Th>
                            <Th className="text-left py-1 w-[15%]">Headers</Th>
                            <Th className="text-left py-1 w-[15%]">Type</Th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800">
                          {matches.map((match, matchIdx) => (
                            <tr key={`match-${idx}-${matchIdx}`} className="text-slate-200">
                              <td className="py-1 pr-2 wrap-break-word">{text(match?.method?.service)}</td>
                              <td className="py-1 pr-2 wrap-break-word">{text(match?.method?.method)}</td>
                              <td className="py-1 pr-2">{Array.isArray(match?.headers) ? match.headers.length : 0}</td>
                              <td className="py-1 pr-2 wrap-break-word">{text(match?.method?.type)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {backendRefs.length > 0 && (
                    <div className="mt-3 overflow-x-auto">
                      <table className="w-full text-xs table-fixed min-w-[500px] max-sm:min-w-[667px]">
                        <thead className="text-slate-400">
                          <tr>
                            <Th className="text-left py-1 w-[24%]">Name</Th>
                            <Th className="text-left py-1 w-[16%]">Namespace</Th>
                            <Th className="text-left py-1 w-[16%]">Kind</Th>
                            <Th className="text-left py-1 w-[16%]">Group</Th>
                            <Th className="text-left py-1 w-[14%]">Port</Th>
                            <Th className="text-left py-1 w-[14%]">Weight</Th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800">
                          {backendRefs.map((backendRef, backendRefIdx) => (
                            <tr key={`backend-ref-${idx}-${backendRefIdx}`} className="text-slate-200">
                              <td className="py-1 pr-2 wrap-break-word">{backendRef?.name ? <GroupRefLink group={backendRefGroup(backendRef)} kind={backendRef?.kind || 'Service'} name={backendRef.name} namespace={backendRef?.namespace || namespace} /> : '-'}</td>
                              <td className="py-1 pr-2 wrap-break-word">{text(backendRef?.namespace)}</td>
                              <td className="py-1 pr-2 wrap-break-word">{text(backendRef?.kind)}</td>
                              <td className="py-1 pr-2 wrap-break-word">{text(backendRef?.group)}</td>
                              <td className="py-1 pr-2 wrap-break-word">{text(backendRef?.port)}</td>
                              <td className="py-1 pr-2 wrap-break-word">{text(backendRef?.weight)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </InfoSection>

      <InfoSection title="Parent status">
        {parentStatuses.length === 0 ? (
          <p className="text-xs text-slate-400"><NoneText className="" /></p>
        ) : (
          <div className="space-y-3">
            {parentStatuses.map((parent, idx) => (
              <div key={`parent-status-${idx}`} data-detail-card="" className="border-t border-hairline pt-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs mb-2">
                  <div className="text-slate-200 wrap-break-word"><span className="text-slate-400"><Tx>Controller:</Tx></span> {text(parent?.controllerName)}</div>
                  <div className="text-slate-200 wrap-break-word"><span className="text-slate-400"><Tx>Parent ref:</Tx></span> {formatParentRef(parent?.parentRef || {})}</div>
                </div>
                <ConditionsTable conditions={Array.isArray(parent?.conditions) ? parent.conditions : []} />
              </div>
            ))}
          </div>
        )}
      </InfoSection>

      <InfoSection title="Conditions">
        <ConditionsTable conditions={conditions as any[]} />
      </InfoSection>

      <EventsSection events={describe?.events} error={describe?.events_error} loading={isLoading} />

      <InfoSection title="Lifecycle">
        <div className="space-y-2">
          <InfoRow label="UID" value={text(describe?.uid)} />
          <InfoRow label="Resource version" value={text(describe?.resource_version)} />
          <InfoRow label="API version" value={describe?.api_version || text(rawJson?.apiVersion)} />
          <InfoRow label="Finalizers" value={finalizers.join(', ') || '-'} />
        </div>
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
    </>
  )
}
