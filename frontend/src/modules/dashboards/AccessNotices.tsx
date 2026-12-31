import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { formatTime } from '@/utils/time'
import { adminApi } from './adminApi'
import type { AccessNote } from './model'
import { reasonOf } from './writes'

interface Props {
  id: string
  // told to an administrator who opened it
  until?: string
  // told to its owner
  opened?: AccessNote[]
  transferred?: AccessNote
}

/** What the service tells of an administrator's access and of the last change of owner, over the dashboard's title. */
export default function AccessNotices({ id, until, opened, transferred }: Props) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const name = (n: AccessNote) => n.by.name || n.by.email || t(n.name_unread ? 'dashboards.access.unreadName' : 'dashboards.permissions.deletedUser')
  const end = async () => {
    setBusy(true)
    setFailed('')
    try {
      await adminApi.endAccess(id)
    } catch (err) {
      setFailed(reasonOf(err))
      setBusy(false)
      return
    }
    queryClient.removeQueries({ queryKey: ['dashboards', 'one', id] })
    navigate('/dashboards')
  }
  const minutes = until ? Math.max(0, Math.round((Date.parse(until) - Date.now()) / 60_000)) : 0
  return (
    <>
      {until && (
        <p role="status" className="flex flex-wrap items-center gap-2 text-xs text-fg-warning-contrast" data-testid="dashboard-admin-viewing">
          <span>{t('dashboards.access.viewing', { hours: Math.floor(minutes / 60), minutes: minutes % 60 })}</span>
          <ActionButton size="small" loading={busy} disabled={busy} onClick={() => void end()} data-testid="dashboard-end-access">{t('dashboards.access.end')}</ActionButton>
          {failed && <span role="alert" className="text-fg-critical">{t('dashboards.permissions.writeFailed', { reason: failed })}</span>}
        </p>
      )}
      {opened?.map((n) => (
        <p key={`${n.by.id}/${n.at}`} role="status" className="text-xs text-fg-warning-contrast" data-testid="dashboard-admin-opened">
          {t('dashboards.access.openedBy', { name: name(n), at: formatTime(n.at), until: n.until ? formatTime(n.until) : '-' })}
        </p>
      ))}
      {transferred && <p className="text-xs text-fg-neutral-muted" data-testid="dashboard-transferred">{t('dashboards.access.transferredBy', { name: name(transferred), at: formatTime(transferred.at) })}</p>}
    </>
  )
}
