import { useEffect, useRef } from 'react'

import { isMacPlatform } from '@/hooks/useChatShortcut'
import { opensGoTo } from './keys'

/** The key the window's button shows and `aria-keyshortcuts` names. */
export function goToShortcutNames(mac: boolean): { label: string; aria: string } {
  return mac ? { label: '⌘K', aria: 'Meta+K' } : { label: 'Ctrl+K', aria: 'Control+K' }
}

const dialogOpen = () => typeof document !== 'undefined' && !!document.querySelector(':is([role="dialog"], [role="alertdialog"])[aria-modal="true"]')

/** One keydown listener on window while the layout is on screen; a re-render changes what it reads, not the listener. */
export function useGoToShortcut(enabled: boolean, open: boolean, onOpen: () => void): void {
  const latest = useRef({ enabled, open, onOpen })
  useEffect(() => {
    latest.current = { enabled, open, onOpen }
  })
  useEffect(() => {
    const mac = isMacPlatform()
    const onKey = (e: KeyboardEvent) => {
      const now = latest.current
      if (!opensGoTo(e, { mac, enabled: now.enabled, open: now.open, windowOpen: dialogOpen(), target: e.target as Element | null })) return
      e.preventDefault()
      now.onOpen()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
