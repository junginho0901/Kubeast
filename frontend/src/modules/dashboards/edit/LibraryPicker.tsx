import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import { useConfirm } from '@/services/confirm'
import { libraryPanelsApi, inUseCount, panelFromLibrary, type LibraryPanelRow } from '../libraryPanels'
import type { Panel } from '../model'
import { errorText } from '../variableState'
import { inputClass } from './formText'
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
    setBusy(row.id)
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
    setBusy(row.id)
    setError('')
    try {
      await libraryPanelsApi.remove(row.id)
      await queryClient.invalidateQueries({ queryKey: ['dashboards', 'library'] })
    } catch (err) {
      const n = inUseCount(err)
      setError(n !== null ? t('dashboards.library.inUse', { count: n }) : t('dashboards.library.failed', { reason: errorText(err) }))
    } finally {
      setBusy('')
    }
  }

  return (
    <ModalFrame
      size="lg"
      title={t('dashboards.library.pickTitle')}
      onClose={onClose}
      busy={busy !== ''}
      testId="library-picker"
      footer={<button type="button" className={modalButton.cancel} onClick={onClose}>{t('common.close', { defaultValue: 'Close' })}</button>}
    >
      <div className="flex flex-col gap-3">
        <input className={inputClass} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('dashboards.library.search')} aria-label={t('dashboards.library.search')} data-testid="library-search" />
        {error && <p role="alert" className="text-xs text-notice-text-failed" data-testid="library-error">{error}</p>}
        {list.isLoading && <p className="text-xs text-slate-400">{t('dashboards.library.loading')}</p>}
        {list.isError && <p role="alert" className="text-xs text-notice-text-failed">{t('dashboards.library.failed', { reason: errorText(list.error) })}</p>}
        {list.data && list.data.items.length === 0 && <p className="text-sm text-slate-400" data-testid="library-none">{t('dashboards.library.none')}</p>}
        <ul className="flex flex-col gap-2">
          {list.data?.items.map((row) => (
            <li key={row.id} className="rounded-lg border border-hairline bg-slate-800 p-2" data-testid="library-row">
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-ink">{row.name}</p>
                  <p className="text-xs text-slate-400">{row.kind}{row.folder ? ` · ${row.folder}` : ''} · {t('dashboards.library.uses', { count: row.uses })}</p>
                </div>
                {row.uses > 0 && (
                  <button type="button" className="btn-row" onClick={() => setOpen(open === row.id ? null : row.id)} aria-expanded={open === row.id}>{t('dashboards.library.usedBy')}</button>
                )}
                <button type="button" className="btn btn-primary text-xs" onClick={() => void pick(row)} disabled={busy !== ''} data-testid="library-use">{t('dashboards.library.use')}</button>
                <button type="button" className="btn-row-danger" onClick={() => void remove(row)} disabled={busy !== ''} data-testid="library-delete">{t('dashboards.library.delete')}</button>
              </div>
              {open === row.id && uses.data && (
                <ul className="mt-2 list-disc pl-5 text-xs text-slate-300" data-testid="library-uses">
                  {uses.data.items.map((u) => <li key={`${u.dashboard_id}-${u.panel}`}>{u.title}</li>)}
                  {uses.data.hidden > 0 && <li>{t('dashboards.library.usedByHidden', { count: uses.data.hidden })}</li>}
                </ul>
              )}
            </li>
          ))}
        </ul>
        {list.data?.more && <p className="text-xs text-slate-400">{t('dashboards.library.more')}</p>}
      </div>
    </ModalFrame>
  )
}
