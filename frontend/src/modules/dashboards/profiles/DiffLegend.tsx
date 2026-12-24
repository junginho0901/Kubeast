import { useTranslation } from 'react-i18next'

import '../strings'
import { tokenColor } from '../format'
import { diffOpacity } from './model'

/**
 * What the colours of a comparison mean: warm where the frame holds more of the second range, cool where less, grey for
 * no change, each in the same four steps the frames use. The text says it too, so the colour is not the only mark.
 */
export default function DiffLegend({ max, compared }: { max: number; compared?: { by: string; a: string; b: string } | null }) {
  const { t } = useTranslation()
  const swatch = (token: string, step: 0 | 1 | 2 | 3 | 4) => (
    <span key={`${token}${step}`} className="inline-block h-3 w-4 rounded-sm" style={{ background: tokenColor(token), opacity: diffOpacity(step) }} aria-hidden="true" />
  )
  const steps = [1, 2, 3, 4] as const
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-neutral-muted" data-testid="profile-diff-legend" aria-label={t('dashboards.profiles.legend')}>
      <li className="flex items-center gap-1" data-testid="profile-diff-legend-down">{steps.map((s) => swatch('state-info', s)).reverse()}<span>{compared ? t('dashboards.profiles.legendDownValue', { value: `${compared.by}=${compared.b}`, defaultValue: 'Less in {{value}}' }) : t('dashboards.profiles.legendDown')}</span></li>
      <li className="flex items-center gap-1" data-testid="profile-diff-legend-same">{swatch('neutral', 0)}<span>{t('dashboards.profiles.legendSame')}</span></li>
      <li className="flex items-center gap-1" data-testid="profile-diff-legend-up">{steps.map((s) => swatch('state-crit', s))}<span>{compared ? t('dashboards.profiles.legendUpValue', { value: `${compared.by}=${compared.b}`, defaultValue: 'More in {{value}}' }) : t('dashboards.profiles.legendUp')}</span></li>
      <li className="text-fg-neutral-muted" data-testid="profile-diff-legend-scale">{t('dashboards.profiles.legendScale', { max: (max * 100).toFixed(2) })}</li>
    </ul>
  )
}
