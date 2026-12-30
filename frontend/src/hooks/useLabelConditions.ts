import { useCallback, useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { readSelector, writeCondition, type LabelCondition } from '@/utils/labelSelector'

/**
 * The label conditions of a list, kept in the address as ?labels= so a link or a reload opens the same rows. `problem`
 * is an address that cannot be read: its conditions are none and the screen must not show the unfiltered list for it.
 * Other parameters stay as they are.
 */
export function useLabelConditions() {
  const [params, setParams] = useSearchParams()
  const raw = params.get('labels') ?? ''
  const { conditions, problem } = useMemo(() => {
    const read = readSelector(raw)
    const distinct = new Map<string, LabelCondition>((read.conditions ?? []).map((c) => [writeCondition(c), c]))
    return { conditions: [...distinct.values()], problem: read.problem ? raw : null }
  }, [raw])
  const selector = conditions.map(writeCondition).join(',')
  const setConditions = useCallback((next: LabelCondition[]) => {
    setParams((prev) => {
      const out = new URLSearchParams(prev)
      const text = [...new Set(next.map(writeCondition))].join(',')
      if (text) out.set('labels', text)
      else out.delete('labels')
      return out
    }, { replace: true })
  }, [setParams])
  return { conditions, selector, problem, setConditions }
}
