import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Copy } from '@/components/ui/icons'

import { IconButton } from '@/components/ui/IconButton'
import { TagGroup } from '@/components/ui/TagGroup'
import { copyText } from '@/utils/clipboard'
import { formatStep, type CardStatus } from './readModes'

/** The state of a query card's last read, one line on its head: series, time taken, step, or the failure's first line (with a button that copies it). */
export default function QueryCardStatus({ status }: { status: CardStatus | undefined }) {
  const { t } = useTranslation()
  // the error that was copied: a new error is not marked as copied
  const [copiedError, setCopiedError] = useState('')
  if (!status) return null
  if (status.reading) return <span className="min-w-0 truncate text-xs text-fg-neutral-muted" data-testid="panel-query-status">{t('dashboards.edit.qcard.reading')}</span>
  if (status.error) {
    const error = status.error
    const copied = copiedError === error
    const copy = () => { void copyText(error).then((ok) => { if (ok) setCopiedError(error) }) }
    return (
      <span className="flex min-w-0 items-center gap-1">
        <span className="min-w-0 truncate text-xs text-fg-critical" title={error} data-testid="panel-query-status-error">{error}</span>
        <IconButton size="tiny" aria-label={t(copied ? 'dashboards.edit.qcard.errorCopied' : 'dashboards.edit.qcard.copyError')} onClick={copy} data-testid="panel-query-error-copy" icon={copied ? <Check aria-hidden className="h-3.5 w-3.5" /> : <Copy aria-hidden className="h-3.5 w-3.5" />} />
      </span>
    )
  }
  const parts: string[] = []
  if (status.series !== undefined) parts.push(t('dashboards.edit.qcard.series', { count: status.series }))
  if (status.lines !== undefined) parts.push(t('dashboards.edit.qcard.lines', { count: status.lines }))
  if (status.tookMs !== undefined) parts.push(`${status.tookMs} ms`)
  if (status.instant) parts.push(t('dashboards.edit.wb.instant'))
  else if (status.stepSec !== undefined) parts.push(t('dashboards.edit.qcard.step', { step: formatStep(status.stepSec) }))
  if (parts.length === 0) return null
  return <TagGroup items={parts.map((label) => ({ label, truncate: true }))} separator=" · " size="t2" className="min-w-0 flex-nowrap" data-testid="panel-query-status" />
}
