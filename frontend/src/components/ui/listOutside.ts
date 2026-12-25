import type { CSSProperties } from 'react'

const LIST = 260
const EDGE = 16

/** A list placed on the window under its field, above it when there is more room there. viewHeight: the bottom of its
 * room (the Dock's top edge, else the window's); a list above its field still hangs from the window's own bottom. */
export function placeOutside(field: { top: number; bottom: number; left: number; width: number }, viewHeight: number, wide: boolean, windowHeight = viewHeight): { side: 'up' | 'down'; style: CSSProperties } {
  const below = viewHeight - field.bottom - EDGE
  const above = field.top - EDGE
  const side = below < LIST && above > below ? 'up' : 'down'
  return {
    side,
    style: {
      position: 'fixed',
      left: field.left,
      top: side === 'down' ? field.bottom : 'auto',
      bottom: side === 'up' ? windowHeight - field.top : 'auto',
      width: wide ? undefined : field.width,
      minWidth: field.width,
      maxHeight: Math.min(LIST, side === 'down' ? below : above),
    },
  }
}
