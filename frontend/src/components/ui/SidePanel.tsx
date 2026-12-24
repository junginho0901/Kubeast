// Shaped after SEED side-panel (@seed-design/css 3.7.1, Apache-2.0).
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { modalOpen } from '@/hooks/useModalStack'
import { firstFocus } from '@/utils/focusables'
import { focusDropped } from '@/utils/focusDrop'
import { X } from '@/components/ui/icons'
import { DialogOverlay } from './DialogOverlay'
import { EXIT_MS, usePresence } from './usePresence'
import { useScrollEdges } from './useScrollEdges'

const WIDTH = { s: 'max-w-[480px]', m: 'max-w-[720px]' } as const

export interface SidePanelProps {
  title?: ReactNode
  description?: ReactNode
  'aria-label'?: string
  side?: 'right' | 'left'
  size?: keyof typeof WIDTH
  // false: the page behind stays usable (no backdrop, no focus trap); Escape closes it from inside
  modal?: boolean
  open?: boolean
  onClose: () => void
  busy?: boolean
  // drawn beside the close button
  headerActions?: ReactNode
  footer?: ReactNode
  children?: ReactNode
  testId?: string
  closeTestId?: string
}

export default function SidePanel(props: SidePanelProps) {
  const { present, closing } = usePresence(props.open ?? true, EXIT_MS.panel)
  if (!present) return null
  return <Panel {...props} closing={closing} />
}

function Panel({ title, description, 'aria-label': label, side = 'right', size = 'm', modal = true, onClose, busy, headerActions, footer, children, testId, closeTestId, closing }: SidePanelProps & { closing: boolean }) {
  const { t } = useTranslation()
  const titleId = useId()
  const bodyRef = useRef<HTMLDivElement>(null)
  useScrollEdges(bodyRef)
  const close = busy ? undefined : onClose
  // a panel beside the page has no window layer to move the focus: in as it opens, back to the opener as it closes
  const panelRef = useRef<HTMLDivElement>(null)
  const [opener] = useState(() => (typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null)))
  useEffect(() => {
    const el = panelRef.current
    if (modal || closing || !el) return
    if (!el.contains(document.activeElement)) firstFocus(el)?.focus()
    return () => { if (opener?.isConnected && (el.contains(document.activeElement) || focusDropped(document))) opener.focus() }
  }, [modal, closing, opener])
  const panel = (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal={modal || undefined}
      aria-label={label}
      aria-labelledby={!label && title ? titleId : undefined}
      data-testid={testId}
      data-side={side}
      className={`side-panel flex h-full w-full flex-col ${WIDTH[size]} ${modal ? '' : `fixed inset-y-0 z-40 ${side === 'right' ? 'right-0' : 'left-0 border-l-0 border-r'}`}`}
      onClick={(e) => e.stopPropagation()}
      // a window or list opened from the panel takes its own Escape first
      onKeyDown={modal ? undefined : (e) => {
        if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing || modalOpen()) return
        if (close) { e.stopPropagation(); close() }
      }}
      data-closing={closing ? '' : undefined}
      inert={closing || undefined}
    >
      <div className="side-panel-header">
        <div className="min-w-0">
          {title && <h2 id={titleId} className="side-panel-title">{title}</h2>}
          {description && <p className="dialog-description">{description}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {headerActions}
          <button type="button" onClick={close} disabled={busy} aria-label={t('common.close', { defaultValue: 'Close' })} className="btn-icon hit-area-40" data-testid={closeTestId}>
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>
      <div ref={bodyRef} className="side-panel-body">{children}</div>
      {footer && <div className="dialog-footer">{footer}</div>}
    </div>
  )
  if (!modal) return panel
  return <DialogOverlay onClose={close} closing={closing} placement={side}>{panel}</DialogOverlay>
}
