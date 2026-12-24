import { useCallback, useEffect, useRef, useState } from 'react'

import { useDebounced } from '../useDebounced'

/**
 * A text typed into a box that is written to the form `ms` after the typing stops, so a key does not run the steps again.
 * `flush` writes what is typed at once (a box calls it when it loses focus, so a press of Apply right after the last key
 * does not leave that key out).
 */
export function useSettledText(value: string, onCommit: (text: string) => void, ms = 300): { text: string; setText: (text: string) => void; flush: () => void } {
  const [text, setText] = useState(value)
  const settled = useDebounced(text, ms)
  const latest = useRef({ text, value, onCommit })
  latest.current = { text, value, onCommit }
  useEffect(() => { setText(value) }, [value])
  useEffect(() => {
    if (settled !== latest.current.value && settled === latest.current.text) latest.current.onCommit(settled)
  }, [settled])
  const flush = useCallback(() => {
    const l = latest.current
    if (l.text !== l.value) l.onCommit(l.text)
  }, [])
  return { text, setText, flush }
}
