import { useCallback, useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'

/**
 * The state a list is cut to by its pressed summary card, kept in the address as ?state= so a link or a reload opens the
 * same rows. A value the screen has no card for reads as none. Other parameters stay as they are.
 */
export function useStateParam(allowed: readonly string[]): [string | null, (state: string | null) => void] {
  const [params, setParams] = useSearchParams()
  const raw = params.get('state')
  const key = allowed.join('|')
  const state = useMemo(() => (raw && key.split('|').includes(raw) ? raw : null), [raw, key])
  const set = useCallback((next: string | null) => {
    setParams((prev) => {
      const out = new URLSearchParams(prev)
      if (next) out.set('state', next)
      else out.delete('state')
      return out
    }, { replace: true })
  }, [setParams])
  return [state, set]
}
