import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { LayerContext } from '@/hooks/menuLayer'
import { useModalStackEntry } from '@/hooks/useModalStack'
import { firstFocus, keepTabIn, markDialog } from '@/utils/focusables'

export interface DialogOverlayProps {
  children: ReactNode
  onClose?: () => void
  closeOnOverlayClick?: boolean
  // a fixed layer instead of the stack's, e.g. 1400 to open above the floating chat (z 1300)
  zIndex?: number
  // the window's name when it holds no heading (a terminal)
  label?: string
  // the window is animating away: it takes no press or key, and the focus is already back at its opener
  closing?: boolean
  // where the window sits: the middle, or against a side (a side panel)
  placement?: 'center' | 'left' | 'right'
}

const PLACE = {
  center: 'items-center justify-center p-4',
  left: 'items-stretch justify-start',
  right: 'items-stretch justify-end',
} as const

export function DialogOverlay({ children, onClose, closeOnOverlayClick = true, zIndex: layer, label, closing = false, placement = 'center' }: DialogOverlayProps) {
  const mouseDownTargetRef = useRef<EventTarget | null>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const labelAtOpen = useRef(label)
  const { isTop, zIndex: stackZ } = useModalStackEntry(!closing)
  const zIndex = layer ?? stackZ

  useEffect(() => {
    if (closing) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isTop()) return
      // the Escape that closed this window goes no further: once this window has left the stack, the drawer under it
      // (on window) or a window under it (a later listener on document) would read itself as the top one. An Escape
      // that only ends a Korean or Japanese composition closes nothing.
      if (e.key === 'Escape' && onClose && !e.isComposing) { e.stopPropagation(); e.stopImmediatePropagation?.(); onClose() }
      if (e.key === 'Tab' && overlayRef.current) keepTabIn(overlayRef.current, e, document.activeElement)
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose, isTop, closing])

  // read in the first render: an autoFocus control takes the focus before any effect runs
  const [opener] = useState(() => (typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null)))

  // Focus moves into the modal when it opens (unless a control inside already
  // took it, e.g. autoFocus), to the control marked data-initial-focus or the first, and back to the opener when it closes.
  useEffect(() => {
    if (closing) return
    const el = overlayRef.current
    if (el) markDialog(el, labelAtOpen.current)
    if (el && !el.contains(document.activeElement)) firstFocus(el)?.focus()
    return () => { if (opener?.isConnected) opener.focus() }
  }, [closing, opener])

  const layered = (
    <div
      ref={overlayRef}
      data-overlay={placement}
      data-closing={closing ? '' : undefined}
      inert={closing || undefined}
      className={`fixed inset-0 bg-bg-overlay flex ${PLACE[placement]}`}
      style={{ zIndex }}
      onMouseDown={(e) => { mouseDownTargetRef.current = e.target }}
      onClick={(e) => {
        if (!closeOnOverlayClick || !onClose || closing) return
        if (!isTop()) return
        // mousedown과 click 모두 overlay 자체에서 발생했을 때만 닫기
        // (드래그가 모달 안에서 시작돼서 밖으로 빠진 경우 방지)
        if (e.target === e.currentTarget && mouseDownTargetRef.current === e.currentTarget) {
          onClose()
        }
      }}
    >
      <LayerContext.Provider value={zIndex}>{children}</LayerContext.Provider>
    </div>
  )
  // a render to text has no page to portal into
  return typeof document === 'undefined' ? layered : createPortal(layered, document.body)
}
