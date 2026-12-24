import { useEffect, useRef } from 'react'

import { isMacPlatform } from '@/hooks/useChatShortcut'
import { SEQUENCE_MS, keyOutcome, typingIn, type Prefix, type Scope, type Shortcut } from './shortcuts'

/**
 * The screen's shortcuts (shortcuts.ts): a key that the table maps and the screen has a handler for runs it. Nothing
 * runs while a window is open (the window has the keys) or a key is typed into a field. A screen that has no handler
 * for a shortcut leaves the key to the browser.
 */
export function useShortcuts(scope: Scope, handlers: Partial<Record<Shortcut, () => void>>, enabled = true): void {
  const latest = useRef(handlers)
  latest.current = handlers
  const armedAt = useRef(0)
  const armedKey = useRef<Prefix | null>(null)
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return
      if (document.querySelector(':is([role="dialog"], [role="alertdialog"])[aria-modal="true"]')) return
      const typing = typingIn(e.target as HTMLElement | null)
      const h = latest.current
      const waiting = Date.now() - armedAt.current < SEQUENCE_MS ? armedKey.current : null
      const out = keyOutcome(waiting, e, scope, typing, (s) => !!h[s], isMacPlatform())
      armedKey.current = out.armed
      armedAt.current = out.armed ? Date.now() : 0
      if (out.armed) return
      const which = out.which
      const run = which ? latest.current[which] : undefined
      if (!run) return
      e.preventDefault()
      run()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [scope, enabled])
}
