// Shaped after SEED popover (@seed-design/css 3.7.1, Apache-2.0).
import { useCallback, useEffect, useId, useLayoutEffect, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { menuHost, useMenuLayer } from '@/hooks/menuLayer'
import { focusables, firstFocus } from '@/utils/focusables'
import { focusDropped } from '@/utils/focusDrop'
import { useAnchored } from './anchored'
import { OPEN_LIST } from './openList'
import { EXIT_MS, usePresence } from './usePresence'

export interface PopoverProps {
  anchorRef: RefObject<HTMLElement | null>
  onClose: () => void
  open?: boolean
  title?: ReactNode
  'aria-label'?: string
  align?: 'start' | 'center' | 'end'
  className?: string
  testId?: string
  children: ReactNode
}

/** A box of controls opened from a button: not modal; Escape or a press outside closes it. */
export default function Popover(props: PopoverProps) {
  const { present, closing } = usePresence(props.open ?? true, EXIT_MS.menu)
  return present ? <Box {...props} closing={closing} /> : null
}

function Box({ anchorRef, onClose, title, 'aria-label': label, align, className = '', testId, children, closing }: PopoverProps & { closing: boolean }) {
  const layer = useMenuLayer()
  const titleId = useId()
  const { ref, style, side, placed, pressed } = useAnchored({ anchorRef, align, onClose, open: !closing, matchWidth: true })

  const close = useCallback(() => {
    onClose()
    anchorRef.current?.focus()
  }, [onClose, anchorRef])

  useEffect(() => {
    const el = ref.current
    if (!closing && placed && el && !el.contains(document.activeElement)) firstFocus(el)?.focus()
  }, [placed, closing, ref])

  // Closed by a pick (or anything but a press elsewhere) with the focus in it or gone with it: back to the button.
  const giveBack = useCallback((el: HTMLElement | null) => {
    if (pressed.current) return
    if (el?.contains(document.activeElement) || focusDropped(document)) anchorRef.current?.focus()
  }, [anchorRef, pressed])
  useLayoutEffect(() => {
    const el = ref.current
    if (closing) giveBack(el)
    else return () => giveBack(el)
  }, [closing, giveBack, ref])

  // the box is drawn at the end of the page: Tab past its last control (or Shift+Tab before its first) returns to the button
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key !== 'Tab' || !ref.current) return
    const list = focusables(ref.current)
    if (document.activeElement !== list[e.shiftKey ? 0 : list.length - 1]) return
    e.preventDefault()
    close()
  }

  useEffect(() => {
    if (closing) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return
      // a list open inside it closes first
      if (ref.current?.querySelector(OPEN_LIST)) return
      e.stopPropagation()
      close()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [closing, close, ref])

  const layered = (
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      aria-labelledby={!label && title ? titleId : undefined}
      data-testid={testId}
      data-side={side}
      data-closing={closing ? '' : undefined}
      inert={closing || undefined}
      className={`menu menu-float overflow-y-auto ${className}`}
      style={{ zIndex: layer, ...style }}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      {title && <div id={titleId} className="menu-label">{title}</div>}
      {children}
    </div>
  )
  // a render to text has no page to portal into
  return typeof document === 'undefined' ? layered : createPortal(layered, menuHost(anchorRef.current))
}
