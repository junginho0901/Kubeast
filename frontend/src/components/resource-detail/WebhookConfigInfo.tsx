import { useQuery } from '@tanstack/react-query'
import { api } from '@/services/api'
import { retryUnlessRefused } from '@/services/queryDefaults'
import { InfoSection, InfoRow, SummaryBadge, KeyValueTags, EventsSection, Th, Tx, SummaryRow, SectionLoading, SectionEmpty } from './DetailCommon'
import { fmtRel } from './detailFormat'
import { ResourceLink } from './ResourceLink'
import { webhookAffected, type WebhookRule } from './clusterDetail'
import { useDetailLabel } from './useDetailLabel'
import { useDrawerFollowsObject } from './useDrawerFollowsObject'
import { useDrawerFollowsEvents } from './useDrawerFollowsEvents'
import { usePagination } from './usePagination'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { DescribeFailure, DescribeStale } from './DescribeFailure'
import { Table, TableHead, TableBody } from '@/components/ui/Table'
import { ValueChip } from '@/components/ui/ValueChip'

interface Props {
  name: string
  kind: 'MutatingWebhookConfiguration' | 'ValidatingWebhookConfiguration'
  rawJson?: Record<string, unknown>
}

export default function WebhookConfigInfo({ name, kind }: Props) {
  const isMutating = kind === 'MutatingWebhookConfiguration'
  const dl = useDetailLabel()

  const { data: desc, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: [isMutating ? 'mutatingwebhookconfiguration-describe' : 'validatingwebhookconfiguration-describe', name],
    queryFn: () =>
      isMutating
        ? api.describeMutatingWebhookConfiguration(name)
        : api.describeValidatingWebhookConfiguration(name),
    staleTime: 10_000,
    retry: retryUnlessRefused(1),
  })
  useDrawerFollowsObject({
    enabled: !!name,
    describeKey: [isMutating ? 'mutatingwebhookconfiguration-describe' : 'validatingwebhookconfiguration-describe', name],
    path: `/apis/admissionregistration.k8s.io/v1/${isMutating ? 'mutatingwebhookconfigurations' : 'validatingwebhookconfigurations'}`,
    name,
  })
  useDrawerFollowsEvents({ describeKey: [isMutating ? 'mutatingwebhookconfiguration-describe' : 'validatingwebhookconfiguration-describe', name], answer: desc, kind, name })

  useResourceDetailOverlay({ kind, name, describe: desc })

  const webhooks: any[] = desc?.webhooks || []
  // what this configuration's webhooks can intercept, from the rules as describe sends them
  const { resources: affectedList, operations: operationsList } = webhookAffected(webhooks)
  const { items: pagedAffected, nav: affectedNav } = usePagination(affectedList, 50)

  if (isLoading) {
    return <SectionLoading />
  }

  if (!desc) {
    // a read that failed is not an object with no data
    if (describeError) return <DescribeFailure error={describeError} className="py-4" />
    return <SectionEmpty><Tx>No data</Tx></SectionEmpty>
  }


  return (
    <div className="space-y-4">
      <DescribeStale error={describeError} readAt={dataUpdatedAt} />
      {/* Summary Badges */}
      <SummaryRow>
        <SummaryBadge label="Webhooks" value={webhooks.length} />
        <SummaryBadge label="Type" value={dl(isMutating ? 'Mutating' : 'Validating')} />
      </SummaryRow>

      {/* Basic Info */}
      <InfoSection title="Summary">
        <div className="space-y-2">
          <InfoRow label="Name" value={name} />
          <InfoRow label="UID" value={desc.uid || '-'} />
          <InfoRow label="Created" value={fmtRel(desc.created_at)} />
          <InfoRow label="Resource version" value={desc.resource_version || '-'} />
        </div>
      </InfoSection>

      {/* Webhooks Detail */}
      {webhooks.map((wh: any, idx: number) => (
        <InfoSection key={wh.name || idx} title="Webhook: {{name}}" titleValues={{ name: wh.name || `#${idx + 1}` }}>
          <div className="space-y-2">
            <InfoRow label="Name" value={wh.name || '-'} />
            <InfoRow
              label="Admission review versions"
              value={
                Array.isArray(wh.admission_review_versions)
                  ? wh.admission_review_versions.join(', ')
                  : '-'
              }
            />
            <WebhookClientConfigRow clientConfig={wh.client_config} />
            <InfoRow label="Failure policy" value={wh.failure_policy || '-'} />
            <InfoRow label="Match policy" value={wh.match_policy || '-'} />
            <InfoRow label="Side effects" value={wh.side_effects || '-'} />
            <InfoRow label="Timeout seconds" value={wh.timeout_seconds ? String(wh.timeout_seconds) : '-'} />
            {isMutating && wh.reinvocation_policy && (
              <InfoRow label="Reinvocation policy" value={wh.reinvocation_policy} />
            )}
            <SelectorRow label="Namespace selector" selector={wh.namespace_selector} />
            <SelectorRow label="Object selector" selector={wh.object_selector} />
            <WebhookRulesTable rules={wh.rules} />
            {Array.isArray(wh.match_conditions) && wh.match_conditions.length > 0 && (
              <div>
                <p className="text-xs text-fg-neutral-muted mt-2 mb-1"><Tx>Match conditions</Tx></p>
                <div className="space-y-1">
                  {wh.match_conditions.map((mc: any, mi: number) => (
                    <div key={mi} data-detail-card="" className="border-b border-stroke-neutral-muted last:border-b-0 py-2">
                      <p className="text-xs text-fg-neutral">{mc?.name || '-'}</p>
                      <p className="font-mono text-xs text-fg-neutral break-all">{mc?.expression || '-'}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </InfoSection>
      ))}

      {webhooks.length === 0 && (
        <InfoSection title="Webhooks">
          <div className="text-xs text-fg-neutral-muted">-</div>
        </InfoSection>
      )}

      {affectedList.length > 0 && (
        <InfoSection title="Affected resources ({{kinds}} kinds, {{ops}} ops)" titleValues={{ kinds: affectedList.length, ops: operationsList.length }}>
          <div className="space-y-2">
            <div>
              <p className="text-xs text-fg-neutral-muted mb-1"><Tx>Resource types (apiGroup/resource)</Tx></p>
              <div className="flex flex-wrap gap-1.5">
                {pagedAffected.map((s) => (
                  <ValueChip mono key={s} data-detail-chip="" className="break-all">{s}</ValueChip>
                ))}
              </div>
              {affectedNav}
            </div>
            <div>
              <p className="text-xs text-fg-neutral-muted mb-1"><Tx>Operations</Tx></p>
              <div className="flex flex-wrap gap-1.5">
                {operationsList.map((op) => (
                  <ValueChip key={op} data-detail-chip="" tone="warning" className="break-all">{op}</ValueChip>
                ))}
              </div>
            </div>
          </div>
        </InfoSection>
      )}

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

function WebhookClientConfigRow({ clientConfig }: { clientConfig?: any }) {
  if (!clientConfig) {
    return <InfoRow label="Client config" value="-" />
  }

  if (clientConfig.url) {
    return <InfoRow label="Client config (URL)" value={clientConfig.url} />
  }

  if (clientConfig.service) {
    const svc = clientConfig.service
    return (
      <InfoRow label="Client config (Service)" value={
        <span>
          {svc.namespace || ''}/
          {svc.name ? <ResourceLink kind="Service" name={svc.name} namespace={svc.namespace} /> : '-'}
          {svc.path ? ` path: ${svc.path}` : ''}
          {svc.port ? ` port: ${svc.port}` : ''}
        </span>
      } />
    )
  }

  return <InfoRow label="Client config" value="-" />
}

function SelectorRow({ label, selector }: { label: string; selector?: any }) {
  if (!selector) {
    return <InfoRow label={label} value="-" />
  }

  const parts: string[] = []

  if (selector.match_labels && Object.keys(selector.match_labels).length > 0) {
    for (const [k, v] of Object.entries(selector.match_labels)) {
      parts.push(`${k}=${v}`)
    }
  }

  if (Array.isArray(selector.match_expressions)) {
    for (const expr of selector.match_expressions) {
      const vals = Array.isArray(expr.values) ? expr.values.join(', ') : ''
      parts.push(`${expr.key} ${expr.operator} [${vals}]`)
    }
  }

  return (
    <InfoRow
      label={label}
      value={
        parts.length > 0 ? (
          <div className="flex flex-wrap gap-1">
            {parts.map((p) => (
              <span key={p} className="inline-flex px-2 py-0.5 rounded-lg bg-bg-neutral-weak/40 text-xs text-fg-neutral break-all">
                {p}
              </span>
            ))}
          </div>
        ) : (
          '-'
        )
      }
    />
  )
}

function WebhookRulesTable({ rules }: { rules?: WebhookRule[] }) {
  if (!Array.isArray(rules) || rules.length === 0) {
    return <InfoRow label="Rules" value="-" />
  }

  return (
    <div className="mt-2">
      <p className="text-xs font-medium text-fg-neutral-muted mb-1"><Tx>Rules</Tx></p>
      <div className="overflow-x-auto">
        <Table size="dense" className="min-w-[560px]">
          <TableHead>
            <tr className="text-fg-neutral-muted">
              <Th className="text-left px-2 py-1.5">API groups</Th>
              <Th className="text-left px-2 py-1.5">API versions</Th>
              <Th className="text-left px-2 py-1.5">Operations</Th>
              <Th className="text-left px-2 py-1.5">Resources</Th>
              <Th className="text-left px-2 py-1.5">Scope</Th>
            </tr>
          </TableHead>
          <TableBody>
            {rules.map((rule, idx) => (
              <tr key={idx} className="text-fg-neutral">
                <td className="px-2 py-1.5 wrap-break-word whitespace-pre-wrap">
                  {Array.isArray(rule.api_groups) ? rule.api_groups.map((g: string) => g || '""').join(', ') : '-'}
                </td>
                <td className="px-2 py-1.5 wrap-break-word whitespace-pre-wrap">
                  {Array.isArray(rule.api_versions) ? rule.api_versions.join(', ') : '-'}
                </td>
                <td className="px-2 py-1.5 wrap-break-word whitespace-pre-wrap">
                  {Array.isArray(rule.operations) ? rule.operations.join(', ') : '-'}
                </td>
                <td className="px-2 py-1.5 wrap-break-word whitespace-pre-wrap">
                  {Array.isArray(rule.resources) ? rule.resources.join(', ') : '-'}
                </td>
                <td className="px-2 py-1.5">{rule.scope || '*'}</td>
              </tr>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
