import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { Card } from '@/components/ui/Card'
import { TextField } from '@/components/ui/TextField'
import { useConfirm } from '@/services/confirm'
import { canEditOr } from '../access'
import { libraryPanelsApi, inUseCount, panelFromLibrary, type LibraryPanelRow } from '../libraryPanels'
import type { Panel } from '../model'
import { errorText } from '../variableState'
import { refusedViewOnlyBy } from '../writes'
import { useDebounced } from './useDebounced'

interface Props {
  onPick: (panel: Panel) => void
  onClose: () => void
}

// The library panels the person may read, found by name: one is taken into the dashboard as a linked panel, where it
// is the library panel's (its use count shown), and one nobody uses is deleted here. A panel in use is not deleted.
export default function LibraryPicker({ onPick, onClose }: Props) {
  const { t } = useTranslation()
  const confirm = useConfirm()
  const queryClient = useQueryClient()
  const [text, setText] = useState('')
  const q = useDebounced(text.trim(), 250)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const list = useQuery({ queryKey: ['dashboards', 'library', q], queryFn: ({ signal }) => libraryPanelsApi.list({ q }, signal) })
  const uses = useQuery({ queryKey: ['dashboards', 'library-uses', open], queryFn: () => libraryPanelsApi.uses(open ?? ''), enabled: open !== null })

  const pick = async (row: LibraryPanelRow) => {
    setBusy(`use:${row.id}`)
    setError('')
    try {
      onPick(panelFromLibrary(await libraryPanelsApi.get(row.id)))
    } catch (err) {
      setError(t('dashboards.library.failed', { reason: errorText(err) }))
      setBusy('')
    }
  }
  const remove = async (row: LibraryPanelRow) => {
    if (!(await confirm({ title: t('dashboards.library.deleteTitle'), message: t('dashboards.library.deleteMessage', { name: row.name }), confirmLabel: t('dashboards.library.deleteConfirm'), danger: true }))) return
    setBusy(`delete:${row.id}`)
    setError('')
    try {
      await libraryPanelsApi.remove(row.id)
      await queryClient.invalidateQueries({ queryKey: ['dashboards', 'library'] })
    } catch (err) {
      const n = inUseCount(err)
      // "view only" turned on since the list was read: said in the console's words, and the list is read again
      const viewOnly = refusedViewOnlyBy(err)
      if (viewOnly) void queryClient.invalidateQueries({ queryKey: ['dashboards', 'library'] })
      setError(n !== null ? t('dashboards.library.inUse', { count: n }) : t('dashboards.library.failed', { reason: viewOnly ? t('dashboards.viewOnly.libraryDelete') : errorText(err) }))
    } finally {
      setBusy('')
    }
  }

  return (
    <Dialog
      size="lg"
      title={t('dashboards.library.pickTitle')}
      onClose={onClose}
      busy={busy !== ''}
      testId="library-picker"
      footer={<ActionButton size="small" className="hit-area-40" onClick={onClose}>{t('common.close', { defaultValue: 'Close' })}</ActionButton>}
    >
      <div className="flex flex-col gap-3">
        <TextField className="w-full min-w-0" value={text} onChange={(e) => setText(e.target.value)} placeholder={t('dashboards.library.search')} aria-label={t('dashboards.library.search')} data-testid="library-search" />
        {error && <p role="alert" className="text-xs text-fg-critical" data-testid="library-error">{error}</p>}
        {list.isLoading && <LoadingSection size={24} label={t('dashboards.library.loading')} />}
        {list.isError && <ResultSection size="small" tone="critical" title={t('dashboards.library.failed', { reason: errorText(list.error) })} />}
        {list.data && list.data.items.length === 0 && <ResultSection size="small" title={t('dashboards.library.none')} data-testid="library-none" />}
        <ul className="flex flex-col gap-2">
          {list.data?.items.map((row) => (
            <Card as="li" key={row.id} padding="sm" data-testid="library-row">
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-fg-neutral">{row.name}</p>
                  <p className="text-xs text-fg-neutral-muted">{row.kind}{row.folder ? ` · ${row.folder}` : ''} · {t('dashboards.library.uses', { count: row.uses })}</p>
                </div>
                {row.uses > 0 && (
                  <ActionButton size="xsmall" onClick={() => setOpen(open === row.id ? null : row.id)} aria-expanded={open === row.id}>{t('dashboards.library.usedBy')}</ActionButton>
                )}
                <ActionButton size="xsmall" onClick={() => void pick(row)} loading={busy === `use:${row.id}`} disabled={busy !== ''} data-testid="library-use">{t('dashboards.library.use')}</ActionButton>
                {canEditOr(row, true) && (
                  <ActionButton size="xsmall" variant="criticalWeak" onClick={() => void remove(row)} loading={busy === `delete:${row.id}`} disabled={busy !== ''} data-testid="library-delete">{t('dashboards.library.delete')}</ActionButton>
                )}
              </div>
              {open === row.id && uses.data && (
                <ul className="mt-2 list-disc pl-5 text-xs text-fg-neutral" data-testid="library-uses">
                  {uses.data.items.map((u) => <li key={`${u.dashboard_id}-${u.panel}`}>{u.title}</li>)}
                  {uses.data.hidden > 0 && <li>{t('dashboards.library.usedByHidden', { count: uses.data.hidden })}</li>}
                </ul>
              )}
            </Card>
          ))}
        </ul>
        {list.data?.more && <p className="text-xs text-fg-neutral-muted">{t('dashboards.library.more')}</p>}
      </div>
    </Dialog>
  )
}
