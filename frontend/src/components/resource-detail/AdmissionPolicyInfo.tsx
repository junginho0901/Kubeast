import { useQuery } from '@tanstack/react-query'
import { api } from '@/services/api'
import { retryUnlessRefused } from '@/services/queryDefaults'
import { InfoSection, InfoRow, SummaryBadge, KeyValueTags, EventsSection, Th, Tx } from './DetailCommon'
import { fmtRel } from './detailFormat'
import { usePagination } from './usePagination'
import { useDrawerFollowsEvents } from './useDrawerFollowsEvents'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { DescribeFailure, DescribeStale } from './DescribeFailure'

// ValidatingAdmissionPolicy / MutatingAdmissionPolicy drawer: the policy's
// spec as the API writes it (match constraints, conditions, variables, the
// CEL validations or mutations), the type-checking status, its bindings and the events about it.

interface Props {
  name: string
  kind: 'ValidatingAdmissionPolicy' | 'MutatingAdmissionPolicy'
}

export default function AdmissionPolicyInfo({ name, kind }: Props) {
  const validating = kind === 'ValidatingAdmissionPolicy'

  const { data: desc, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['admissionpolicy-describe', kind, name],
    queryFn: () => (validating ? api.describeValidatingAdmissionPolicy(name) : api.describeMutatingAdmissionPolicy(name)),
    staleTime: 10_000,
    retry: retryUnlessRefused(1),
  })
  useDrawerFollowsEvents({ describeKey: ['admissionpolicy-describe', kind, name], answer: desc, kind, name })

  useResourceDetailOverlay({ kind, name, describe: desc })

  if (isLoading) {
    return <div className="text-xs text-slate-400 py-4 text-center"><Tx>Loading...</Tx></div>
  }
  if (!desc) {
    // a read that failed is not an object with no data
    if (describeError) return <DescribeFailure error={describeError} className="py-4" />
    return <div className="text-xs text-slate-400 py-4 text-center"><Tx>No data</Tx></div>
  }

  const spec: any = desc.spec || {}
  const status: any = desc.status || {}
  const bindings: any[] = Array.isArray(desc.bindings) ? desc.bindings : []
  const match: any = spec.matchConstraints || {}
  const rules: any[] = Array.isArray(match.resourceRules) ? match.resourceRules : []
  const exclude: any[] = Array.isArray(match.excludeResourceRules) ? match.excludeResourceRules : []
  const matchConditions: any[] = Array.isArray(spec.matchConditions) ? spec.matchConditions : []
  const variables: any[] = Array.isArray(spec.variables) ? spec.variables : []
  const validations: any[] = Array.isArray(spec.validations) ? spec.validations : []
  const mutations: any[] = Array.isArray(spec.mutations) ? spec.mutations : []
  const auditAnnotations: any[] = Array.isArray(spec.auditAnnotations) ? spec.auditAnnotations : []
  const warnings: any[] = Array.isArray(status.typeChecking?.expressionWarnings) ? status.typeChecking.expressionWarnings : []
  const conditions: any[] = Array.isArray(status.conditions) ? status.conditions : []
  const ruleCount = validating ? validations.length : mutations.length

  return (
    <div className="space-y-4" data-testid="admission-policy-info">
      <DescribeStale error={describeError} readAt={dataUpdatedAt} />
      <div className="flex flex-wrap gap-2">
        <SummaryBadge label={validating ? 'Validations' : 'Mutations'} value={ruleCount} color={ruleCount > 0 ? 'green' : 'default'} />
        <SummaryBadge label="Bindings" value={bindings.length} color={bindings.length > 0 ? 'green' : 'amber'} />
        <SummaryBadge label="Failure policy" value={desc.failure_policy || 'Fail'} color={desc.failure_policy === 'Ignore' ? 'amber' : 'default'} />
      </div>

      <InfoSection title="Summary">
        <div className="space-y-2">
          <InfoRow label="Name" value={name} />
          <InfoRow label="UID" value={desc.uid || '-'} />
          <InfoRow label="Created" value={fmtRel(desc.created_at)} />
          <InfoRow label="Resource version" value={desc.resource_version || '-'} />
          <InfoRow label="Failure policy" value={desc.failure_policy || 'Fail'} />
          <InfoRow label="Param kind" value={desc.param_kind || '-'} />
          {!validating && <InfoRow label="Reinvocation policy" value={desc.reinvocation_policy || 'Never'} />}
          <InfoRow label="Match policy" value={match.matchPolicy || 'Equivalent'} />
        </div>
      </InfoSection>

      <InfoSection title="Match constraints">
        <div className="space-y-2">
          <SelectorRow label="Namespace selector" selector={match.namespaceSelector} />
          <SelectorRow label="Object selector" selector={match.objectSelector} />
          <RulesTable label="Resource rules" rules={rules} />
          {exclude.length > 0 && <RulesTable label="Exclude resource rules" rules={exclude} />}
        </div>
      </InfoSection>

      {matchConditions.length > 0 && (
        <InfoSection title="Match conditions">
          <ExpressionList items={matchConditions.map((c) => ({ name: c?.name, expression: c?.expression }))} />
        </InfoSection>
      )}

      {variables.length > 0 && (
        <InfoSection title="Variables">
          <ExpressionList items={variables.map((v) => ({ name: v?.name, expression: v?.expression }))} />
        </InfoSection>
      )}

      {validating ? (
        <InfoSection title="Validations">
          {validations.length === 0 ? <div className="text-xs text-slate-400">-</div> : (
            <div className="space-y-2">
              {validations.map((v, i) => (
                <div key={i} data-detail-card="" className="border-b border-hairline last:border-b-0 py-2 space-y-1" data-testid="admission-policy-validation">
                  <p className="font-mono text-xs text-slate-200 break-all">{v?.expression || '-'}</p>
                  {v?.message && <p className="text-xs text-slate-300"><Tx>Message</Tx>: {v.message}</p>}
                  {v?.messageExpression && <p className="text-xs text-slate-300"><Tx>Message expression</Tx>: <span className="font-mono break-all">{v.messageExpression}</span></p>}
                  {v?.reason && <p className="text-xs text-slate-400"><Tx>Reason</Tx>: {v.reason}</p>}
                </div>
              ))}
            </div>
          )}
        </InfoSection>
      ) : (
        <InfoSection title="Mutations">
          {mutations.length === 0 ? <div className="text-xs text-slate-400">-</div> : (
            <div className="space-y-2">
              {mutations.map((m, i) => (
                <div key={i} data-detail-card="" className="border-b border-hairline last:border-b-0 py-2 space-y-1" data-testid="admission-policy-mutation">
                  <p className="text-xs text-slate-400"><Tx>Patch type</Tx>: {m?.patchType || '-'}</p>
                  <p className="font-mono text-xs text-slate-200 break-all">{m?.applyConfiguration?.expression || m?.jsonPatch?.expression || '-'}</p>
                </div>
              ))}
            </div>
          )}
        </InfoSection>
      )}

      {auditAnnotations.length > 0 && (
        <InfoSection title="Audit annotations">
          <ExpressionList items={auditAnnotations.map((a) => ({ name: a?.key, expression: a?.valueExpression }))} />
        </InfoSection>
      )}

      {(warnings.length > 0 || conditions.length > 0) && (
        <InfoSection title="Type checking">
          <div className="space-y-2">
            {warnings.map((w, i) => (
              <div key={i} data-detail-card="" className="callout callout-warning flex-col gap-0 px-2 py-1.5">
                <p className="text-xs text-amber-300 font-mono">{w?.fieldRef || '-'}</p>
                <p className="text-xs text-slate-200 break-all">{w?.warning || '-'}</p>
              </div>
            ))}
            {conditions.map((c, i) => (
              <InfoRow key={i} label={c?.type || '-'} value={`${c?.status || '-'}${c?.reason ? ` · ${c.reason}` : ''}${c?.message ? ` · ${c.message}` : ''}`} />
            ))}
          </div>
        </InfoSection>
      )}

      <InfoSection title="Bindings">
        {bindings.length === 0 ? <div className="text-xs text-slate-400">-</div> : <BindingsTable bindings={bindings} validating={validating} />}
      </InfoSection>

      <EventsSection events={desc.events} error={desc.events_error} />

      <InfoSection title="Labels">
        <KeyValueTags data={desc.labels} />
      </InfoSection>

      <InfoSection title="Annotations">
        <KeyValueTags data={desc.annotations} />
      </InfoSection>
    </div>
  )
}

