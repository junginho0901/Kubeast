import { QueryClient, QueryObserver, type QueryFunctionContext } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HelmHistoryEntry, HelmReleaseDetail } from '@/services/api'
import type { HelmWatchEvent } from '@/services/useHelmWatchList'
import { eventChangesScreen, RELEASE_EVENT_WAIT_MS, releaseEventReads, shownRelease } from './releaseDetailEvents'

// The release page and the Helm stream's events. A stream opened again sends every revision of the release as ADDED;
// with 157 revisions the page read its detail, resources and history 157 times, each read cancelling the one before.
// Now an event reads the page again only when it changes what the page shows, gathered for 300 ms, and a read on its
// way is joined, not cancelled.

const NS = 'kubeast'
const NAME = 'kubeast'

const event = (type: HelmWatchEvent['type'], revision: number, status: string, name = NAME): HelmWatchEvent => ({
  type,
  object: { name, namespace: NS, revision, status, chart: 'kubeast', chartVersion: '0.8.1', appVersion: '0.8.1', updated: '2026-11-29T07:00:00Z' },
})
// what a stream opened again sends: each revision, the newest deployed and the others superseded
const replay = (n: number) => Array.from({ length: n }, (_, i) => event('ADDED', i + 1, i + 1 === n ? 'deployed' : 'superseded'))
const detailOf = (revision: number, status: string): HelmReleaseDetail => ({
  name: NAME, namespace: NS, revision, status, chart: 'kubeast', chartVersion: '0.8.1', appVersion: '0.8.1', updated: '2026-11-29T07:00:00Z', description: 'Upgrade complete',
})
const rowsOf = (n: number): HelmHistoryEntry[] =>
  Array.from({ length: n }, (_, i) => ({ revision: i + 1, status: i + 1 === n ? 'deployed' : 'superseded', chartVersion: '0.8.1', appVersion: '0.8.1', updated: '2026-11-29T07:00:00Z', description: 'Upgrade complete' }))

