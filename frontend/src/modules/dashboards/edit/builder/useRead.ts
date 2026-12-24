import { useEffect, useState } from 'react'

/**
 * One read the person asks for by opening a list: it starts at `request()` and again when `key` changes (the words of
 * a debounced search, the metric a label belongs to), and an answer that comes after the key moved on is dropped.
 */
export function useRead<T>(key: string, load: () => Promise<T>, empty: T): { answer: T; loading: boolean; request: () => void } {
  const [wanted, setWanted] = useState(false)
  const [state, setState] = useState<{ key: string; answer: T } | null>(null)
  useEffect(() => {
    if (!wanted) return
    let gone = false
    void load().then((answer) => {
      if (!gone) setState({ key, answer })
    })
    return () => {
      gone = true
    }
    // the key names everything the read depends on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, key])
  const fresh = state?.key === key
  return { answer: state ? state.answer : empty, loading: wanted && !fresh, request: () => setWanted(true) }
}
