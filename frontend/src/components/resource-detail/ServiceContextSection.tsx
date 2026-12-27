import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { Check, Copy } from '@/components/ui/icons'
import { api } from '@/services/api'
import type { ServiceContext } from '@/services/api/types'
import { useCluster } from '@/contexts/ClusterContext'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { useAIContext } from '@/hooks/useAIContext'
import { ExternalHttpLink } from '@/components/ExternalHttpLink'
import { copyText } from '@/utils/clipboard'
import { failureText } from '@/utils/failureText'
import { InfoSection, InfoRow, SectionFailed } from './DetailCommon'
import { annotationSnippet, declaredValues } from './serviceContextText'

// "Service context": what the authors of a workload and of its SLO resources declared about the service (chart
// serviceKnowledge.enabled, off by default: nothing is asked or drawn). The values are their text: drawn as text, a
// runbook alone as a link, and none of them is given to the floating chat.

const RESOURCE_TYPES: Record<string, string> = {
  Deployment: 'deployments', StatefulSet: 'statefulsets', DaemonSet: 'daemonsets', ReplicaSet: 'replicasets',
  Job: 'jobs', CronJob: 'cronjobs', Pod: 'pods',
}

function CopySnippet({ snippet }: { snippet: string }) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState<boolean | null>(null)
  return (
    <div className="flex items-center gap-2">
      {copied !== null && (
        <span role="status" className="text-xs text-fg-neutral-muted">
          {copied
            ? t('serviceContext.copied', { defaultValue: 'Copied' })
            : t('serviceContext.copyFailed', { defaultValue: 'Could not copy' })}
        </span>
      )}
      <ActionButton
        size="xsmall"
        data-testid="service-context-copy"
        prefixIcon={copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
        onClick={async () => setCopied(await copyText(snippet))}
      >
        {t('serviceContext.copySnippet', { defaultValue: 'Copy annotation snippet' })}
      </ActionButton>
    </div>
  )
}

const declares = (d: ServiceContext) => !!(d.owner || d.tier || d.lifecycle || d.runbook || d.slo?.length || d.invalid?.length)
const says = (d: ServiceContext) => declares(d) || !!d.slo_unread?.length

// annotations and labels: the object's own, where the window holds them.
type Props = { kind: string; namespace?: string; name: string; annotations?: Record<string, string>; labels?: Record<string, string> }

export default function ServiceContextSection({ kind, namespace, name, annotations, labels: objectLabels }: Props) {
  const { t } = useTranslation()
  const { data: features } = useClusterFeatures()
  const { currentCluster } = useCluster()
  const on = features?.serviceKnowledge?.enabled === true
  const type = RESOURCE_TYPES[kind]
  const asked = on && !!type && !!namespace && !!name
  const declared = declaredValues(features?.serviceKnowledge?.keys, annotations, objectLabels)
  const query = useQuery({
    queryKey: ['cluster', 'service-context', currentCluster, type, namespace, name, declared],
    // the signal ends the request when the window closes before its answer
    queryFn: ({ signal }) => api.getServiceContext(type, namespace as string, name, currentCluster || undefined, signal),
    enabled: asked,
    staleTime: 30_000,
    retry: false,
  })
  const data = asked ? query.data : undefined
  const error = asked ? query.error : null

  const reason = error ? failureText(error) : ''
  const failed = error ? t('serviceContext.readFailed', { reason, defaultValue: 'Could not read the service context: {{reason}}' }) : null
  useAIContext(
    failed ? { source: 'ServiceContext', part: true, summary: failed, data: { notice: 'service_context_failed', reason, object: { kind, name, namespace } } } : null,
    [failed, kind, namespace, name],
  )

  const shown = data && says(data) ? data : undefined
  if (!shown && !failed) return null

  // a pod's, ReplicaSet's or Job's values are its workload's, which the window has to name
  const stated = shown && declares(shown) ? shown : undefined
  const target = stated?.target
  const elsewhere = target && (target.resource_type !== type || target.name !== name)
    ? `${Object.keys(RESOURCE_TYPES).find((k) => RESOURCE_TYPES[k] === target.resource_type) ?? target.resource_type} ${target.name}`
    : ''

  const source = (from: string) => (
    <span className="ml-2 text-xs font-normal text-fg-neutral-muted">{t('serviceContext.source', { source: from, defaultValue: 'from {{source}}' })}</span>
  )
  const notValid = (
    <span className="font-normal text-fg-warning-contrast">
      {t('serviceContext.invalid', { defaultValue: 'Not a valid value, or it looks like a credential' })}
    </span>
  )
  const labels = {
    owner: t('serviceContext.owner', { defaultValue: 'Owner' }),
    tier: t('serviceContext.tier', { defaultValue: 'Tier' }),
    lifecycle: t('serviceContext.lifecycle', { defaultValue: 'Lifecycle' }),
    runbook: t('serviceContext.runbook', { defaultValue: 'Runbook' }),
  }
  const snippet = stated ? annotationSnippet(stated.keys ?? {}) : ''

  return (
    <div data-testid="service-context">
      <InfoSection
        title={t('serviceContext.title', { defaultValue: 'Service context' })}
        actions={snippet ? <CopySnippet key={`${kind}/${namespace}/${name}`} snippet={snippet} /> : undefined}
      >
        <div className="space-y-2 [overflow-wrap:anywhere]">
          {failed && <SectionFailed>{failed}</SectionFailed>}
          {elsewhere && (
            <p className="text-xs text-fg-neutral-muted">{t('serviceContext.declaredOn', { object: elsewhere, defaultValue: 'Declared on {{object}}' })}</p>
          )}
          {shown && (['owner', 'tier', 'lifecycle', 'runbook'] as const).map((field) => {
            const found = shown[field]
            if (!found && !shown.invalid?.includes(field)) return null
            return (
              <InfoRow
                key={field}
                asIs
                label={labels[field]}
                value={found ? (
                  <>
                    {field === 'runbook' ? <ExternalHttpLink url={found.value}>{found.value}</ExternalHttpLink> : <span>{found.value}</span>}
                    {source(found.source)}
                  </>
                ) : notValid}
              />
            )
          })}
          {shown && (!!shown.slo?.length || shown.invalid?.includes('slo')) && (
            <InfoRow
              asIs
              label={t('serviceContext.slo', { defaultValue: 'SLO' })}
              value={
                <div className="space-y-1">
                  {shown.slo?.map((slo, i) => (
                    <div key={i}>
                      <span>{slo.name ? `${slo.name} · ` : ''}{slo.target}%{slo.window ? ` / ${slo.window}` : ''}</span>
                      {source(slo.resource ? `${slo.source} · ${slo.resource}` : slo.source)}
                    </div>
                  ))}
                  {shown.invalid?.includes('slo') && <div>{notValid}</div>}
                </div>
              }
            />
          )}
          {shown?.slo_mismatch && (
            <p className="text-xs text-fg-warning-contrast">{t('serviceContext.sloMismatch', { defaultValue: 'The annotation and the SLO resource differ' })}</p>
          )}
          {shown?.slo_truncated && (
            <p className="text-xs text-fg-warning-contrast">{t('serviceContext.sloTruncated', { defaultValue: 'Not every SLO is listed' })}</p>
          )}
          {!!shown?.slo_unread?.length && (
            <p className="text-xs text-fg-warning-contrast">
              {t('serviceContext.sloUnread', { source: shown.slo_unread.join(', '), defaultValue: 'Could not read the {{source}} SLO resources' })}
            </p>
          )}
        </div>
      </InfoSection>
    </div>
  )
}
