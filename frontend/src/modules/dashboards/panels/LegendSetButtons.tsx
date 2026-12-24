import { ActionButton } from '@/components/ui/ActionButton'
import { useTranslation } from 'react-i18next'

/** The two buttons beside a legend's search box: every series shown, and the shown and hidden ones swapped (not pressable while every series is shown). */
export default function LegendSetButtons({ onAll, onInvert, canInvert, prefix }: { onAll: () => void; onInvert: () => void; canInvert: boolean; prefix: string }) {
  const { t } = useTranslation()
  return (
    <span className="flex shrink-0 items-center gap-1">
      <ActionButton size="xsmall" title={t('dashboards.chart.legendAllHint')} data-testid={`${prefix}-legend-all`} onClick={onAll}>{t('dashboards.chart.legendAll')}</ActionButton>
      <ActionButton size="xsmall" title={t('dashboards.chart.legendInvertHint')} disabled={!canInvert} data-testid={`${prefix}-legend-invert`} onClick={onInvert}>{t('dashboards.chart.legendInvert')}</ActionButton>
    </span>
  )
}
