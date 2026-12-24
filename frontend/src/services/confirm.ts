import { createContext, useCallback, useContext, useEffect, useRef } from 'react'

// In-app confirm window (ConfirmProvider) in place of the browser's
// window.confirm(): same frame, wording and Escape behaviour as the rest.
export interface ConfirmOptions {
  title: string
  message?: string
  confirmLabel?: string
  danger?: boolean
  // red box under the message
  warning?: string
  // amber instead, for a change that can be taken back
  warningTone?: 'caution'
  // the confirm button stays off until this exact text is typed
  typeToConfirm?: string
  // aborted while the window is open, it closes as Cancel does: what it asked about is no longer shown
  signal?: AbortSignal
}

export type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>

export const ConfirmContext = createContext<ConfirmFn | null>(null)

export function useConfirm(): ConfirmFn {
  const confirm = useContext(ConfirmContext)
  if (!confirm) throw new Error('useConfirm needs ConfirmProvider')
  return confirm
}

// The signal of what a screen shows now: aborted when key changes or the screen goes away.
export function useShownSignal(key: string): () => AbortSignal | undefined {
  const shown = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    shown.current = controller
    return () => controller.abort()
  }, [key])
  return useCallback(() => shown.current?.signal, [])
}
