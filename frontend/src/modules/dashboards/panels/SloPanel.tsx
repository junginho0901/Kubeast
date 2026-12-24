import { useTranslation } from 'react-i18next'

import { tokenColor } from '../format'
import type { PanelProps } from './common'
import { SelfNote } from './selfRead'
import { sloOf, sloOptions, type SloResult } from './slo'

const TOKEN = { ok: 'neutral', warn: 'state-warn', crit: 'state-crit' } as const

// An SLO panel: how much of the calls succeeded in the range against the objective, and how much of the error budget is
// left. It reads the two range queries the panel holds (A the calls, B the failed ones, by code if they carry one) and asks
// for nothing else; what counts as failed is slo.ts's errorsOf, the rule the service map colours by too.
export default function SloPanel({ panel, result }: PanelProps) {
  const { t } = useTranslation()
  const o = sloOptions(panel)
  const r = sloOf(result.frames, o)
  if (r.state === 'no_data' || r.availability === null || r.remaining === null || r.burn === null) {
    return <SelfNote tone="quiet" text={panel.fieldDefaults?.noValue || t('dashboards.slo.none')} testId="slo-none" />
  }
  return <SloBody r={r as SloResult & { availability: number; remaining: number; burn: number }} objective={o.objective} />
}

const pct = (n: number, digits = 2): string => (Math.round(n * 10 ** digits) / 10 ** digits).toString()

function SloBody({ r, objective }: { r: SloResult & { availability: number; remaining: number; burn: number }; objective: number }) {
  const { t } = useTranslation()
  const state = r.state === 'no_data' ? 'ok' : r.state
  const left = Math.max(0, Math.min(1, r.remaining))
  const color = tokenColor(TOKEN[state])
  const summary = t('dashboards.slo.summary', { availability: pct(r.availability, 3), objective, remaining: pct(r.remaining * 100, 1) })
  return (
    <div className="flex h-full min-h-0 flex-col justify-center gap-2" data-testid="slo-panel" data-state={state} data-remaining={r.remaining}>
      <div className="flex items-baseline gap-2">
        <span className="text-3xl font-semibold" style={{ color }} data-testid="slo-availability">{pct(r.availability, 3)}%</span>
        <span className="text-xs text-fg-neutral-muted">{t('dashboards.slo.availability')} · {t('dashboards.slo.objective', { objective })}</span>
      </div>
      <div role="img" aria-label={summary} data-testid="slo-budget">
        <div className="h-2 w-full rounded bg-bg-neutral-weak"><div className="h-2 rounded" style={{ width: `${left * 100}%`, background: color }} /></div>
        <p className="pt-1 text-xs text-fg-neutral">{t('dashboards.slo.budget')}: {pct(r.remaining * 100, 1)}% {state !== 'ok' && <span data-testid="slo-mark">{state === 'crit' ? '×' : '!'}</span>}</p>
      </div>
      <p className="text-xs text-fg-neutral-muted" data-testid="slo-burn">{t('dashboards.slo.burn', { burn: pct(r.burn, 2) })}</p>
      <p className="text-xs text-fg-neutral-muted">{t('dashboards.slo.calls', { errors: Math.round(r.errors), total: Math.round(r.total) })}</p>
      <span className="sr-only" data-testid="slo-summary">{summary}, {t(`dashboards.slo.state.${state}`)}</span>
    </div>
  )
}
