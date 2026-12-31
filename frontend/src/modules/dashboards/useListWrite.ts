import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { isRefreshKey } from './queries'
import { failureOf, reasonOf } from './writes'

/**
 * One write of a permission list at a time. Another's change is said as such: the service refuses a line that is no
 * longer as it was shown (line_changed), or `write` answers false and sends nothing. Either way the lists are read again.
 */
export function useListWrite() {
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const [stale, setStale] = useState(false)
  const run = async (write: () => Promise<boolean>) => {
    setBusy(true)
    setFailed('')
    setStale(false)
    let done = false
    try {
      done = await write()
      setStale(!done)
    } catch (err) {
      if (failureOf(err).code === 'line_changed') setStale(true)
      else setFailed(reasonOf(err))
    }
    setBusy(false)
    // who may see changes no panel's value: the reads of the stores are left alone
    await queryClient.invalidateQueries({ queryKey: ['dashboards'], predicate: (q) => !isRefreshKey(q.queryKey) })
    return done
  }
  return { busy, failed, stale, run }
}
