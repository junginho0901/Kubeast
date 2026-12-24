import { useTranslation } from 'react-i18next'
import { FileSearch } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import type { Tone } from '@/components/ui/badgeTone'
import type { PastInvestigation } from '@/services/api/alertInbox'
import { outcomeText } from '@/utils/investigationResult'
import { formatTime, utcTitle } from '@/utils/time'
import { Divider } from '@/components/ui/Divider'

const outcomeTone: Record<NonNullable<PastInvestigation['outcome']>, Tone> = { cause_found: 'critical', no_fault: 'positive', cannot_tell: 'warning' }

// The same alert's earlier investigations in its window (features.alertInvestigation.pastReports.window; the server
// leaves the list out with the switch off). What a model wrote is drawn as plain text; a report opens through `onOpen`,
// whose read is audited server-side. null: the server could not read them.
export function PastInvestigations({ items, onOpen }: { items: PastInvestigation[] | null; onOpen: (id: string) => void }) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  return (
    <section data-testid="alert-past-section">
      <Divider className="mb-4" />
      <h3 className="mb-1 text-label-title text-fg-neutral-muted">{tr('alertInbox.past.title', 'Past investigations of this alert')}</h3>
      <p className="mb-3 text-xs leading-relaxed text-fg-neutral-subtle">
        {tr('alertInbox.past.note', 'Up to five of the last 30 days, newest first: what the AI concluded then, confirmed by no person. This time the cause may be another.')}
      </p>
      {items === null ? (
        <p className="text-xs text-fg-warning-contrast" data-testid="alert-past-failed">{tr('alertInbox.past.failed', 'The past investigations could not be read.')}</p>
      ) : items.length === 0 ? (
        <p className="text-xs text-fg-neutral-subtle" data-testid="alert-past-none">{tr('common.none', 'None')}</p>
      ) : (
        <ul className="divide-y divide-stroke-neutral-muted text-xs" data-testid="alert-past-list" data-list-bounded="an alert's past investigations, at most five">
          {items.map((p) => (
            <li key={p.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0 sm:grid-cols-[auto_auto_minmax(0,1fr)_auto]" data-testid={`alert-past-${p.id}`}>
              <span className="shrink-0 whitespace-nowrap tabular-nums text-fg-neutral" title={utcTitle(p.received_at)}>{formatTime(p.received_at)}</span>
              {p.outcome
                ? <Badge tone={outcomeTone[p.outcome]} className="shrink-0" data-outcome={p.outcome}>{outcomeText(p.outcome, tr)}</Badge>
                : <span className="shrink-0 text-fg-neutral-subtle">-</span>}
              <span className="min-w-0 flex-1 space-y-0.5">
                {p.causes.map((c, i) => (
                  <span key={i} className="block break-all" data-testid="alert-past-cause">
                    <span className="font-mono text-fg-neutral">{c.resource || '-'}</span>
                    {c.kind && <span className="ml-2 text-fg-neutral-muted">{c.kind}</span>}
                    {c.verified === true && <span className="ml-2 text-fg-neutral-muted">{tr('alertInbox.past.checked', 'Checked by the server')}</span>}
                    {c.verified === false && <span className="ml-2 text-fg-warning-contrast">{tr('investigations.result.notVerifiedBare', 'Not verified')}</span>}
                  </span>
                ))}
                {p.causes_total > p.causes.length && (
                  <span className="block text-fg-neutral-muted">{tr('alertInbox.past.more', '+{{n}} more', { n: p.causes_total - p.causes.length })}</span>
                )}
                {/* a result the server read that names no cause; with no result the outcome's - says it */}
                {p.outcome && p.causes_total === 0 && <span className="block text-fg-neutral-subtle" data-testid="alert-past-no-causes">{tr('common.none', 'None')}</span>}
              </span>
              <ActionButton size="xsmall" onClick={() => onOpen(p.id)} className="shrink-0" data-testid="alert-past-report" prefixIcon={<FileSearch className="w-3.5 h-3.5" />}>
                {tr('investigations.open', 'Report')}
              </ActionButton>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
