import { useTranslation } from 'react-i18next'
import { BULK_MAX } from '@/utils/bulkRun'
import { ActionButton } from '@/components/ui/ActionButton'

export type BulkAction = 'delete' | 'restart' | 'scale'

export interface BulkButton {
  action: BulkAction
  /** the button's name, in English on every screen language */
  label: string
  allowed: boolean
  /** why it is shut, when it is: what the person lacks */
  reason?: string
}

interface Props {
  count: number
  buttons: readonly BulkButton[]
  onAction: (action: BulkAction) => void
  onClear: () => void
  /** chosen rows the list read now does not hold (another page it has not read, or a row that left the list's state): they are still chosen and the window names them */
  offScreen?: number
}

/**
 * The line above a list that holds what is chosen: how many, the actions of the kind and Clear. Its place is always kept,
 * so the table does not move when a row is chosen; a button the person may not use is shut with the reason.
 */
export function BulkBar({ count, buttons, onAction, onClear, offScreen = 0 }: Props) {
  const { t } = useTranslation()
  const full = count >= BULK_MAX
  return (
    <div className="-my-2 flex min-h-8 flex-wrap items-center gap-2 shrink-0 text-sm" data-testid="bulk-bar">
      {count > 0 && (
        <>
          <span className="font-medium text-fg-neutral tabular-nums" role="status">
            {t('bulk.selected', { defaultValue: '{{count}} selected', count })}
          </span>
          {offScreen > 0 && (
            <span className="text-xs text-fg-neutral-muted" data-testid="bulk-off-screen">
              {t('bulk.offScreen', { defaultValue: '{{count}} not in the rows read now', count: offScreen })}
            </span>
          )}
          {full && <span className="text-fg-warning-contrast">{t('bulk.max', { defaultValue: 'Up to {{max}} at a time', max: BULK_MAX })}</span>}
          {buttons.map((b) => (
            <ActionButton
              key={b.action}
              disabled={!b.allowed}
              title={b.allowed ? undefined : b.reason}
              onClick={() => onAction(b.action)}
              data-testid={`bulk-${b.action}`}
              size="xsmall"
              variant={b.action === 'delete' ? 'criticalWeak' : 'neutralWeak'}
            >
              {b.label}
            </ActionButton>
          ))}
          {buttons.some((b) => !b.allowed) && (
            <span className="text-xs text-fg-neutral-muted">{buttons.find((b) => !b.allowed)?.reason}</span>
          )}
          <ActionButton onClick={onClear} size="xsmall" data-testid="bulk-clear">
            {t('bulk.clear', { defaultValue: 'Clear' })}
          </ActionButton>
        </>
      )}
    </div>
  )
}
