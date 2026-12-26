import { useTranslation } from 'react-i18next'

import type { DashboardPlan } from './dashboardPlan'

// What the plan says beside its table: each thing the code changed in the draft and why, and for a whole look which
// signals are on the board and why the others are not. A plan without them draws nothing.
export function DashboardPlanNotes({ plan }: { plan: DashboardPlan }) {
  const { t } = useTranslation()
  const titles = new Map(plan.panels.map((p) => [p.id, p.title || p.id]))
  const { filled = [], checklist } = plan
  return (
    <>
      {checklist && checklist.rows.length > 0 && (
        <p data-testid="dashboard-plan-signals" className="[overflow-wrap:anywhere]">
          {checklist.rows.map((r, i) => (
            <span key={r.signal} data-signal={r.signal} data-state={r.state}>
              {i > 0 && ' · '}
              <span className="font-medium text-fg-neutral">{t(`aiChat.planNotes.signals.${r.signal}`, r.signal)}</span>{' '}
              {t(`aiChat.planNotes.states.${r.state}`, r.state)}
              {r.why && <span className="text-fg-neutral-muted"> ({t(`aiChat.planNotes.reasons.${r.why}`, r.why)})</span>}
            </span>
          ))}
        </p>
      )}
      {checklist && checklist.asked.length > 0 && (
        <div data-testid="dashboard-plan-asked">
          <h4 className="font-medium text-fg-neutral">{t('aiChat.planNotes.asked', 'Asked for and not put')}</h4>
          <ul className="mt-1 flex flex-col gap-0.5">
            {checklist.asked.map((a, i) => (
              <li key={`${a.what}-${i}`} className="[overflow-wrap:anywhere]">
                {a.what}
                {(a.why_code || a.why) && <span className="text-fg-neutral-muted">: {a.why_code ? t(`aiChat.planNotes.reasons.${a.why_code}`, a.why_code) : a.why}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {filled.length > 0 && (
        <div data-testid="dashboard-plan-filled">
          <h4 className="font-medium text-fg-neutral">{t('aiChat.planNotes.filled', 'Completed by Kubeast')}</h4>
          <ul className="mt-1 flex flex-col gap-0.5">
            {filled.map((f, i) => (
              <li key={`${f.code}-${f.panel ?? ''}-${i}`} data-filled={f.code} className="[overflow-wrap:anywhere]">
                {f.panel && <span className="text-fg-neutral-muted">{titles.get(f.panel) ?? f.panel}{f.ref ? ` ${f.ref}` : ''}: </span>}
                {t(`aiChat.planNotes.codes.${f.why === 'slow_series' ? 'slow_series' : f.code}`, { before: f.before ?? '', defaultValue: f.code })}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}
