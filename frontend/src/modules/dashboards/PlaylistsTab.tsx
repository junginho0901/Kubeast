import { Fragment, useDeferredValue, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Play, Plus, Search } from 'lucide-react'

import { api } from '@/services/api'
import { useCluster } from '@/contexts/ClusterContext'
import { useConfirm } from '@/services/confirm'
import { ListPager } from '@/components/ListPager'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { pageOf } from '@/utils/listPages'
import { formatTime, utcTitle } from '@/utils/time'
import './strings'
import { changesOn, changesSomewhere } from './access'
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
  // a shared playlist is changed by any writer of its cluster, a private one by its owner (the service holds both)
  const mayChange = (row: PlaylistRow) => changesOn(me.data, row.cluster) && (row.visibility === 'shared' || row.owner_user_id === myId)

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
        <div className="relative min-w-64 flex-1">
          <Search aria-hidden className="absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1) }}
            placeholder={t('dashboards.playlists.searchList')}
            aria-label={t('dashboards.playlists.searchList')}
            className="h-10 w-full rounded-lg border border-control bg-slate-700 pl-10 pr-4 text-sm text-ink placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-primary-500"
            data-testid="playlists-search"
          />
        </div>
        {mayMake && (
          <button type="button" className="btn btn-primary flex items-center gap-2" onClick={() => setEditing({ playlist: null })} data-testid="playlists-new">
            <Plus aria-hidden className="h-4 w-4" />
            {t('dashboards.playlists.new')}
          </button>
        )}
      </div>
      {error && <p role="alert" className="text-xs text-notice-text-failed" data-testid="playlists-error">{error}</p>}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-800">
        <div className="relative min-h-0 flex-1 overflow-auto">
          <table className="w-full text-sm" data-testid="playlists-table">
            <thead className="bg-slate-800 text-slate-400">
              <tr className="text-left">
                <th scope="col" className="px-4 py-3">{t('dashboards.playlists.colName')}</th>
                <th scope="col" className="px-4 py-3">{t('dashboards.list.colCluster')}</th>
                <th scope="col" className="px-4 py-3">{t('dashboards.list.colVisibility')}</th>
                <th scope="col" className="px-4 py-3">{t('dashboards.playlists.colItems')}</th>
                <th scope="col" className="px-4 py-3">{t('dashboards.playlists.colInterval')}</th>
                <th scope="col" className="px-4 py-3">{t('dashboards.list.colUpdated')}</th>
                <th scope="col" className="px-4 py-3"><span className="sr-only">{t('dashboards.playlists.colActions')}</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.rows.map((p) => (
                <Fragment key={p.id}>
                  <tr className="border-t border-slate-700 text-slate-100" data-testid="playlists-row">
                    <td className="px-4 py-3 font-medium">{p.name}</td>
                    <td className="px-4 py-3 text-slate-400">{p.cluster === '*' ? t('dashboards.list.anyCluster') : p.cluster}</td>
                    <td className="px-4 py-3 text-slate-400">{p.visibility === 'shared' ? t('dashboards.list.shared') : t('dashboards.list.private')}</td>
                    <td className="px-4 py-3 text-slate-400">{p.items}</td>
                    <td className="px-4 py-3 text-slate-400">{t('dashboards.playlists.seconds', { count: p.interval_seconds })}</td>
                    <td className="px-4 py-3 text-slate-400" title={utcTitle(p.updated_at)}>{formatTime(p.updated_at)}</td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex flex-wrap justify-end gap-2">
                        <button type="button" className="btn-row flex items-center gap-1" onClick={() => void play(p.id)} data-testid="playlists-play">
                          <Play aria-hidden className="h-3.5 w-3.5" />
                          {t('dashboards.playlists.play')}
                        </button>
                        <button type="button" className="btn-row" aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)} data-testid="playlists-open">
                          {open === p.id ? t('dashboards.playlists.hide') : t('dashboards.playlists.show')}
                        </button>
                        {mayChange(p) && (
                          <>
                            <button type="button" className="btn-row" onClick={() => void edit(p)} data-testid="playlists-edit">{t('dashboards.playlists.edit')}</button>
                            <button type="button" className="btn-row-danger" onClick={() => void remove(p)} data-testid="playlists-delete">{t('dashboards.playlists.delete')}</button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                  {open === p.id && (
                    <tr className="border-t border-slate-700 bg-slate-900/40" data-testid="playlists-detail">
                      <td colSpan={COLUMNS} className="px-4 py-3 text-slate-300">
                        {one.isLoading ? t('dashboards.playlists.loadingOne') : one.error ? t('dashboards.playlists.failed', { reason: errorText(one.error) }) : (
                          <>
                            {one.data?.items.length === 0 && <p className="text-slate-400">{t('dashboards.playlists.noItems')}</p>}
                            <ol className="list-decimal pl-5">
                              {one.data?.items.map((i, at) => (
                                <li key={`${i.dashboard_id}-${at}`}>
                                  <Link to={`/dashboards/${encodeURIComponent(i.dashboard_id)}`} className="rounded-sm text-primary-400 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400">{i.title}</Link>
                                  {i.folder ? <span className="text-slate-400"> · {i.folder}</span> : null}
                                </li>
                              ))}
                            </ol>
                            {(one.data?.hidden ?? 0) > 0 && <p className="mt-1 text-xs text-slate-400">{t('dashboards.playlists.hidden', { count: one.data?.hidden })}</p>}
                            {(one.data?.gone ?? 0) > 0 && <p className="mt-1 text-xs text-slate-400">{t('dashboards.playlists.gone', { count: one.data?.gone })}</p>}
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
                <tr><td colSpan={COLUMNS} className="px-4 py-6 text-center text-notice-text-waiting">{t('dashboards.playlists.loading')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {list.data?.more && <p className="border-t border-hairline px-4 py-2 text-xs text-slate-400" data-testid="playlists-more">{t('dashboards.playlists.more', { rows: items.length.toLocaleString() })}</p>}
        <ListPager currentPage={shown.page} totalPages={shown.pages} total={items.length} counted={!list.isLoading} rowsPerPage={ROWS} showPageSize={false} onPageChange={setPage} testId="playlists-pager" />
      </div>
      {editing && (
        <PlaylistEditor
          playlist={editing.playlist}
          cluster={currentCluster || '*'}
          ownerOnlyLocked={!!editing.playlist && editing.playlist.owner_user_id !== myId}
          onSave={save}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  )
}
