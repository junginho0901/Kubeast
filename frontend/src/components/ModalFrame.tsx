import { ReactNode, useId } from 'react'
import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { ModalOverlay } from './ModalOverlay'

// The one frame for create, edit and confirm windows: title row with a close
// button, the body, and a footer with the buttons on the right. Width comes from the size (sm =
// one or two fields, md = a form, lg = an editor or a checkbox grid); height
// follows the content.
const WIDTH = { sm: 'max-w-md', md: 'max-w-xl', lg: 'max-w-4xl', full: 'max-w-[calc(100vw-2rem)]' } as const

interface ModalFrameProps {
  title: ReactNode
  subtitle?: ReactNode
  icon?: ReactNode
  size?: keyof typeof WIDTH
  onClose: () => void
  // while a request runs: no closing by X, Escape or the backdrop
  busy?: boolean
  footer: ReactNode
  footerStart?: ReactNode
  children?: ReactNode
  testId?: string
  zIndex?: number
  // the id of the window's message, which a screen reader says with the title as the window opens (W3C APG Dialog)
  describedBy?: string
  // plain (default): the body grows with its content — a scrolling body would
  // clip a form's dropdown menus. scroll: the body scrolls when the window
  // reaches the screen height. fill: the body takes the remaining height and
  // the content picks its own scrolling part (a checkbox grid under fixed fields).
  body?: 'plain' | 'scroll' | 'fill'
}

const BODY = { plain: '', scroll: 'overflow-y-auto min-h-0 flex-1', fill: 'min-h-0 flex-1 flex flex-col' } as const

export function ModalFrame({ title, subtitle, icon, size = 'md', onClose, busy, footer, footerStart, children, testId, body = 'plain', zIndex, describedBy }: ModalFrameProps) {
  const { t } = useTranslation()
  const titleId = useId()
  const close = busy ? undefined : onClose
  return (
    <ModalOverlay onClose={close} zIndex={zIndex}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        data-testid={testId}
        className={`w-full ${WIDTH[size]} max-h-[calc(100vh-2rem)] flex flex-col dialog`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog-header">
          <div className="flex items-start gap-3 min-w-0">
            {icon}
            <div className="min-w-0">
              <h2 id={titleId} className="dialog-title">{title}</h2>
              {subtitle && <p className="dialog-description">{subtitle}</p>}
            </div>
          </div>
          <button
            type="button"
            onClick={close}
            disabled={busy}
            aria-label={t('common.close', { defaultValue: 'Close' })}
            className="btn-icon hit-area-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        {children && <div className={`dialog-body ${BODY[body]}`}>{children}</div>}
        <div className="dialog-footer">
          {footerStart && <div className="mr-auto min-w-0 text-sm text-slate-400 [overflow-wrap:anywhere]">{footerStart}</div>}
          {footer}
        </div>
      </div>
    </ModalOverlay>
  )
}
