import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, X } from 'lucide-react'

import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import { dashboardsApi } from './api'
import { inputClass, iconButtonClass } from './edit/formText'
import { MAX_INTERVAL_SECONDS, MIN_INTERVAL_SECONDS, clampInterval } from './playlistPlayer'
import type { Playlist, PlaylistBody, PlaylistVisibility } from './playlists'
import { useDebounced } from './edit/useDebounced'
import CustomDropdown from '@/components/CustomDropdown'
import { errorText } from './variableState'

const MAX_ITEMS = 50

interface Props {
  // the playlist being changed, null for a new one
  playlist: Playlist | null
  cluster: string
  // another writer of a shared playlist changes its dashboards and its interval only
  ownerOnlyLocked: boolean
  onSave: (body: PlaylistBody) => Promise<void>
  onClose: () => void
}

// A playlist's window: its name, who sees it, the time each dashboard stays and the dashboards in their order, taken
// from the ones the person may read. The dashboards are read when the window opens and when the search changes.
export default function PlaylistEditor({ playlist, cluster, ownerOnlyLocked, onSave, onClose }: Props) {
  const { t } = useTranslation()
  const [name, setName] = useState(playlist?.name ?? '')
  const [visibility, setVisibility] = useState<PlaylistVisibility>(playlist?.visibility ?? 'private')
  const [seconds, setSeconds] = useState(String(playlist?.interval_seconds ?? 60))
  const [items, setItems] = useState(() => (playlist?.items ?? []).map((i) => ({ id: i.dashboard_id, title: i.title })))
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // the read goes out after the typing stops, not on each key
  const q = useDebounced(text.trim(), 250)
  const found = useQuery({
    queryKey: ['dashboards', 'playlists', 'pick', q],
    queryFn: ({ signal }) => dashboardsApi.list({ q: q || undefined }, signal),
    retry: false,
    staleTime: 15_000,
  })
  const secondsNumber = Number(seconds)
  const badInterval = !Number.isInteger(secondsNumber) || secondsNumber < MIN_INTERVAL_SECONDS || secondsNumber > MAX_INTERVAL_SECONDS
  const valid = name.trim() !== '' && !badInterval && items.length <= MAX_ITEMS

  const move = (at: number, by: number) => setItems((l) => {
    const to = at + by
    if (to < 0 || to >= l.length) return l
    const next = [...l]
    ;[next[at], next[to]] = [next[to], next[at]]
    return next
  })
  const save = async () => {
    setBusy(true)
    setError('')
    try {
      await onSave({ name: name.trim(), cluster: playlist?.cluster ?? cluster, visibility, interval_seconds: clampInterval(secondsNumber),
        dashboards: items.map((i) => i.id), ...(playlist ? { version: playlist.version } : {}) })
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }

  return (
    <ModalFrame
      size="lg"
      title={playlist ? t('dashboards.playlists.editTitle') : t('dashboards.playlists.newTitle')}
      onClose={onClose}
      busy={busy}
      testId="playlist-editor"
      footer={(
        <>
          <button type="button" className={modalButton.cancel} onClick={onClose} disabled={busy}>{t('common.cancel', { defaultValue: 'Cancel' })}</button>
          <button type="button" className={modalButton.primary} onClick={() => void save()} disabled={busy || !valid} data-testid="playlist-save">{t('dashboards.playlists.save')}</button>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-xs text-slate-300">
          {t('dashboards.playlists.name')}
          <input className={inputClass} value={name} maxLength={100} disabled={ownerOnlyLocked} onChange={(e) => setName(e.target.value)} data-testid="playlist-name" />
        </label>
        <div className="flex flex-wrap gap-3">
          <div className="flex flex-col gap-1 text-xs text-slate-300">
            <span>{t('dashboards.playlists.visibility')}</span>
            <CustomDropdown
              size="sm"
              className="w-40"
              value={visibility}
              disabled={ownerOnlyLocked}
              onChange={(v) => setVisibility(v as PlaylistVisibility)}
              options={[
                { value: 'private', label: t('dashboards.list.private') },
                { value: 'shared', label: t('dashboards.list.shared') },
              ]}
              ariaLabel={t('dashboards.playlists.visibility')}
              testId="playlist-visibility"
            />
          </div>
          <label className="flex flex-col gap-1 text-xs text-slate-300">
            {t('dashboards.playlists.interval', { min: MIN_INTERVAL_SECONDS })}
            <input className={inputClass} type="number" min={MIN_INTERVAL_SECONDS} max={MAX_INTERVAL_SECONDS} value={seconds} aria-invalid={badInterval} onChange={(e) => setSeconds(e.target.value)} data-testid="playlist-interval" />
          </label>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <div className="flex flex-col gap-2">
            <p className="text-xs text-slate-300">{t('dashboards.playlists.inList', { count: items.length, max: MAX_ITEMS })}</p>
            <ol className="flex flex-col gap-1" data-testid="playlist-items">
              {items.map((it, at) => (
                <li key={`${it.id}-${at}`} className="flex items-center gap-1 rounded-lg border border-hairline bg-slate-800 px-2 py-1 text-xs text-ink">
                  <span className="min-w-0 flex-1 truncate">{it.title || it.id}</span>
                  <button type="button" className={iconButtonClass} aria-label={t('dashboards.playlists.up')} disabled={at === 0} onClick={() => move(at, -1)}><ArrowUp aria-hidden className="h-3.5 w-3.5" /></button>
                  <button type="button" className={iconButtonClass} aria-label={t('dashboards.playlists.down')} disabled={at === items.length - 1} onClick={() => move(at, 1)}><ArrowDown aria-hidden className="h-3.5 w-3.5" /></button>
                  <button type="button" className={iconButtonClass} aria-label={t('dashboards.playlists.removeItem')} onClick={() => setItems((l) => l.filter((_, i) => i !== at))}><X aria-hidden className="h-3.5 w-3.5" /></button>
                </li>
              ))}
            </ol>
            {playlist && (playlist.hidden > 0 || playlist.gone > 0) && (
              <p className="text-xs text-slate-400" data-testid="playlist-hidden">{t('dashboards.playlists.hiddenDropped', { hidden: playlist.hidden, gone: playlist.gone })}</p>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <input className={inputClass} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('dashboards.playlists.search')} aria-label={t('dashboards.playlists.search')} data-testid="playlist-search" />
            {found.isLoading && <p className="text-xs text-slate-400">{t('dashboards.playlists.loadingPick')}</p>}
            {found.isError && <p role="alert" className="text-xs text-notice-text-failed">{t('dashboards.playlists.failed', { reason: errorText(found.error) })}</p>}
            <ul className="flex max-h-64 flex-col gap-1 overflow-auto">
              {found.data?.items.map((d) => (
                <li key={d.id} className="flex items-center gap-2 rounded-lg border border-hairline px-2 py-1 text-xs text-slate-200">
                  <span className="min-w-0 flex-1 truncate">{d.title}</span>
                  <button type="button" className="btn-row" disabled={items.length >= MAX_ITEMS} onClick={() => setItems((l) => [...l, { id: d.id, title: d.title }])} data-testid="playlist-add">{t('dashboards.playlists.add')}</button>
                </li>
              ))}
            </ul>
          </div>
        </div>
        {error && <p role="alert" className="text-xs text-notice-text-failed" data-testid="playlist-error">{t('dashboards.playlists.failed', { reason: error })}</p>}
      </div>
    </ModalFrame>
  )
}
