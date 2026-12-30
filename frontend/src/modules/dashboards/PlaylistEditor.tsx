import { useState } from 'react'
import { Card } from '@/components/ui/Card'
import { Field } from '@/components/ui/Field'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { IconButton } from '@/components/ui/IconButton'
import Select from '@/components/ui/Select'
import { TextField } from '@/components/ui/TextField'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, X } from '@/components/ui/icons'

import { Dialog } from '@/components/ui/Dialog'
import { ActionButton } from '@/components/ui/ActionButton'
import type { EditAccess } from './access'
import { dashboardsApi } from './api'
import { MAX_INTERVAL_SECONDS, MIN_INTERVAL_SECONDS, clampInterval } from './playlistPlayer'
import type { Playlist, PlaylistBody, PlaylistVisibility } from './playlists'
import { useDebounced } from './edit/useDebounced'
import { errorText } from './variableState'
import ScrollFog from '@/components/ui/ScrollFog'

const MAX_ITEMS = 50

interface Props {
  // the playlist being changed, null for a new one
  playlist: Playlist | null
  cluster: string
  // another writer of a shared playlist changes its dashboards and its interval only
  ownerOnlyLocked: boolean
  // its owner and the cluster's administrators say whether others may change it
  maySetAccess: boolean
  onSave: (body: PlaylistBody) => Promise<void>
  onClose: () => void
}

// A playlist's window: its name, who sees it, the time each dashboard stays and the dashboards in their order, taken
// from the ones the person may read. The dashboards are read when the window opens and when the search changes.
export default function PlaylistEditor({ playlist, cluster, ownerOnlyLocked, maySetAccess, onSave, onClose }: Props) {
  const { t } = useTranslation()
  const [name, setName] = useState(playlist?.name ?? '')
  const [visibility, setVisibility] = useState<PlaylistVisibility>(playlist?.visibility ?? 'private')
  const [access, setAccess] = useState<EditAccess>(playlist?.edit_access ?? 'inherit')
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
        dashboards: items.map((i) => i.id), ...(playlist ? { version: playlist.version } : {}),
        ...(maySetAccess && visibility === 'shared' && access !== (playlist?.edit_access ?? 'inherit') ? { edit_access: access } : {}) })
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }

  return (
    <Dialog
      size="lg"
      title={playlist ? t('dashboards.playlists.editTitle') : t('dashboards.playlists.newTitle')}
      onClose={onClose}
      busy={busy}
      testId="playlist-editor"
      footer={(
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={busy}>{t('common.cancel', { defaultValue: 'Cancel' })}</ActionButton>
          <ActionButton variant="brandSolid" size="small" onClick={() => void save()} disabled={busy || !valid} data-testid="playlist-save">{t('dashboards.playlists.save')}</ActionButton>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        <Field label={t('dashboards.playlists.name')}>
          {(ids) => <TextField {...ids} className="w-full min-w-0" value={name} maxLength={100} disabled={ownerOnlyLocked} onChange={(e) => setName(e.target.value)} data-testid="playlist-name" />}
        </Field>
        <div className="flex flex-wrap gap-3">
          <Field label={t('dashboards.playlists.visibility')}>
            {(ids) => (
              <Select
                id={ids.id}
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
            )}
          </Field>
          {maySetAccess && visibility === 'shared' && (
            <Field label={t('dashboards.viewOnly.others')}>
              {() => (
                <SegmentedControl
                  className="w-fit max-w-full shrink-0"
                  aria-label={t('dashboards.viewOnly.others')}
                  value={access}
                  data-testid="playlist-access"
                  onValueChange={(v) => setAccess(v as EditAccess)}
                  options={[
                    { value: 'inherit', label: t('dashboards.viewOnly.edit'), testId: 'playlist-access-edit' },
                    { value: 'owner', label: t('dashboards.viewOnly.mark'), testId: 'playlist-access-view' },
                  ]}
                />
              )}
            </Field>
          )}
          <Field label={t('dashboards.playlists.interval', { min: MIN_INTERVAL_SECONDS })}>
            {(ids) => <TextField {...ids} type="number" min={MIN_INTERVAL_SECONDS} max={MAX_INTERVAL_SECONDS} value={seconds} aria-invalid={badInterval} onChange={(e) => setSeconds(e.target.value)} data-testid="playlist-interval" />}
          </Field>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <div className="flex flex-col gap-2">
            <p className="text-xs text-fg-neutral-muted">{t('dashboards.playlists.inList', { count: items.length, max: MAX_ITEMS })}</p>
            <ol className="flex flex-col gap-1" data-testid="playlist-items">
              {items.map((it, at) => (
                <Card as="li" key={`${it.id}-${at}`} padding="none" className="flex items-center gap-1 px-2! py-1! text-xs text-fg-neutral">
                  <span className="min-w-0 flex-1 truncate">{it.title || it.id}</span>
                  <IconButton size="tiny" aria-label={t('dashboards.playlists.up')} disabled={at === 0} onClick={() => move(at, -1)} icon={<ArrowUp aria-hidden className="h-3.5 w-3.5" />} />
                  <IconButton size="tiny" aria-label={t('dashboards.playlists.down')} disabled={at === items.length - 1} onClick={() => move(at, 1)} icon={<ArrowDown aria-hidden className="h-3.5 w-3.5" />} />
                  <IconButton size="tiny" aria-label={t('dashboards.playlists.removeItem')} onClick={() => setItems((l) => l.filter((_, i) => i !== at))} icon={<X aria-hidden className="h-3.5 w-3.5" />} />
                </Card>
              ))}
            </ol>
            {playlist && (playlist.hidden > 0 || playlist.gone > 0) && (
              <p className="text-xs text-fg-neutral-muted" data-testid="playlist-hidden">{t('dashboards.playlists.hiddenDropped', { hidden: playlist.hidden, gone: playlist.gone })}</p>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <TextField size="small" className="w-full min-w-0" value={text} onChange={(e) => setText(e.target.value)} placeholder={t('dashboards.playlists.search')} aria-label={t('dashboards.playlists.search')} data-testid="playlist-search" />
            {found.isLoading && <p className="text-xs text-fg-neutral-muted">{t('dashboards.playlists.loadingPick')}</p>}
            {found.isError && <p role="alert" className="text-xs text-fg-critical">{t('dashboards.playlists.failed', { reason: errorText(found.error) })}</p>}
            <ScrollFog as="ul" className="flex max-h-64 flex-col gap-1">
              {found.data?.items.map((d) => (
                <Card as="li" key={d.id} padding="none" className="flex items-center gap-2 px-2! py-1! text-xs text-fg-neutral">
                  <span className="min-w-0 flex-1 truncate">{d.title}</span>
                  <ActionButton size="xsmall" disabled={items.length >= MAX_ITEMS} onClick={() => setItems((l) => [...l, { id: d.id, title: d.title }])} data-testid="playlist-add">{t('dashboards.playlists.add')}</ActionButton>
                </Card>
              ))}
            </ScrollFog>
          </div>
        </div>
        {error && <p role="alert" className="text-xs text-fg-critical" data-testid="playlist-error">{t('dashboards.playlists.failed', { reason: error })}</p>}
      </div>
    </Dialog>
  )
}
