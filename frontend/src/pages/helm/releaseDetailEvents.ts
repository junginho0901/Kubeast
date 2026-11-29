import type { QueryClient } from '@tanstack/react-query'
import type { HelmHistoryEntry, HelmReleaseDetail } from '@/services/api'
import type { HelmWatchEvent } from '@/services/useHelmWatchList'

// The release page reads the release again on an event of the Helm stream only when the event can change what it
// shows. Each revision is a Secret of its own, and a stream opened again (k8s-service restarted, the page reconnected)
// sends every revision as ADDED: 157 revisions were 157 reads of the detail, its resources and its history, each one
// cancelling the read before it while the server went on with it.

/** A revision as the page shows it. */
export interface ShownRevision {
  revision: number
  status: string
}

/** What the page shows: the detail's newest revision, and the History tab's rows while that tab is open. */
export interface ShownRelease {
  detail?: ShownRevision
  history?: readonly ShownRevision[]
}

/** How long the events that change the page are gathered before one read again. */
export const RELEASE_EVENT_WAIT_MS = 300

/**
 * eventChangesScreen says whether an event about the page's release can change what it shows: a revision above the
 * detail's, the detail's revision with another status or deleted (an uninstall), and with the History tab open a
 * revision its rows do not hold with that status, or one of its rows deleted. With no detail yet it reads.
 */
export function eventChangesScreen(event: HelmWatchEvent, shown: ShownRelease): boolean {
  const { detail, history } = shown
  if (!detail) return true
  const { revision, status } = event.object
  if (event.type === 'DELETED') {
    return revision >= detail.revision || (history?.some((row) => row.revision === revision) ?? false)
  }
  if (revision > detail.revision) return true
  if (revision === detail.revision && status !== detail.status) return true
  return history !== undefined && !history.some((row) => row.revision === revision && row.status === status)
}

/** What the query cache holds of the page's release. */
export function shownRelease(queryClient: QueryClient, namespace: string, name: string, historyOpen: boolean): ShownRelease {
  return {
    detail: queryClient.getQueryData<HelmReleaseDetail>(['helm-release', namespace, name]),
    history: historyOpen ? queryClient.getQueryData<HelmHistoryEntry[]>(['helm-history', namespace, name]) : undefined,
  }
}

export interface ReleaseEventReads {
  onEvent: (event: HelmWatchEvent) => void
  onResync: () => void
  stop: () => void
}

/**
 * releaseEventReads reads the page's queries again for the stream's events that change it, gathered for waitMs, with
 * cancelRefetch false: a read on its way is joined, not cancelled. When one was on its way, the events are judged
 * again on its answer, which may have been read before them, and read once more if they still change the page.
 */
export function releaseEventReads(
  queryClient: QueryClient,
  options: { namespace: string; name: string; shown: () => ShownRelease; waitMs?: number },
): ReleaseEventReads {
  const { namespace, name, shown, waitMs = RELEASE_EVENT_WAIT_MS } = options
  const pageKeys = [['helm-release', namespace, name], ['helm-section', namespace, name], ['helm-history', namespace, name], ['helm-resources', namespace, name]]
  // the list page, when another tab or the route before shows it, shares this key
  const keys = [...pageKeys, ['helm-releases']]
  let pending: HelmWatchEvent[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  const readAgain = (events: HelmWatchEvent[], last: boolean) => {
    const now = shown()
    const still = events.filter((event) => eventChangesScreen(event, now))
    if (stopped || still.length === 0) return
    const joined = keys.some((queryKey) => queryClient.isFetching({ queryKey }) > 0)
    void Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false }))).then(() => {
      if (joined && !last) readAgain(still, true)
    })
  }

  return {
    onEvent(event) {
      const obj = event.object
      if (stopped || obj?.name !== name || obj?.namespace !== namespace) return
      if (!eventChangesScreen(event, shown())) return
      pending.push(event)
      timer ??= setTimeout(() => {
        timer = undefined
        const events = pending
        pending = []
        readAgain(events, false)
      }, waitMs)
    },
    // The stream started over and cannot say what changed meanwhile: this release's queries on screen are read again.
    onResync() {
      if (stopped) return
      for (const queryKey of pageKeys) void queryClient.invalidateQueries({ queryKey })
    },
    stop() {
      stopped = true
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      pending = []
    },
  }
}
