import { createContext, useContext, useRef, useState, type ReactNode } from 'react'

import { followRowLink, oneClickOf } from './oneClick'
import { ValueMenu, type Anchor } from './ValueMenu'
import { itemCount, type ValueItems } from './valueItems'

/** Where a one-click link of a clicked value goes (the dashboard's `navigate`); none where the view is edited, so a click opens the menu there. Given by WithValueLinks. */
export const ClickNavigate = createContext<((path: string) => void) | undefined>(undefined)

/** The menu a click on a drawn value opens (a span of a state row, a heatmap cell): its items are worked out at the click from the row already held, and a value with none opens nothing. A link marked one click that the menu would draw is followed with no menu. The element the event came to (`currentTarget`) takes the focus back when the menu is closed with Escape or Tab. */
export function useClickMenu(listTestId: string): { show: (at: { clientX: number; clientY: number; currentTarget?: unknown }, items: () => ValueItems, header: ReactNode) => void; menu: ReactNode } {
  const [open, setOpen] = useState<{ items: ValueItems; anchor: Anchor; header: ReactNode } | null>(null)
  const opener = useRef<{ focus?: () => void } | null>(null)
  const navigate = useContext(ClickNavigate)
  const show = (at: { clientX: number; clientY: number; currentTarget?: unknown }, items: () => ValueItems, header: ReactNode) => {
    const found = items()
    if (itemCount(found) === 0) return
    const one = navigate ? oneClickOf(found) : null
    if (one && navigate) {
      followRowLink(one, navigate)
      return
    }
    opener.current = (at.currentTarget as { focus?: () => void } | null | undefined) ?? null
    setOpen({ items: found, anchor: { left: at.clientX, right: at.clientX, top: at.clientY, bottom: at.clientY }, header })
  }
  const close = (restore: boolean) => {
    setOpen(null)
    if (restore) opener.current?.focus?.()
  }
  const menu = open ? <ValueMenu items={open.items} anchor={open.anchor} header={open.header} onClose={close} listTestId={listTestId} /> : null
  return { show, menu }
}
