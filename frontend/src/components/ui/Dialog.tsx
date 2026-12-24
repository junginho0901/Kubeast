// Shaped after SEED dialog and bottom-sheet (@seed-design/css 3.7.1, Apache-2.0).
import { useId, useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from '@/components/ui/icons'
// through the old path while screens and their tests still name it
import { ModalOverlay } from '../ModalOverlay'
import { EXIT_MS, usePresence } from './usePresence'
import { useScrollEdges } from './useScrollEdges'
import { useBodyOverflow } from './useBodyOverflow'

export { DialogOverlay } from './DialogOverlay'
export { DialogClose } from './DialogClose'

// Width comes from the size (sm = one or two fields, md = a form, lg = an editor or a checkbox grid); height
// follows the content, up to the screen less a 1rem edge.
// a window of a set height (vh), whose body takes what is left and scrolls inside itself (a list or a table)
const FILL = { 80: 'h-[80vh]', 85: 'h-[85vh]', 90: 'h-[90vh]' } as const
const WIDTH = { sm: 'max-w-md', smd: 'max-w-lg', md: 'max-w-xl', mdl: 'max-w-2xl', lgs: 'max-w-3xl', lg: 'max-w-4xl', wide: 'max-w-5xl', xwide: 'max-w-6xl', full: 'max-w-[calc(100vw-2rem)]', editor: 'max-w-[1800px] h-[calc(100vh-2rem)]' } as const

export interface DialogProps {
  title: ReactNode
  subtitle?: ReactNode
  // a window that is all centred (no X beside the title)
  centerTitle?: boolean
  icon?: ReactNode
  size?: keyof typeof WIDTH
  onClose: () => void
  // false closes the window with its motion; left out, the window is open as long as it is drawn
  open?: boolean
  // while a request runs: no closing by X, Escape or the backdrop
  busy?: boolean
  // false: a progress window with no way out (no X, Escape or backdrop press)
  dismissible?: boolean
  footer: ReactNode
  footerStart?: ReactNode
  // controls in the header, before the X
  headerExtra?: ReactNode
  // false: a press outside does nothing (an editor whose typed work one click must not reach)
  closeOnOverlayClick?: boolean
  children?: ReactNode
  testId?: string
  zIndex?: number
  // the id of the window's message, which a screen reader says with the title as the window opens (W3C APG Dialog)
  describedBy?: string
  // a question to answer (AlertDialog): role alertdialog, no X, a press outside does nothing
  alert?: boolean
  // plain (default): the body scrolls only once it is taller than the window, so a short form's dropdown menus are not
  // clipped. scroll: the body is always the scroll box. fill: the body takes the remaining height and the content
  // picks its own scrolling part (a checkbox grid under fixed fields).
  body?: 'plain' | 'scroll' | 'fill'
  // the window's height in vh, whatever it holds; the body is then 'fill'
  fill?: keyof typeof FILL
  // the window's name where the title alone does not say what it is
  label?: string
  // the floating chat button stays on a narrow window too (a window the chat is asked about)
  keepChat?: boolean
}

const BODY = { plain: 'min-h-0', scroll: 'overflow-y-auto min-h-0 flex-1', fill: 'min-h-0 flex-1 flex flex-col' } as const

export function Dialog({ title, centerTitle, subtitle, icon, size = 'md', onClose, open = true, busy, footer, footerStart, children, testId, body: bodyMode = 'plain', fill, label, keepChat, zIndex, describedBy, alert, dismissible = true, headerExtra, closeOnOverlayClick = true }: DialogProps) {
  const { t } = useTranslation()
  const body = fill ? 'fill' : bodyMode
  const { present, closing } = usePresence(open, EXIT_MS.dialog)
  const titleId = useId()
  const bodyRef = useRef<HTMLDivElement>(null)
  const close = busy || !dismissible ? undefined : onClose
  const scrolls = present && body !== 'fill' && !!children
  useBodyOverflow(bodyRef, present && body === 'plain' && !!children)
  useScrollEdges(bodyRef, 'y', scrolls)
  if (!present) return null
  return (
    <ModalOverlay onClose={close} zIndex={zIndex} closeOnOverlayClick={closeOnOverlayClick && !alert && dismissible} closing={closing}>
      <div
        role={alert ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-busy={!dismissible || undefined}
        aria-label={label}
        aria-labelledby={label ? undefined : titleId}
        aria-describedby={describedBy}
        data-testid={testId}
        data-size={size}
        data-keep-chat={keepChat || undefined}
        className={`w-full ${WIDTH[size]} max-h-[calc(100vh-2rem)] flex flex-col dialog${fill ? ` ${FILL[fill]}` : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog-header">
          <div className={`flex items-start gap-3 min-w-0${centerTitle ? ' flex-1 justify-center text-center' : ''}`}>
            {icon && <span className="flex h-[1.875rem] shrink-0 items-center">{icon}</span>}
            <div className="min-w-0">
              <h2 id={titleId} className="dialog-title">{title}</h2>
              {subtitle && <p className="dialog-description">{subtitle}</p>}
            </div>
          </div>
          {headerExtra && <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-3">{headerExtra}</div>}
          {!alert && dismissible && (
            <button
              type="button"
              onClick={close}
              disabled={busy}
              aria-label={t('common.close', { defaultValue: 'Close' })}
              className="btn-icon hit-area-40"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>
        {children && <div ref={bodyRef} className={`dialog-body ${BODY[body]}`}>{children}</div>}
        {!!(footer || footerStart) && (
          <div className="dialog-footer">
            {footerStart && <div className="mr-auto min-w-0 text-sm text-fg-neutral-muted [overflow-wrap:anywhere]">{footerStart}</div>}
            {footer}
          </div>
        )}
      </div>
    </ModalOverlay>
  )
}
