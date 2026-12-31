import type { TFunction } from 'i18next'

import { displayValue, formatField, formattedText } from '../format'
import type { FieldConfig } from '../model'

/** The head of a calculation's column: its short label where there is one, else the name the editor gives it. */
export const calcHeadOf = (t: TFunction, calc: string): string => String(t(`dashboards.chart.legendCalc.${calc}`, { defaultValue: String(t(`dashboards.edit.optv.${calc}`, { defaultValue: calc })) }))

/** The cells of one legend entry: each calculation's number, written in the series' unit (`mapped`: by its value mappings and no-value text too), with the number the column sorts by. */
export function legendColsOf(nums: ReadonlyArray<number | null>, field: FieldConfig | undefined, mapped = false): { text: string; num: number | null }[] {
  return nums.map((n) => ({ text: mapped ? displayValue(n, field).text : formattedText(formatField(n, field)), num: n }))
}