// The bindings that name the policy, ten to a page.
function BindingsTable({ bindings, validating }: { bindings: any[]; validating: boolean }) {
  const { items: paged, nav } = usePagination(bindings, 10)
  return (
    <div className="overflow-x-auto" data-testid="admission-policy-bindings-list">
      <table className="w-full text-xs border border-slate-700 rounded-sm" data-testid="admission-policy-bindings">
        <thead>
          <tr className="bg-slate-800/60 text-slate-400">
            <Th className="text-left px-2 py-1.5">Name</Th>
            {validating && <Th className="text-left px-2 py-1.5">Validation actions</Th>}
            <Th className="text-left px-2 py-1.5">Param ref</Th>
            <Th className="text-left px-2 py-1.5">Namespace selector</Th>
            <Th className="text-left px-2 py-1.5">Resource rules</Th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-700">
          {paged.map((b) => {
            const bs: any = b?.spec || {}
            const mr: any = bs.matchResources || {}
            const brules: any[] = Array.isArray(mr.resourceRules) ? mr.resourceRules : []
            return (
              <tr key={b.name} className="text-slate-200">
                <td className="px-2 py-1.5 font-medium text-ink break-all">{b.name}</td>
                {validating && <td className="px-2 py-1.5">{Array.isArray(bs.validationActions) && bs.validationActions.length > 0 ? bs.validationActions.join(', ') : '-'}</td>}
                <td className="px-2 py-1.5 break-all">{paramRefText(bs.paramRef)}</td>
                <td className="px-2 py-1.5 break-all">{selectorText(mr.namespaceSelector) || '-'}</td>
                <td className="px-2 py-1.5">{brules.length === 0 ? '-' : brules.map((r, i) => <span key={i} className="block">{ruleText(r)}</span>)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {nav}
    </div>
  )
}

function ExpressionList({ items }: { items: { name?: string; expression?: string }[] }) {
  return (
    <div className="space-y-1">
      {items.map((it, i) => (
        <div key={i} data-detail-card="" className="border-b border-hairline last:border-b-0 py-2">
          <p className="text-xs text-slate-300">{it.name || '-'}</p>
          <p className="font-mono text-xs text-slate-200 break-all">{it.expression || '-'}</p>
        </div>
      ))}
    </div>
  )
}

function selectorText(selector?: any): string {
  if (!selector) return ''
  const parts: string[] = []
  for (const [k, v] of Object.entries(selector.matchLabels || {})) parts.push(`${k}=${v}`)
  for (const e of Array.isArray(selector.matchExpressions) ? selector.matchExpressions : []) {
    parts.push(`${e?.key} ${e?.operator} [${Array.isArray(e?.values) ? e.values.join(', ') : ''}]`)
  }
  return parts.join(', ')
}

function SelectorRow({ label, selector }: { label: string; selector?: any }) {
  const text = selectorText(selector)
  return <InfoRow label={label} value={text || '-'} />
}

function paramRefText(ref?: any): string {
  if (!ref) return '-'
  const name = ref.namespace ? `${ref.namespace}/${ref.name || ''}` : (ref.name || '')
  const sel = selectorText(ref.selector)
  const action = ref.parameterNotFoundAction ? ` (${ref.parameterNotFoundAction})` : ''
  return `${name || sel || '-'}${action}`
}

function ruleText(r: any): string {
  const groups = (Array.isArray(r?.apiGroups) ? r.apiGroups : []).map((g: string) => g || '""').join(',')
  const versions = (Array.isArray(r?.apiVersions) ? r.apiVersions : []).join(',')
  const resources = (Array.isArray(r?.resources) ? r.resources : []).join(',')
  const ops = (Array.isArray(r?.operations) ? r.operations : []).join(',')
  return `${groups}/${versions} ${resources} [${ops}]`
}

function RulesTable({ label, rules }: { label: string; rules: any[] }) {
  if (rules.length === 0) return <InfoRow label={label} value="-" />
  return (
    <div className="mt-2">
      <p className="text-xs font-medium text-slate-400 mb-1"><Tx>{label}</Tx></p>
      <div className="overflow-x-auto">
        <table className="w-full text-xs border border-slate-700 rounded-sm">
          <thead>
            <tr className="bg-slate-800/60 text-slate-400">
              <Th className="text-left px-2 py-1.5">API groups</Th>
              <Th className="text-left px-2 py-1.5">API versions</Th>
              <Th className="text-left px-2 py-1.5">Operations</Th>
              <Th className="text-left px-2 py-1.5">Resources</Th>
              <Th className="text-left px-2 py-1.5">Resource names</Th>
              <Th className="text-left px-2 py-1.5">Scope</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700">
            {rules.map((rule, idx) => (
              <tr key={idx} className="text-slate-200">
                <td className="px-2 py-1.5 wrap-break-word whitespace-pre-wrap">{Array.isArray(rule?.apiGroups) ? rule.apiGroups.map((g: string) => g || '""').join(', ') : '-'}</td>
                <td className="px-2 py-1.5 wrap-break-word whitespace-pre-wrap">{Array.isArray(rule?.apiVersions) ? rule.apiVersions.join(', ') : '-'}</td>
                <td className="px-2 py-1.5 wrap-break-word whitespace-pre-wrap">{Array.isArray(rule?.operations) ? rule.operations.join(', ') : '-'}</td>
                <td className="px-2 py-1.5 wrap-break-word whitespace-pre-wrap">{Array.isArray(rule?.resources) ? rule.resources.join(', ') : '-'}</td>
                <td className="px-2 py-1.5 wrap-break-word whitespace-pre-wrap">{Array.isArray(rule?.resourceNames) && rule.resourceNames.length > 0 ? rule.resourceNames.join(', ') : '-'}</td>
                <td className="px-2 py-1.5">{rule?.scope || '*'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
