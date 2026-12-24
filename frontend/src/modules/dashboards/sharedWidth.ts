import { useEffect, useRef, useSyncExternalStore } from 'react'

// The width each panel of a dashboard reads with, so a panel that shares a query reads it with the width of the panel
// it shares from (the same width gives the same step and range, so the two panels send one request). Every drawing of
// the panel that is mounted (the grid's, the enlarged one, the editor's preview) tells its own width, and the width the
// others read with is the widest of them, worked out again when one of them goes.

const widths = new Map<string, Map<symbol, number>>()
const listeners = new Set<() => void>()

const emit = () => listeners.forEach((l) => l())
const subscribe = (onChange: () => void) => {
  listeners.add(onChange)
  return () => { listeners.delete(onChange) }
}

/** The key a dashboard's panel is told by; undefined where the view has no dashboard or the panel shares from none. */
export const sharedWidthKey = (dashboard: string | undefined, panel: string | null): string | undefined => (dashboard !== undefined && panel ? `${dashboard}\u0000${panel}` : undefined)

const widest = (key: string): number | undefined => {
  const own = widths.get(key)
  return own && own.size > 0 ? Math.max(...own.values()) : undefined
}

/** Tells the width the panel reads with while it is drawn (not while it is unmeasured), and takes it back when it goes. */
export function usePublishWidth(key: string | undefined, width: number): void {
  const me = useRef(Symbol('width'))
  useEffect(() => {
    if (key === undefined || width <= 0) return
    const id = me.current
    const own = widths.get(key) ?? new Map<symbol, number>()
    own.set(id, width)
    widths.set(key, own)
    emit()
    return () => {
      const now = widths.get(key)
      if (!now) return
      now.delete(id)
      if (now.size === 0) widths.delete(key)
      emit()
    }
  }, [key, width])
}

/** The width the named panel reads with (the widest drawing of it), or undefined while it tells none. */
export function useSharedWidth(key: string | undefined): number | undefined {
  return useSyncExternalStore(subscribe, () => (key === undefined ? undefined : widest(key)), () => undefined)
}
