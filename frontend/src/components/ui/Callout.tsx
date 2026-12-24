// Shaped after SEED Design's callout (@seed-design/css 3.7.1, Apache-2.0).
import type { HTMLAttributes, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from '@/components/ui/icons'
import type { CalloutTone } from './calloutTone'
import { CALLOUT_CLASS } from './calloutTone'

export type CalloutProps = Omit<HTMLAttributes<HTMLDivElement>, 'title'> & {
  tone?: CalloutTone
  title?: ReactNode
  icon?: ReactNode
  action?: ReactNode
  onDismiss?: () => void
}

export function Callout({ tone = 'neutral', title, icon, action, onDismiss, className = '', children, ...rest }: CalloutProps) {
  const { t } = useTranslation()
  // a button beside the words is taller than a line of them: they are centred on it
  return (
    <div {...rest} className={['callout', CALLOUT_CLASS[tone], action ? 'items-center' : '', className].filter(Boolean).join(' ')}>
      {icon && <span aria-hidden="true" className={`${action ? '' : 'mt-0.5 '}inline-flex shrink-0 [&>svg]:h-4 [&>svg]:w-4`}>{icon}</span>}
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {title && <div className="callout-title">{title}</div>}
        {children}
      </div>
      {action && <div className="shrink-0">{action}</div>}
      {onDismiss && (
        <button type="button" className="btn-icon btn-small -my-0.5 shrink-0 !text-current" aria-label={t('common.close', { defaultValue: 'Close' })} onClick={onDismiss}>
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}
