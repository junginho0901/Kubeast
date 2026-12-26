import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import type { InvestigationServiceContext as Declared } from '@/services/api/investigations'
import { ExternalHttpLink } from '@/components/ExternalHttpLink'
import { formatTime } from '@/utils/time'

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-1 text-sm md:grid-cols-[140px_minmax(0,1fr)] md:items-baseline">
      <dt className="text-xs text-fg-neutral-muted">{label}</dt>
      <dd className="min-w-0 font-medium text-fg-neutral">{children}</dd>
    </div>
  )
}

// What the alerted object's author declared about its service, as the server read it when the investigation started
// (chart serviceKnowledge.enabled). Drawn above the report under its own label, as text: it is neither the model's
// words nor a conclusion, and a runbook alone is a link. The floating chat is not given it.
export function InvestigationServiceContext({ context }: { context: Declared }) {
  const { t } = useTranslation()
  const labels = {
    owner: t('serviceContext.owner', { defaultValue: 'Owner' }),
    tier: t('serviceContext.tier', { defaultValue: 'Tier' }),
    lifecycle: t('serviceContext.lifecycle', { defaultValue: 'Lifecycle' }),
    runbook: t('serviceContext.runbook', { defaultValue: 'Runbook' }),
  }
  return (
    <section data-testid="investigation-service-context">
      <h3 className="mb-1 text-label-title text-fg-neutral-muted">{t('serviceContext.title', { defaultValue: 'Service context' })}</h3>
      <p className="mb-2 text-xs text-fg-neutral-muted">
        {t('serviceContext.fromObject', { defaultValue: 'Read from the object’s annotations' })}
        {' · '}
        {t('serviceContext.readAt', { time: formatTime(context.read_at), defaultValue: 'As of the investigation, {{time}}' })}
      </p>
      <dl className="space-y-2 [overflow-wrap:anywhere]">
        <Row label={t('serviceContext.target', { defaultValue: 'Target' })}>
          {`${context.target.namespace}/${context.target.name} (${context.target.resource_type})`}
        </Row>
        {(['owner', 'tier', 'lifecycle', 'runbook'] as const).map((field) => {
          const found = context[field]
          if (!found && !context.invalid?.includes(field)) return null
          return (
            <Row key={field} label={labels[field]}>
              {found ? (
                <>
                  {field === 'runbook' ? <ExternalHttpLink url={found.value}>{found.value}</ExternalHttpLink> : <span>{found.value}</span>}
                  {found.source === 'label' && (
                    <span className="ml-2 text-xs font-normal text-fg-neutral-muted">{t('serviceContext.source', { source: found.source, defaultValue: 'from {{source}}' })}</span>
                  )}
                </>
              ) : (
                <span className="font-normal text-fg-warning-contrast">{t('serviceContext.invalid', { defaultValue: 'Not a valid value, or it looks like a credential' })}</span>
              )}
            </Row>
          )
        })}
      </dl>
    </section>
  )
}
