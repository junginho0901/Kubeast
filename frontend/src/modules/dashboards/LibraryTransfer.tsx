import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { adminApi } from './adminApi'
import TransferDialog from './TransferDialog'

/** "Transfer" on a shared library panel or variable's row, where the service says the person may give it another owner. */
export default function LibraryTransfer({ kind, row }: { kind: 'library-panels' | 'library-variables'; row: { id: string; name: string; can_transfer?: boolean } }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  // an open window stays, whatever a later read says of the row: it may be showing what the writes answered
  if (!row.can_transfer && !open) return null
  return (
    <>
      {row.can_transfer && <ActionButton size="xsmall" className="ml-2" onClick={() => setOpen(true)} data-testid="library-transfer">{t('dashboards.transfer.open')}</ActionButton>}
      {open && <TransferDialog targets={[{ id: row.id, title: row.name }]} keeps={t('dashboards.transfer.keepsItem')} send={(id, to) => adminApi.transferItem(kind, id, to)} onClose={() => setOpen(false)} />}
    </>
  )
}