// The page with its queries on screen: the detail (never stale, as ReleaseDetail keeps it), the Overview's resources
// and, with the History tab open, the history. `server` is what the next read answers; a read waits while `held`.
async function openPage({ historyOpen = false, revisions = 157, detailHeld = false } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const server = { detail: detailOf(revisions, 'deployed'), history: rowsOf(revisions) }
  const reads = { detail: 0, resources: 0, history: 0 }
  const signals: AbortSignal[] = []
  let release: () => void = () => {}
  let held: Promise<void> | undefined
  const hold = () => {
    held = new Promise((resolve) => {
      release = () => {
        held = undefined
        resolve()
      }
    })
  }
  const stops: Array<() => void> = []
  const observe = (queryKey: readonly unknown[], queryFn: (ctx: QueryFunctionContext) => Promise<unknown>, staleTime = 0) => {
    stops.push(new QueryObserver(client, { queryKey, queryFn, staleTime }).subscribe(() => {}))
  }
  if (detailHeld) hold()
  observe(['helm-release', NS, NAME], async ({ signal }) => {
    reads.detail++
    signals.push(signal)
    const answer = { ...server.detail } // answered as the read starts, before an event that comes while it waits
    await held
    return answer
  }, Infinity)
  const observeTheRest = () => {
    observe(['helm-resources', NS, NAME], async () => {
      reads.resources++
      return []
    })
    if (historyOpen) {
      observe(['helm-history', NS, NAME], async () => {
        reads.history++
        return server.history.map((row) => ({ ...row }))
      })
    }
  }
  if (!detailHeld) {
    observeTheRest()
    await vi.advanceTimersByTimeAsync(1)
    Object.assign(reads, { detail: 0, resources: 0, history: 0 })
  }
  const page = releaseEventReads(client, { namespace: NS, name: NAME, shown: () => shownRelease(client, NS, NAME, historyOpen) })
  return {
    client, server, reads, signals, page, hold, observeTheRest,
    release: () => release(),
    send: (events: HelmWatchEvent[]) => events.forEach((e) => page.onEvent(e)),
    shown: () => client.getQueryData<HelmReleaseDetail>(['helm-release', NS, NAME]),
    close: () => {
      page.stop()
      stops.forEach((stop) => stop())
      client.clear()
    },
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('which Helm stream events change the release page', () => {
  const detail = { revision: 157, status: 'deployed' }
  const history = rowsOf(157)
  it.each([
    ['a lower revision, the History tab closed', event('ADDED', 12, 'superseded'), { detail }, false],
    ['the revision shown with the status shown', event('ADDED', 157, 'deployed'), { detail }, false],
    ['a lower revision the History tab holds so', event('ADDED', 12, 'superseded'), { detail, history }, false],
    ['a new revision', event('ADDED', 158, 'pending-upgrade'), { detail }, true],
    ['the revision shown with another status', event('MODIFIED', 157, 'failed'), { detail }, true],
    ['the revision shown deleted', event('DELETED', 157, 'deployed'), { detail }, true],
    ['a lower revision deleted, the History tab closed', event('DELETED', 3, 'superseded'), { detail }, false],
    ['a lower revision deleted that the History tab holds', event('DELETED', 3, 'superseded'), { detail, history }, true],
    ['a lower revision with another status than the History tab holds', event('MODIFIED', 12, 'failed'), { detail, history }, true],
    ['any event while the detail has not come', event('ADDED', 1, 'superseded'), {}, true],
  ])('%s: %s', (_what, e, shown, want) => {
    expect(eventChangesScreen(e, shown)).toBe(want)
  })
})

describe('the release page reading again on the Helm stream', () => {
  it('reads nothing for the 157 revisions a stream opened again sends', async () => {
    for (const historyOpen of [false, true]) {
      const page = await openPage({ historyOpen })
      page.send(replay(157))
      await vi.advanceTimersByTimeAsync(RELEASE_EVENT_WAIT_MS * 3)
      expect(page.reads).toEqual({ detail: 0, resources: 0, history: 0 })
      page.close()
    }
  })

  it('reads nothing for another release of the namespace', async () => {
    const page = await openPage()
    page.send([event('ADDED', 900, 'pending-upgrade', 'other'), event('DELETED', 157, 'deployed', 'other')])
    await vi.advanceTimersByTimeAsync(RELEASE_EVENT_WAIT_MS * 3)
    expect(page.reads).toEqual({ detail: 0, resources: 0, history: 0 })
    page.close()
  })

  it("reads the page once for an upgrade's events and shows the new revision", async () => {
    const page = await openPage({ historyOpen: true })
    page.server.detail = detailOf(158, 'deployed')
    page.server.history = rowsOf(158)
    page.send([event('ADDED', 158, 'pending-upgrade'), event('MODIFIED', 157, 'superseded'), event('MODIFIED', 158, 'deployed')])
    await vi.advanceTimersByTimeAsync(RELEASE_EVENT_WAIT_MS - 1)
    expect(page.reads.detail).toBe(0)
    await vi.advanceTimersByTimeAsync(2)
    expect(page.reads).toEqual({ detail: 1, resources: 1, history: 1 })
    expect(page.shown()?.revision).toBe(158)
    // the same events again (the stream reconnecting) read nothing more
    page.send(replay(158))
    await vi.advanceTimersByTimeAsync(RELEASE_EVENT_WAIT_MS * 3)
    expect(page.reads).toEqual({ detail: 1, resources: 1, history: 1 })
    page.close()
  })

  it('reads the page once when the revision shown changes status or is deleted', async () => {
    for (const e of [event('MODIFIED', 157, 'failed'), event('MODIFIED', 157, 'uninstalled'), event('DELETED', 157, 'deployed')]) {
      const page = await openPage()
      page.send([e])
      await vi.advanceTimersByTimeAsync(RELEASE_EVENT_WAIT_MS + 1)
      expect(page.reads.detail, `${e.type} ${e.object.status}`).toBe(1)
      page.close()
    }
  })

  it('reads the history again for a pruned revision only while the History tab is open', async () => {
    const closed = await openPage()
    closed.send([event('DELETED', 1, 'superseded')])
    await vi.advanceTimersByTimeAsync(RELEASE_EVENT_WAIT_MS + 1)
    expect(closed.reads).toEqual({ detail: 0, resources: 0, history: 0 })
    closed.close()

    const open = await openPage({ historyOpen: true })
    open.server.history = rowsOf(157).slice(1)
    open.send([event('DELETED', 1, 'superseded')])
    await vi.advanceTimersByTimeAsync(RELEASE_EVENT_WAIT_MS + 1)
    expect(open.reads.history).toBe(1)
    open.close()
  })

  it('joins a read on its way without cancelling it, and reads once more when its answer came before the events', async () => {
    const page = await openPage()
    page.hold()
    void page.client.invalidateQueries({ queryKey: ['helm-release', NS, NAME] }) // the Upgrade window's own read again
    await vi.advanceTimersByTimeAsync(1)
    expect(page.reads.detail).toBe(1)
    page.server.detail = detailOf(158, 'deployed')
    page.send([event('ADDED', 158, 'pending-upgrade'), event('MODIFIED', 158, 'deployed')])
    await vi.advanceTimersByTimeAsync(RELEASE_EVENT_WAIT_MS + 1)
    expect(page.reads.detail).toBe(1)
    expect(page.signals[0].aborted).toBe(false)
    page.release()
    await vi.advanceTimersByTimeAsync(1)
    expect(page.reads.detail).toBe(2)
    expect(page.shown()?.revision).toBe(158)
    page.close()
  })

  it('reads the detail once on first open while the stream sends every revision before it has come', async () => {
    const page = await openPage({ detailHeld: true })
    await vi.advanceTimersByTimeAsync(1)
    expect(page.reads.detail).toBe(1)
    page.send(replay(157))
    await vi.advanceTimersByTimeAsync(RELEASE_EVENT_WAIT_MS + 1)
    page.release()
    await vi.advanceTimersByTimeAsync(RELEASE_EVENT_WAIT_MS * 3)
    expect(page.reads.detail).toBe(1)
    expect(page.signals[0].aborted).toBe(false)
    expect(page.shown()?.revision).toBe(157)
    page.close()
  })

  it("reads each of the page's queries once on the stream's resync", async () => {
    const page = await openPage({ historyOpen: true })
    page.page.onResync()
    await vi.advanceTimersByTimeAsync(1)
    expect(page.reads).toEqual({ detail: 1, resources: 1, history: 1 })
    page.close()
  })

  it('reads nothing once the page has closed', async () => {
    const page = await openPage()
    page.send([event('ADDED', 158, 'pending-upgrade')])
    page.page.stop()
    page.send([event('MODIFIED', 158, 'deployed')])
    page.page.onResync()
    await vi.advanceTimersByTimeAsync(RELEASE_EVENT_WAIT_MS * 3)
    expect(page.reads).toEqual({ detail: 0, resources: 0, history: 0 })
    page.close()
  })
})
