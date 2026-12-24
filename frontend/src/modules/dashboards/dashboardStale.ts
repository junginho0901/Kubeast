import { useEffect, useRef, useState } from 'react'

import { dashboardsApi } from './api'
import type { DashboardEnvelope } from './model'

/** What a person sees of a stored dashboard: its content, tags and who may see it (the version alone says nothing of a change). */
const shape = (e: DashboardEnvelope): string => JSON.stringify([e.dashboard.spec, e.dashboard.metadata.tags ?? [], e.visibility, e.teams ?? []])

/** Whether the stored dashboard is a newer one than mine whose content, tags or sharing differ. */
export function changedElsewhere(mine: DashboardEnvelope, stored: DashboardEnvelope): boolean {
  return (stored.dashboard.metadata.version ?? 0) > (mine.dashboard.metadata.version ?? 0) && shape(mine) !== shape(stored)
}

/**
 * Asks the service once each time the person comes back to the tab or window (never at the first load, never while an
 * ask is under way) and says whether another one saved the dashboard meanwhile. A failed ask says nothing.
 */
export function useChangedElsewhere(id: string, mine: DashboardEnvelope): boolean {
  const [changed, setChanged] = useState(false)
  const asking = useRef(false)
  const current = useRef(mine)
  current.current = mine
  useEffect(() => {
    if (!id) return
    const ask = () => {
      if (document.visibilityState !== 'visible' || asking.current) return
      asking.current = true
      dashboardsApi.get(id)
        .then((stored) => setChanged(changedElsewhere(current.current, stored)))
        .catch(() => undefined)
        .finally(() => { asking.current = false })
    }
    document.addEventListener('visibilitychange', ask)
    window.addEventListener('focus', ask)
    return () => {
      document.removeEventListener('visibilitychange', ask)
      window.removeEventListener('focus', ask)
    }
  }, [id])
  return changed
}
