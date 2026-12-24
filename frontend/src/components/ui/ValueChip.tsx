import type { HTMLAttributes } from 'react'
import { useTranslation } from 'react-i18next'
import { Copy } from '@/components/ui/icons'
import { TONE_TEXT, type Tone } from './badgeTone'

type Props = HTMLAttributes<HTMLSpanElement> & {
  mono?: boolean
  /** Colours a value that stands out (this object, a write operation, a secret) */
  tone?: Tone
  /** Adds a copy button; the caller does the copying and says when it is done */
  onCopy?: () => void
  copyLabel?: string
}

export function ValueChip({ mono = false, tone, onCopy, copyLabel, className = '', children, ...rest }: Props) {
  const { t } = useTranslation()
  return (
    <span {...rest} className={`value-chip ${mono ? 'font-mono' : ''} ${tone ? TONE_TEXT[tone] : ''} ${className}`}>
      {children}
      {onCopy && (
        <button type="button" className="btn-icon btn-small ml-1" aria-label={copyLabel ?? t('common.copy', { defaultValue: 'Copy' })} onClick={onCopy}>
          <Copy className="h-3 w-3" />
        </button>
      )}
    </span>
  )
}
