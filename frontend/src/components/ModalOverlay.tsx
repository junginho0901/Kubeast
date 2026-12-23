import { ReactNode, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { LayerContext } from '@/hooks/menuLayer'
import { useModalStackEntry } from '@/hooks/useModalStack'
import { firstFocus, keepTabIn, markDialog } from '@/utils/focusables'

interface ModalOverlayProps {
  children: ReactNode
  onClose?: () => void
  closeOnOverlayClick?: boolean
  // a fixed layer instead of the stack's, e.g. 1400 to open above the floating chat (z 1300)
  zIndex?: number
  // the window's name when it holds no heading (a terminal)
  label?: string
}

export function ModalOverlay({ children, onClose, closeOnOverlayClick = true, zIndex: layer, label }: ModalOverlayProps) {
  const mouseDownTargetRef = useRef<EventTarget | null>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const labelAtOpen = useRef(label)
  const { isTop, zIndex: stackZ } = useModalStackEntry(true)
  const zIndex = layer ?? stackZ

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isTop()) return
      // the Escape that closed this window goes no further: the drawer under it listens on window and, once this
      // window has left the stack, would read itself as the top one
      if (e.key === 'Escape' && onClose) { e.stopPropagation(); onClose() }
      if (e.key === 'Tab' && overlayRef.current) keepTabIn(overlayRef.current, e, document.activeElement)
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose, isTop])

  // Focus moves into the modal when it opens (unless a control inside already
  // took it, e.g. autoFocus), to the control marked data-initial-focus or the first, and back to the opener when it closes.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    const el = overlayRef.current
    if (el) markDialog(el, labelAtOpen.current)
    if (el && !el.contains(document.activeElement)) firstFocus(el)?.focus()
    return () => { if (opener?.isConnected) opener.focus() }
  }, [])

  return createPortal(
    <div
      ref={overlayRef}
      className="fixed inset-0 bg-black/50 flex items-center justify-center p-4"
      style={{ zIndex }}
      onMouseDown={(e) => { mouseDownTargetRef.current = e.target }}
      onClick={(e) => {
        if (!closeOnOverlayClick || !onClose) return
        if (!isTop()) return
        // mousedown과 click 모두 overlay 자체에서 발생했을 때만 닫기
        // (드래그가 모달 안에서 시작돼서 밖으로 빠진 경우 방지)
        if (e.target === e.currentTarget && mouseDownTargetRef.current === e.currentTarget) {
          onClose()
        }
      }}
    >
      <LayerContext.Provider value={zIndex}>{children}</LayerContext.Provider>
    </div>,
    document.body
  )
}
