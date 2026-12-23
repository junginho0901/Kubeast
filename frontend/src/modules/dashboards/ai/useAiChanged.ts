import { useCallback, useRef, useState } from 'react'

import { carryChanges, type Change } from './assist'

// What the AI help changed in each panel of the dashboard being edited, by the panel's key. The panel editor's own marks
// go with the editor; this stays until the dashboard is saved or left, so the Save dialog can say what the AI set (E-1:
// the difference before a save).

export interface AiChangedPanel {
  title: string
  changes: Change[]
}

export type AiChangedByPanel = Record<string, AiChangedPanel>

export interface AiApply {
  changes: Change[]
  // the fields the person changed in that editing without the AI: an earlier AI change of one is no longer the AI's
  touched: string[]
}

export function useAiChanged() {
  const [byPanel, setByPanel] = useState<AiChangedByPanel>({})
  const fresh = useRef(0)
  /** An Apply of the panel editor: `key` is the panel's key, none for a new panel. */
  const carry = useCallback((key: string | null, title: string, ai?: AiApply) => {
    if (!ai || (ai.changes.length === 0 && ai.touched.length === 0)) return
    const slot = key ?? `new-${fresh.current++}`
    setByPanel((m) => {
      const changes = carryChanges(m[slot]?.changes ?? [], ai.changes, ai.touched)
      const { [slot]: _earlier, ...rest } = m
      return changes.length > 0 ? { ...rest, [slot]: { title, changes } } : rest
    })
  }, [])
  /** A panel deleted from the dashboard takes its changes with it. */
  const drop = useCallback((key: string) => setByPanel(({ [key]: _gone, ...rest }) => rest), [])
  return { byPanel, carry, drop }
}
