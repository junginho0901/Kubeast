import { useCallback, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '@/services/api'
import { usePermission } from '@/hooks/usePermission'
import { savedViewsApi } from '../explore/savedViews/api'
import { READ, WRITE } from '../explore/savedViews/savedViews'
import { errorText } from '../variableState'
import { PINS_STALE_MS, canWritePins, pinnedLabels, setsOf, writePin, type Pin, type PinKind, type PinWrite } from './pins'

/**
 * The log pins of a cluster for the filter list: read once when the list is first opened and kept 60 s per cluster, however
 * many panels ask. A read that fails (a 403 too) says why where the pinned group would be; the filters work without it.
 */
export function usePins(cluster: string | undefined, enabled: boolean) {
  const { has, namespacesOn } = usePermission()
  const queryClient = useQueryClient()
  const canRead = !!cluster && has(READ, cluster)
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30000, enabled: enabled && canRead })
  const key = useMemo(() => ['dashboards', 'logPins', cluster ?? ''], [cluster])
  const read = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => savedViewsApi.pinsList(cluster ?? '', signal),
    enabled: enabled && canRead && !!cluster,
    staleTime: PINS_STALE_MS,
    retry: false,
  })
  const userId = me?.id ?? ''
  // a press before the person is known would not find their own set and would make a second one
  const canWrite = !!cluster && canWritePins(has(WRITE, cluster), !!namespacesOn(cluster)?.length, userId)
  const sets = useMemo(() => setsOf(read.data?.items ?? [], userId), [read.data, userId])
  const labels = useMemo(() => pinnedLabels(sets), [sets])
  const write = useCallback(async (kind: PinKind, pin: Pin, on: boolean): Promise<PinWrite> => {
    if (!cluster) return { ok: false, reason: '' }
    const out = await writePin(savedViewsApi, cluster, userId, kind, pin, on)
    await queryClient.invalidateQueries({ queryKey: key })
    return out
  }, [cluster, userId, queryClient, key])
  return { sets, labels, canWrite, failure: read.isError ? errorText(read.error) : '', loading: read.isFetching && !read.data, write }
}
