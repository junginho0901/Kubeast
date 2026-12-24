import { useMemo } from 'react'

import { reduce } from '../format'

type Reducer = (values: (number | null)[], calc: string) => number | null

/**
 * The legend's value columns: each series reduced by each calculation. Worked out when the answer or the calculations
 * change, never when the pointer moves (a legend that follows the pointer renders the panel at each cell it crosses).
 * `reducer` is the reduction, a parameter so a test can count its calls.
 */
export function useLegendNums(series: ReadonlyArray<{ values: (number | null)[] }>, calcs: readonly string[], reducer: Reducer = reduce): (number | null)[][] {
  const calcKey = calcs.join(',')
  return useMemo(() => {
    const wanted = calcKey === '' ? [] : calcKey.split(',')
    return series.map((s) => wanted.map((c) => reducer(s.values, c)))
  }, [series, calcKey, reducer])
}
