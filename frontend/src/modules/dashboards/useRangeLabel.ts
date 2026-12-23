import { useTranslation } from 'react-i18next'

import { fieldText, shownZone } from './zoneTime'
import { calendarOf, quickOf, type RangeText } from './timeRange'

// a moment (milliseconds since 1970 as a dragged span has them, or an absolute time) is written as the zone's clock shows it
export const timeText = (v: string, zone: string = shownZone()): string => fieldText(v, zone)

/** The words of a range: Last 6 hours for a quick one, else its two times (a moment's as the zone writes it). */
export function useRangeLabel(zone?: string) {
  const { t } = useTranslation()
  return (range: RangeText) => {
    const calendar = calendarOf(range)
    if (calendar) return t(`dashboards.view.calendar.${calendar.key}`)
    const quick = quickOf(range)
    return quick ? t('dashboards.view.last', { span: quick.key }) : t('dashboards.view.customRange', { from: timeText(range.from, zone), to: timeText(range.to, zone) })
  }
}
