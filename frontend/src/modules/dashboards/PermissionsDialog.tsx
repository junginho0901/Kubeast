import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import Select from '@/components/ui/Select'
import { api } from '@/services/api'
import { useConfirm } from '@/services/confirm'
import { formatTime } from '@/utils/time'
import { adminApi } from './adminApi'
import type { AccessNote } from './model'
import TransferDialog from './TransferDialog'
import { givenRows, grantsApi, onePerPrincipal, widerThan, type GrantRow } from './folders'
import PrincipalPicker, { type Picked } from './PrincipalPicker'
import { useListWrite } from './useListWrite'
import { errorText } from './variableState'
import { visibilityLabel } from './visibilityLabel'
import { failureOf } from './writes'

const LEVELS = ['view', 'edit'] as const

/**
 * Who has a dashboard, and giving it to a person or a team. cluster "*" and a dashboard kept from files take no giving
 * (the service refuses the second; the first opens for an installation's administrator alone).
 */
export default function PermissionsDialog({ id, title, cluster, provisioned = false, hidden = false, transferred, onClose }: { id: string; title: string; cluster: string; provisioned?: boolean; hidden?: boolean; transferred?: AccessNote; onClose: () => void }) {
  const { t } = useTranslation()
  const confirm = useConfirm()
  const access = useQuery({ queryKey: ['dashboards', 'access', id], queryFn: ({ signal }) => grantsApi.access(id, signal), retry: false, staleTime: 0 })
  const { busy, failed, stale, run } = useListWrite()
  // one who may no longer see who has it is shown nothing of what an earlier read answered
  const refused = access.isError && [403, 404].includes(failureOf(access.error).status ?? 0)
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  const [moving, setMoving] = useState(false)
  const data = refused ? undefined : access.data
  // this window gave it away: once the results are closed and there is nothing left to see here, it closes too
  const [moved, setMoved] = useState(false)
  useEffect(() => {
    if (!moved || moving) return
    if (refused) onClose()
    else if (access.isSuccess) setMoved(false)
  }, [moved, moving, refused, access.isSuccess, onClose])
  // the owner's own access from before it was theirs is left out for them alone
  const opened = data?.grants.filter((g) => g.origin === 'admin' && !(g.principal === data.owner.id && g.principal === me.data?.id)) ?? []
  const mayGiveHere = cluster !== '*' && !provisioned
  const nameOf = (g: { kind: string; name?: string; email?: string }) => g.name || g.email || t(g.kind === 'team' ? 'dashboards.permissions.deletedTeam' : 'dashboards.permissions.deletedUser')
  const rows = data ? givenRows(data.grants, Date.now()) : []
  const lines = onePerPrincipal(rows)
  const asks = (name: string, level: string) => confirm({ title: t('dashboards.permissions.giveTitle'), message: t('dashboards.permissions.giveMessage', { name, level: t(`dashboards.permissions.levels.${level}`), title }), confirmLabel: t('dashboards.permissions.giveConfirm'), danger: true })
  const add = async (p: Picked) => {
    if (p.kind === 'everyone') return false
    const kind = p.kind
    // the service compares with the given (share) row alone
    const was = rows.find((g) => g.kind === kind && g.principal === p.principal && g.origin === 'share')?.level ?? ''
    if (!(await asks(p.name, p.level))) return false
    return run(async () => {
      await grantsApi.put(id, kind, p.principal, p.level, was)
      return true
    })
  }
  const change = async (g: GrantRow, level: string) => {
    if (level === g.level) return
    if (widerThan(level, g.level) && !(await asks(nameOf(g), level))) return
    await run(async () => {
      await grantsApi.put(id, g.kind, g.principal, level, g.level)
      return true
    })
  }
  const remove = (g: GrantRow) => run(async () => {
    await grantsApi.remove(id, g.kind, g.principal)
    return true
  })
  return (
    <Dialog
      size="md"
      body="scroll"
      title={t('dashboards.permissions.title')}
      subtitle={title}
      onClose={onClose}
      busy={busy}
      testId="dashboard-permissions"
      footerStart={failed ? <span role="alert" className="text-fg-critical" data-testid="permissions-write-failed">{t('dashboards.permissions.writeFailed', { reason: failed })}</span> : undefined}
      footer={(
        <>
          {/* a dashboard kept from files has its owner in its file */}
          {data && !provisioned && <ActionButton size="small" onClick={() => setMoving(true)} disabled={busy} data-testid="permissions-transfer">{t('dashboards.transfer.open')}</ActionButton>}
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={busy}>{t('common.close', { defaultValue: 'Close' })}</ActionButton>
        </>
      )}
    >
      <div className="flex flex-col gap-3 text-sm">
        {stale && <p role="alert" className="text-xs text-fg-warning-contrast" data-testid="permissions-stale">{t('dashboards.folders.stale')}</p>}
        {hidden && <p role="status" className="text-xs text-fg-warning-contrast" data-testid="permissions-hidden">{t('dashboards.folders.hidden')}</p>}
        {access.isLoading && <p role="status" className="text-xs text-fg-neutral-muted">{t('dashboards.permissions.loading')}</p>}
        {access.isError && (
          <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-fg-critical" data-testid="permissions-unread">
            {t('dashboards.permissions.unread', { reason: errorText(access.error) })}
            <ActionButton size="xsmall" onClick={() => void access.refetch()}>{t('dashboards.view.readRetry')}</ActionButton>
          </p>
        )}
        {data && (
          <>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              <dt className="text-fg-neutral-muted">{t('dashboards.permissions.owner')}</dt>
              <dd data-testid="permissions-owner">{data.owner.name || data.owner.id}{data.owner.email ? ` (${data.owner.email})` : ''}</dd>
              <dt className="text-fg-neutral-muted">{t('dashboards.list.colVisibility')}</dt>
              <dd data-testid="permissions-visibility">{visibilityLabel(t, data.visibility, data.teams)}{data.edit_access === 'owner' ? ` · ${t('dashboards.viewOnly.mark')}` : ''}</dd>
            </dl>
            {transferred && <p className="text-xs text-fg-neutral-muted" data-testid="permissions-transferred">{t('dashboards.access.transferredBy', { name: transferred.name_unread ? t('dashboards.access.unreadName') : nameOf({ kind: 'user', name: transferred.by.name, email: transferred.by.email }), at: formatTime(transferred.at) })}</p>}
            {opened.length > 0 && (
              <section aria-label={t('dashboards.access.history')} data-testid="permissions-admin">
                <h3 className="text-xs font-medium">{t('dashboards.access.history')}</h3>
                <ul className="flex flex-col gap-0.5 text-xs">
                  {opened.map((g) => (
                    <li key={g.principal}>{t('dashboards.access.openedBy', { name: nameOf(g), at: g.created_at ? formatTime(g.created_at) : '-', until: g.expires_at ? formatTime(g.expires_at) : '-' })}</li>
                  ))}
                </ul>
              </section>
            )}
            {data.folder && (
              <section aria-label={t('dashboards.permissions.folderList', { path: data.folder.path })} data-testid="permissions-folder">
                <h3 className="text-xs font-medium">{t('dashboards.permissions.folderList', { path: data.folder.path })}</h3>
                <ul className="flex flex-col gap-0.5 text-xs">
                  {data.folder.lines.map((l) => (
                    <li key={`${l.kind}/${l.principal}`}>{l.kind === 'everyone' ? t('dashboards.permissions.everyone') : nameOf(l)}: {t(`dashboards.permissions.levels.${l.level}`)}</li>
                  ))}
                </ul>
                {data.folder.lines.length === 0 && <p className="text-xs text-fg-neutral-muted">{t('dashboards.folders.noLines')}</p>}
              </section>
            )}
            <section aria-label={t('dashboards.permissions.given')}>
              <h3 className="text-xs font-medium">{t('dashboards.permissions.given')}</h3>
              <ul className="flex flex-col gap-1" data-testid="permissions-given">
                {lines.map((g) => (
                  <li key={`${g.kind}/${g.principal}`} className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{nameOf(g)}{g.email && g.email !== g.name ? ` (${g.email})` : ''}{g.origin === 'transfer' ? ` · ${t('dashboards.permissions.formerOwner')}` : ''}</span>
                    {g.origin === 'share' && mayGiveHere
                      ? <Select size="small" ariaLabel={t('dashboards.permissions.levelOf', { name: nameOf(g) })} value={g.level} disabled={busy} onChange={(v) => void change(g, v)} options={LEVELS.map((x) => ({ value: x, label: t(`dashboards.permissions.levels.${x}`) }))} testId={`permissions-level-${g.principal}`} />
                      : <span className="text-xs text-fg-neutral-muted">{t(`dashboards.permissions.levels.${g.level}`)}</span>}
                    <ActionButton size="xsmall" disabled={busy} onClick={() => void remove(g)} aria-label={t('dashboards.permissions.removeOf', { name: nameOf(g) })} data-testid={`permissions-remove-${g.principal}`}>{t('dashboards.permissions.remove')}</ActionButton>
                  </li>
                ))}
              </ul>
              {rows.length === 0 && <p className="text-xs text-fg-neutral-muted" data-testid="permissions-nobody">{t('dashboards.permissions.notGiven')}</p>}
            </section>
            {mayGiveHere
              ? <PrincipalPicker levels={LEVELS} busy={busy} onAdd={add} />
              : <p className="text-xs text-fg-neutral-muted" data-testid="permissions-no-giving">{t(provisioned ? 'dashboards.permissions.provisioned' : 'dashboards.permissions.everyCluster')}</p>}
            <p className="text-xs text-fg-neutral-muted">{t('dashboards.permissions.cannotRead')}</p>
          </>
        )}
      </div>
      {moving && <TransferDialog targets={[{ id, title }]} keeps={t('dashboards.transfer.keeps')} send={adminApi.transfer} onDone={(gave) => { if (gave) setMoved(true) }} onClose={() => setMoving(false)} />}
    </Dialog>
  )
}
