import { Fragment, useDeferredValue, useMemo, useState } from 'react'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { LinkButton } from '@/components/ui/LinkButton'
import { Card } from '@/components/ui/Card'
import { SearchInput } from '@/components/ui/SearchInput'
import { Table, TableBody, TableHead, Th } from '@/components/ui/Table'
import { TableSkeletonRows } from '@/components/ui/Skeleton'
import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Play, Plus } from '@/components/ui/icons'

import { api } from '@/services/api'
import { useCluster } from '@/contexts/ClusterContext'
import { useConfirm } from '@/services/confirm'
import { ListPager } from '@/components/ui/TablePagination'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { pageOf } from '@/utils/listPages'
import { formatTime, utcTitle } from '@/utils/time'
import './strings'
import { changesOn, changesSomewhere, managesOn } from './access'
import PlaylistEditor from './PlaylistEditor'
import { firstId, playAddress } from './playlistPlayer'
import { playlistsApi, type Playlist, type PlaylistBody, type PlaylistRow } from './playlists'
import { errorText } from './variableState'

const COLUMNS = 7
const ROWS = 20

// The playlists the person may read, searched by name: the cluster, who sees it, how many dashboards and how long each
// stays. Play opens the first dashboard in a kiosk, where the view screen moves on by the playlist's interval (usePlaylistRun); making,
// changing and removing one is offered to a person who may write dashboards on its cluster, and the service decides the
// rest (each write leaves an audit row). The dashboards of a row are read only when it is opened.
export default function PlaylistsTab() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const queryClient = useQueryClient()
  const { currentCluster } = useCluster()
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ playlist: Playlist | null } | null>(null)
  const [error, setError] = useState('')
  const q = useDeferredValue(search.trim())
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  const list = useQuery({
    queryKey: ['dashboards', 'playlists', 'list', q],
    queryFn: ({ signal }) => playlistsApi.list({ q: q || undefined }, signal),
    retry: false,
    staleTime: 15_000,
  })
  const items = list.data?.items ?? []
  const shown = pageOf(items, page, ROWS)
  const one = useQuery({
    queryKey: ['dashboards', 'playlists', 'one', open],
    queryFn: ({ signal }) => playlistsApi.get(open as string, signal),
    enabled: open !== null,
    retry: false,
    staleTime: 15_000,
  })
  const mayMake = useMemo(() => changesSomewhere(me.data), [me.data])
  const myId = me.data?.id
  // who may change one is the service's answer (can_edit); an older one: a shared one any writer, a private one its owner
  const mayChange = (row: PlaylistRow) => changesOn(me.data, row.cluster) && (row.can_edit ?? (row.visibility === 'shared' || row.owner_user_id === myId))

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['dashboards', 'playlists'] })
  const play = async (id: string) => {
    setError('')
    try {
      const pl = await playlistsApi.get(id)
      const first = firstId(pl.items.map((i) => i.dashboard_id))
      if (!first) {
        setError(t('dashboards.playlists.nothingToPlay'))
        return
      }
      navigate(playAddress(first, id))
    } catch (err) {
      setError(t('dashboards.playlists.failed', { reason: errorText(err) }))
    }
  }
  const edit = async (row: PlaylistRow) => {
    setError('')
    try {
      setEditing({ playlist: await playlistsApi.get(row.id) })
    } catch (err) {
      setError(t('dashboards.playlists.failed', { reason: errorText(err) }))
    }
  }
  const remove = async (row: PlaylistRow) => {
    if (!(await confirm({ title: t('dashboards.playlists.deleteTitle'), message: t('dashboards.playlists.deleteMessage', { name: row.name }), confirmLabel: t('dashboards.playlists.deleteConfirm'), danger: true }))) return
    setError('')
    try {
      await playlistsApi.remove(row.id)
      await refresh()
    } catch (err) {
      setError(t('dashboards.playlists.failed', { reason: errorText(err) }))
    }
  }
  const save = async (body: PlaylistBody) => {
    if (editing?.playlist) await playlistsApi.update(editing.playlist.id, body)
    else await playlistsApi.create(body)
    setEditing(null)
    await refresh()
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="playlists-tab">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput
          size="small"
          value={search}
          onValueChange={(v) => { setSearch(v); setPage(1) }}
          placeholder={t('dashboards.playlists.searchList')}
          aria-label={t('dashboards.playlists.searchList')}
          className="min-w-64 flex-1"
          data-testid="playlists-search"
        />
        {mayMake && (
          <ActionButton size="small" prefixIcon={<Plus aria-hidden className="h-4 w-4" />} onClick={() => setEditing({ playlist: null })} data-testid="playlists-new">
            {t('dashboards.playlists.new')}
          </ActionButton>
        )}
      </div>
      {error && <p role="alert" className="text-xs text-fg-critical" data-testid="playlists-error">{error}</p>}
      <Card padding="none" className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="relative min-h-0 flex-1 overflow-auto">
          <Table data-testid="playlists-table">
            <TableHead className="bg-bg-layer-default">
              <tr>
                <Th scope="col">{t('dashboards.playlists.colName')}</Th>
                <Th scope="col">{t('dashboards.list.colCluster')}</Th>
                <Th scope="col">{t('dashboards.list.colVisibility')}</Th>
                <Th scope="col">{t('dashboards.playlists.colItems')}</Th>
                <Th scope="col">{t('dashboards.playlists.colInterval')}</Th>
                <Th scope="col">{t('dashboards.list.colUpdated')}</Th>
                <Th scope="col"><span className="sr-only">{t('dashboards.playlists.colActions')}</span></Th>
              </tr>
            </TableHead>
            <TableBody divided={false}>
              {shown.rows.map((p) => (
                <Fragment key={p.id}>
                  <tr className="border-t border-stroke-neutral-subtle text-fg-neutral" data-testid="playlists-row">
                    <td className="px-4 py-3 font-medium">{p.name}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted">{p.cluster === '*' ? t('dashboards.list.anyCluster') : p.cluster}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted">
                      {p.visibility === 'shared' ? t('dashboards.list.shared') : t('dashboards.list.private')}
                      {p.visibility === 'shared' && p.edit_access === 'owner' && <Badge className="ml-2" title={t('dashboards.viewOnly.playlistHint')} data-testid="playlists-view-only">{t('dashboards.viewOnly.mark')}</Badge>}
                    </td>
                    <td className="px-4 py-3 text-fg-neutral-muted">{p.items}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted">{t('dashboards.playlists.seconds', { count: p.interval_seconds })}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted" title={utcTitle(p.updated_at)}>{formatTime(p.updated_at)}</td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex flex-wrap justify-end gap-2">
                        <ActionButton size="xsmall" onClick={() => void play(p.id)} data-testid="playlists-play">
                          <Play aria-hidden className="h-3.5 w-3.5" />
                          {t('dashboards.playlists.play')}
                        </ActionButton>
                        <ActionButton size="xsmall" aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)} data-testid="playlists-open">
                          {open === p.id ? t('dashboards.playlists.hide') : t('dashboards.playlists.show')}
                        </ActionButton>
                        {mayChange(p) && (
                          <>
                            <ActionButton size="xsmall" onClick={() => void edit(p)} data-testid="playlists-edit">{t('dashboards.playlists.edit')}</ActionButton>
                            <ActionButton size="xsmall" variant="criticalWeak" onClick={() => void remove(p)} data-testid="playlists-delete">{t('dashboards.playlists.delete')}</ActionButton>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                  {open === p.id && (
                    <tr className="border-t border-stroke-neutral-subtle bg-bg-layer-basement/40" data-testid="playlists-detail">
                      <td colSpan={COLUMNS} className="px-4 py-3 text-fg-neutral-muted">
                        {one.isLoading ? t('dashboards.playlists.loadingOne') : one.error ? t('dashboards.playlists.failed', { reason: errorText(one.error) }) : (
                          <>
                            {one.data?.items.length === 0 && <p className="text-fg-neutral-muted">{t('dashboards.playlists.noItems')}</p>}
                            <ol className="list-decimal pl-5">
                              {one.data?.items.map((i, at) => (
                                <li key={`${i.dashboard_id}-${at}`}>
                                  <LinkButton to={`/dashboards/${encodeURIComponent(i.dashboard_id)}`}>{i.title}</LinkButton>
                                  {i.folder ? <span className="text-fg-neutral-muted"> · {i.folder}</span> : null}
                                </li>
                              ))}
                            </ol>
                            {(one.data?.hidden ?? 0) > 0 && <p className="mt-1 text-xs text-fg-neutral-muted">{t('dashboards.playlists.hidden', { count: one.data?.hidden })}</p>}
                            {(one.data?.gone ?? 0) > 0 && <p className="mt-1 text-xs text-fg-neutral-muted">{t('dashboards.playlists.gone', { count: one.data?.gone })}</p>}
                          </>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
              {!list.isLoading && items.length === 0 && (
                <TableEmptyRow colSpan={COLUMNS} resource="playlists" searching={!!q} error={list.error ?? undefined} onRetry={() => void list.refetch()}>
                  {list.error ? undefined : !q ? t('common.none', 'None') : undefined}
                </TableEmptyRow>
              )}
              {list.isLoading && (
                <TableSkeletonRows columns={COLUMNS} label={t('dashboards.playlists.loading')} />
              )}
            </TableBody>
          </Table>
        </div>
        {list.data?.more && <p className="border-t border-stroke-neutral-muted px-4 py-2 text-xs text-fg-neutral-muted" data-testid="playlists-more">{t('dashboards.playlists.more', { rows: items.length.toLocaleString() })}</p>}
        <ListPager currentPage={shown.page} totalPages={shown.pages} total={items.length} counted={!list.isLoading} rowsPerPage={ROWS} showPageSize={false} endsPage onPageChange={setPage} testId="playlists-pager" />
      </Card>
      {editing && (
        <PlaylistEditor
          playlist={editing.playlist}
          cluster={currentCluster || '*'}
          ownerOnlyLocked={!!editing.playlist && editing.playlist.owner_user_id !== myId}
          maySetAccess={!editing.playlist || editing.playlist.owner_user_id === myId || managesOn(me.data, editing.playlist.cluster)}
          onSave={save}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  )
}
