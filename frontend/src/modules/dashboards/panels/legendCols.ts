import type { TFunction } from 'i18next'

import { formatValue, formattedText } from '../format'

/** The head of a calculation's column: its short label where there is one, else the name the editor gives it. */
export const calcHeadOf = (t: TFunction, calc: string): string => String(t(`dashboards.chart.legendCalc.${calc}`, { defaultValue: String(t(`dashboards.edit.optv.${calc}`, { defaultValue: calc })) }))

/** The cells of one legend entry: each calculation's number, written in the series' unit, with the number the column sorts by. */
export function legendColsOf(nums: ReadonlyArray<number | null>, unit?: string, decimals?: number | null): { text: string; num: number | null }[] {
  return nums.map((n) => ({ text: formattedText(formatValue(n, unit, decimals)), num: n }))
}
