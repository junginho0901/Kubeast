import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import Select from '@/components/ui/Select'
import { useConfirm } from '@/services/confirm'
import { canonicalFolder, foldersApi, foldersKey, listAbove, widerThan, type FolderList, type ListLine } from './folders'
import PrincipalPicker, { type Picked } from './PrincipalPicker'
import { useListWrite } from './useListWrite'
import { errorText } from './variableState'
import { failureOf } from './writes'

const LEVELS = ['view', 'edit', 'manage'] as const
const linesKey = (l: FolderList) => JSON.stringify(l.lines.map((x) => [x.kind, x.principal, x.level]).sort())

/** A folder's permission list. admin: the person makes and removes lists (an installation's dashboard administrator). */
export default function FolderPermissionsDialog({ path, admin, onClose }: { path: string; admin: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  const confirm = useConfirm()
  const folder = canonicalFolder(path)
  const folders = useQuery({ queryKey: foldersKey, queryFn: ({ signal }) => foldersApi.list(signal), retry: false })
  const summary = folders.data?.find((f) => f.path === folder)
  const list = useQuery({ queryKey: ['dashboards', 'folder', summary?.id ?? ''], queryFn: ({ signal }) => foldersApi.read(summary!.id, signal), enabled: !!summary, retry: false })
  const { busy, failed, stale, run } = useListWrite()
  const [made, setMade] = useState(false)
  // one who may no longer see the list is shown nothing of what an earlier read answered
  const refused = list.isError && [403, 404].includes(failureOf(list.error).status ?? 0)
  const data = summary && !refused ? list.data : undefined
  const nameOf = (l: ListLine) => (l.kind === 'everyone' ? t('dashboards.permissions.everyone') : l.name || l.email || t(l.kind === 'team' ? 'dashboards.permissions.deletedTeam' : 'dashboards.permissions.deletedUser'))
  // manage is view and edit on the dashboards, and the change of this list; everyone never has it
  const widening = (kind: string, name: string, level: string) => {
    if (kind === 'everyone') return t('dashboards.folders.widenEveryone', { level: t(`dashboards.permissions.levels.${level}`) })
    return level === 'manage' ? t('dashboards.folders.widenManage', { name }) : t('dashboards.folders.widenOne', { name, level: t(`dashboards.permissions.levels.${level}`) })
  }
  const asks = (message: string) => confirm({ title: t('dashboards.folders.widenTitle'), message, confirmLabel: t('dashboards.folders.widenConfirm'), danger: true })

  const add = async (p: Picked) => {
    const who = widening(p.kind, p.name, p.level)
    const was = data!.lines.find((l) => l.kind === p.kind && l.principal === p.principal)?.level ?? ''
    if (!(await asks(who))) return false
    return run(async () => {
      await foldersApi.putLine(data!.id, p.kind, p.principal, p.level, was)
      setMade(false)
      return true
    })
  }
  const change = async (l: ListLine, level: string) => {
    if (level === l.level) return
    if (widerThan(level, l.level) && !(await asks(widening(l.kind, nameOf(l), level)))) return
    await run(async () => {
      await foldersApi.putLine(data!.id, l.kind, l.principal, level, l.level)
      setMade(false)
      return true
    })
  }
  const remove = (l: ListLine) => run(async () => {
    await foldersApi.removeLine(data!.id, l.kind, l.principal)
    setMade(false)
    return true
  })
  const removeList = async () => {
    const shown = linesKey(data!)
    if (!(await asks(t(listAbove(folders.data ?? [], folder) ? 'dashboards.folders.removeToAbove' : 'dashboards.folders.removeToEveryone')))) return
    await run(async () => {
      if (linesKey(await foldersApi.read(data!.id)) !== shown) return false
      await foldersApi.remove(data!.id)
      return true
    })
  }
  const makeList = () => run(async () => {
    await foldersApi.create(folder)
    setMade(true)
    return true
  })

  return (
    <Dialog
      size="md"
      body="scroll"
      title={t('dashboards.folders.title')}
      subtitle={folder}
      onClose={onClose}
      busy={busy}
      testId="folder-permissions"
      footerStart={failed ? <span role="alert" className="text-fg-critical" data-testid="folder-write-failed">{t('dashboards.permissions.writeFailed', { reason: failed })}</span> : undefined}
      footer={<ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={busy}>{t('common.close', { defaultValue: 'Close' })}</ActionButton>}
    >
      <div className="flex flex-col gap-3 text-sm">
        <p className="text-xs text-fg-neutral-muted">{t('dashboards.folders.narrows')}</p>
        {stale && <p role="alert" className="text-xs text-fg-warning-contrast" data-testid="folder-stale">{t('dashboards.folders.stale')}</p>}
        {folders.isLoading && <p role="status" className="text-xs text-fg-neutral-muted">{t('dashboards.permissions.loading')}</p>}
        {folders.isError && (
          <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-fg-critical" data-testid="folders-unread">
            {t('dashboards.folders.unread', { reason: errorText(folders.error) })}
            <ActionButton size="xsmall" onClick={() => void folders.refetch()}>{t('dashboards.view.readRetry')}</ActionButton>
          </p>
        )}
        {folders.data && !summary && (
          <div className="flex flex-col items-start gap-2" data-testid="folder-no-list">
            {/* one who is not told of a list (their line was taken) cannot be told there is none */}
            <p className="text-xs text-fg-neutral-muted">{t(!admin ? 'dashboards.folders.unseen' : listAbove(folders.data, folder) ? 'dashboards.folders.noListAbove' : 'dashboards.folders.noList')}</p>
            {admin && <ActionButton size="small" variant="brandSolid" loading={busy} disabled={busy} onClick={() => void makeList()} data-testid="folder-make">{t('dashboards.folders.make')}</ActionButton>}
          </div>
        )}
        {summary && list.isLoading && <p role="status" className="text-xs text-fg-neutral-muted">{t('dashboards.permissions.loading')}</p>}
        {summary && list.isError && (
          <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-fg-critical" data-testid="folder-list-unread">
            {t('dashboards.permissions.unread', { reason: errorText(list.error) })}
            <ActionButton size="xsmall" onClick={() => void list.refetch()}>{t('dashboards.view.readRetry')}</ActionButton>
          </p>
        )}
        {data && (
          <>
            {made && <p role="status" className="text-xs text-fg-neutral-muted">{t('dashboards.folders.made')}</p>}
            {listAbove(folders.data ?? [], folder) && <p className="text-xs text-fg-neutral-muted" data-testid="folder-own-way">{t('dashboards.folders.ownWay')}</p>}
            {typeof data.dashboards === 'number' && <p className="text-xs text-fg-neutral-muted" data-testid="folder-count">{t('dashboards.folders.count', { count: data.dashboards })}</p>}
            <ul className="flex flex-col gap-1" aria-label={t('dashboards.folders.lines')} data-testid="folder-lines">
              {data.lines.map((l) => (
                <li key={`${l.kind}/${l.principal}`} className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{nameOf(l)}{l.email && l.email !== l.name ? ` (${l.email})` : ''}</span>
                  <Select size="small" ariaLabel={t('dashboards.permissions.levelOf', { name: nameOf(l) })} value={l.level} disabled={busy} onChange={(v) => void change(l, v)}
                    options={LEVELS.filter((x) => l.kind !== 'everyone' || x !== 'manage').map((x) => ({ value: x, label: t(`dashboards.permissions.levels.${x}`) }))} testId={`folder-level-${l.principal}`} />
                  <ActionButton size="xsmall" disabled={busy} onClick={() => void remove(l)} aria-label={t('dashboards.permissions.removeOf', { name: nameOf(l) })} data-testid={`folder-remove-${l.principal}`}>{t('dashboards.permissions.remove')}</ActionButton>
                </li>
              ))}
            </ul>
            {data.lines.length === 0 && <p className="text-xs text-fg-neutral-muted" data-testid="folder-no-lines">{t('dashboards.folders.noLines')}</p>}
            <PrincipalPicker levels={LEVELS} everyone={!data.lines.some((l) => l.kind === 'everyone')} busy={busy} onAdd={add} />
            <p className="text-xs text-fg-neutral-muted">{t('dashboards.permissions.cannotRead')}</p>
            {admin && <ActionButton size="small" className="self-start" disabled={busy} onClick={() => void removeList()} data-testid="folder-delete">{t('dashboards.folders.delete')}</ActionButton>}
          </>
        )}
      </div>
    </Dialog>
  )
}
