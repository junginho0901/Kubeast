import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLocation, useNavigate } from 'react-router-dom'

import { kioskRequested } from '../../utils/kiosk'
import { advance, clampInterval, placeOf, playlistOf } from './playlistPlayer'
import { playlistsApi } from './playlists'

/**
 * Plays the playlist the address names (?playlist=) from the dashboard `current` the screen shows: after the playlist's
 * interval (30 seconds at the least) it moves to the next dashboard the person may read, round to the first. The
 * playlist is read once, not again on focus or on a timer; a failed or empty read plays nothing and the dashboard stays
 * as it is. While the page is hidden nothing moves, and while `paused` (the view is being edited) it does not move on.
 */
export function usePlaylistRun(current: string, paused = false): { playlistId: string | null; playing: boolean } {
  const { search } = useLocation()
  const navigate = useNavigate()
  const playlistId = playlistOf(search)
  const at = placeOf(search)
  const kiosk = kioskRequested(search)
  const playlist = useQuery({
    queryKey: ['dashboards', 'playlists', 'run', playlistId],
    queryFn: ({ signal }) => playlistsApi.get(playlistId as string, signal),
    enabled: playlistId !== null,
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })
  const ids = playlist.data?.items.map((i) => i.dashboard_id)
  const seconds = playlist.data ? clampInterval(playlist.data.interval_seconds) : 0
  const playing = !!ids && ids.length > 1
  useEffect(() => {
    if (!playlistId || !ids || !playing || paused) return
    const timer = window.setInterval(() => {
      const to = advance(ids, current, playlistId, document.hidden, at, kiosk)
      if (to) navigate(to, { replace: true })
    }, seconds * 1000)
    return () => window.clearInterval(timer)
    // ids is a new array each render of the answer; its content is the answer's
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playlistId, current, at, kiosk, seconds, playing, paused, ids?.join(',')])
  return { playlistId, playing }
}
