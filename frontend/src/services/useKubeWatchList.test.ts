import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { focusManager, notifyManager, QueryClient, QueryObserver } from '@tanstack/react-query'
import { applyWatchFrames, applyWatchMessage, followList, frameHolder, LIST_GATHER_MS } from './useKubeWatchList'
import { watchMultiplexer } from './watchMultiplexer'
import { applyLeaseWatchEvent } from '@/pages/cluster/leases/leaseWatchNormalize'
import { applyReplicaSetWatchEvent } from '@/pages/workloads/replicasets/replicaSetWatchNormalize'
import { applyJobWatchEvent } from '@/pages/workloads/jobs/jobWatchNormalize'
import { applySecretWatchEvent } from '@/pages/configuration/secrets/secretWatchNormalize'
import { applyConfigMapWatchEvent } from '@/pages/configuration/configmaps/configMapWatchNormalize'
import { applyPodWatchEvent } from '@/pages/workloads/pods/podWatchNormalize'
import configMapInfoSrc from '@/components/resource-detail/ConfigMapInfo.tsx?raw'
import secretInfoSrc from '@/components/resource-detail/SecretInfo.tsx?raw'
import serviceAccountInfoSrc from '@/components/resource-detail/ServiceAccountInfo.tsx?raw'
import serviceInfoSrc from '@/components/resource-detail/ServiceInfo.tsx?raw'
import pdbInfoSrc from '@/components/resource-detail/PDBInfo.tsx?raw'
import networkPolicyDetailSrc from '@/components/resource-detail/network-info/NetworkPolicyDetail.tsx?raw'
import roleBindingInfoSrc from '@/components/resource-detail/RoleBindingInfo.tsx?raw'
import namespacePodTableSrc from '@/components/resource-detail/useNamespacePodTable.tsx?raw'
import ownedResourcesSrc from '@/components/resource-detail/workload-info/useOwnedWatchedResources.ts?raw'
import leasesPageSrc from '@/pages/cluster/Leases.tsx?raw'
import replicaSetsPageSrc from '@/pages/workloads/ReplicaSets.tsx?raw'
import jobsPageSrc from '@/pages/workloads/Jobs.tsx?raw'
import secretsPageSrc from '@/pages/configuration/Secrets.tsx?raw'
import configMapsPageSrc from '@/pages/configuration/ConfigMaps.tsx?raw'

// Every page and page hook that follows a list, and every kind's function that applies a frame to its rows.
const pageSources = import.meta.glob(['../pages/**/*.tsx', '../pages/**/*.ts', '!../pages/**/*.test.*'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const normalizeModules = import.meta.glob(['../pages/**/*WatchNormalize.ts', '../pages/gateway/backend-policies/helpers.ts'], { eager: true }) as Record<string, Record<string, unknown>>
// The options of each useKubeWatchList call in a source.
const watchBlocks = (src: string) => src.split('useKubeWatchList({').slice(1).map((rest) => rest.slice(0, rest.search(/\n\s*\}\)\n/)))

const key = ['workloads', 'pods', 'demo']
const frame = (type: string, extra: object = {}) => ({ type, clusterId: 'self', path: '/api/v1/pods', query: 'watch=1', ...extra })

describe('applyWatchMessage', () => {
  // A watch that starts over sends the objects there are, not those deleted while it was gone: only the list can tell.
  it('a RESYNC frame reads the list again and keeps its rows on screen until the answer comes', async () => {
    vi.useFakeTimers()
    try {
      const client = new QueryClient()
      const queryFn = vi.fn(async () => (queryFn.mock.calls.length === 1 ? [{ name: 'deleted-meanwhile' }, { name: 'web' }] : [{ name: 'web' }]))
      const stop = new QueryObserver(client, { queryKey: key, queryFn }).subscribe(() => {})
      await vi.advanceTimersByTimeAsync(0)
      expect(client.getQueryData(key)).toEqual([{ name: 'deleted-meanwhile' }, { name: 'web' }])

      applyWatchMessage(client, key, frame('RESYNC'))
      expect(client.getQueryData(key)).toEqual([{ name: 'deleted-meanwhile' }, { name: 'web' }])

      await vi.advanceTimersByTimeAsync(5000)
      expect(client.getQueryData(key)).toEqual([{ name: 'web' }])
      expect(queryFn).toHaveBeenCalledTimes(2)
      stop()
    } finally {
      vi.useRealTimers()
    }
  })

  // Every watch of a server that came back starts over at one moment: each browser's read of its lists waits its own time.
  it('a RESYNC frame spreads its read over some seconds, the rows staying as they were meanwhile', async () => {
    vi.useFakeTimers()
    try {
      const reads: number[] = []
      const random = vi.spyOn(Math, 'random')
      for (const r of [0, 0.25, 0.5, 0.75, 0.9999]) {
        random.mockReturnValue(r)
        const client = new QueryClient()
        const started = Date.now()
        let answered = 0
        const stop = new QueryObserver(client, {
          queryKey: key,
          queryFn: async () => {
            answered += 1
            if (answered === 2) reads.push(Date.now() - started)
            return [{ name: 'web' }]
          },
        }).subscribe(() => {})
        await vi.advanceTimersByTimeAsync(0)
        applyWatchMessage(client, key, frame('RESYNC'))
        await vi.advanceTimersByTimeAsync(5001)
        stop()
      }
      expect(reads).toHaveLength(5)
      expect(Math.max(...reads) - Math.min(...reads)).toBeGreaterThanOrEqual(3000)
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })

  it('a read asked for by hand does not wait for a RESYNC beside it', async () => {
    vi.useFakeTimers()
    try {
      vi.spyOn(Math, 'random').mockReturnValue(0.9999)
      const client = new QueryClient()
      const queryFn = vi.fn(async () => [{ name: 'web' }])
      const stop = new QueryObserver(client, { queryKey: key, queryFn }).subscribe(() => {})
      await vi.advanceTimersByTimeAsync(0)
      applyWatchMessage(client, key, frame('RESYNC'))
      void client.invalidateQueries({ queryKey: key })
      await vi.advanceTimersByTimeAsync(0)
      expect(queryFn).toHaveBeenCalledTimes(2)
      stop()
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })

  it('a DATA frame changes the row it names and reads nothing again', () => {
    const client = new QueryClient()
    client.setQueryData(key, [{ name: 'web', status: 'Pending' }])
    const onEvent = vi.fn()
    const data = { type: 'MODIFIED', object: { name: 'web', status: 'Running' } }
    applyWatchMessage(client, key, frame('DATA', { data }), undefined, onEvent)
    expect(client.getQueryData(key)).toEqual([{ name: 'web', status: 'Running' }])
    expect(client.getQueryState(key)?.isInvalidated).toBe(false)
    expect(onEvent).toHaveBeenCalledWith(data)
  })

  it('a DATA frame before the list has come is left for the list to answer', () => {
    const client = new QueryClient()
    applyWatchMessage(client, key, frame('DATA', { data: { type: 'ADDED', object: { name: 'web' } } }))
    expect(client.getQueryData(key)).toBeUndefined()
  })

  it('an ERROR frame leaves the list as it is', () => {
    const client = new QueryClient()
    client.setQueryData(key, [{ name: 'web' }])
    applyWatchMessage(client, key, frame('ERROR', { error: { message: 'forbidden' } }))
    expect(client.getQueryData(key)).toEqual([{ name: 'web' }])
    expect(client.getQueryState(key)?.isInvalidated).toBe(false)
  })
})

describe('a row a live update adds', () => {
  const list = ['workloads', 'deployments', 'all']
  const namesOf = (client: QueryClient) => (client.getQueryData(list) as Array<{ namespace?: string; name: string }>).map((r) => `${r.namespace ?? ''}/${r.name}`)
  const added = (object: object) => frame('DATA', { data: { type: 'ADDED', object } })

  it('goes where the list\'s next read puts it, by namespace and name as the API server lists them', () => {
    const client = new QueryClient()
    client.setQueryData(list, [{ namespace: 'a', name: 'web' }, { namespace: 'c', name: 'api' }, { namespace: 'c', name: 'web' }])
    applyWatchMessage(client, list, added({ namespace: 'c', name: 'db' }))
    expect(namesOf(client)).toEqual(['a/web', 'c/api', 'c/db', 'c/web'])
    applyWatchMessage(client, list, added({ namespace: 'b', name: 'zeta' }))
    expect(namesOf(client)).toEqual(['a/web', 'b/zeta', 'c/api', 'c/db', 'c/web'])
    applyWatchMessage(client, list, added({ namespace: 'd', name: 'last' }))
    expect(namesOf(client)).toEqual(['a/web', 'b/zeta', 'c/api', 'c/db', 'c/web', 'd/last'])
  })

  it('reads the name and namespace of a row in the object\'s own shape too', () => {
    const client = new QueryClient()
    client.setQueryData(list, [{ metadata: { name: 'a' } }, { metadata: { name: 'c' } }])
    applyWatchMessage(client, list, added({ metadata: { name: 'b' } }))
    expect((client.getQueryData(list) as Array<{ metadata: { name: string } }>).map((r) => r.metadata.name)).toEqual(['a', 'b', 'c'])
  })

  it('a row a list has already stays in its place, and so does the one it replaces', () => {
    const client = new QueryClient()
    client.setQueryData(list, [{ name: 'a', v: 1 }, { name: 'b', v: 1 }])
    applyWatchMessage(client, list, frame('DATA', { data: { type: 'MODIFIED', object: { name: 'b', v: 2 } } }))
    expect(client.getQueryData(list)).toEqual([{ name: 'a', v: 1 }, { name: 'b', v: 2 }])
    applyWatchMessage(client, list, frame('DATA', { data: { type: 'DELETED', object: { name: 'a' } } }))
    expect(client.getQueryData(list)).toEqual([{ name: 'b', v: 2 }])
  })

  // The frames a watch opens with name what the list holds: they must not move a row or cost a search for a place.
  it('leaves the same array when a frame says what the list already says', () => {
    const client = new QueryClient()
    const rows = [{ name: 'a' }, { name: 'b' }]
    client.setQueryData(list, rows)
    const before = client.getQueryData(list)
    applyWatchMessage(client, list, frame('DATA', { data: { type: 'ADDED', object: { name: 'b' } } }))
    expect(client.getQueryData(list)).toBe(before)
  })

  it('stays last in a list a custom apply keeps in another order, when it does not add at the end', () => {
    const client = new QueryClient()
    client.setQueryData(list, [{ name: 'b' }, { name: 'c' }])
    applyWatchMessage(client, list, added({ name: 'a' }), (prev, event) => [event.object, ...(prev ?? [])])
    expect((client.getQueryData(list) as Array<{ name: string }>).map((r) => r.name)).toEqual(['a', 'b', 'c'])
  })
})

describe('a list whose objects write themselves all the time', () => {
  const leases = ['cluster', 'leases', 'all']
  const lease = (name: string, renewed: string) => ({ name, namespace: 'kube-node-lease', created_at: '2026-11-01T00:00:00Z', holder_identity: name, renew_time: renewed })
  const renewals = (count: number, renewed: string) =>
    Array.from({ length: count }, (_, i) => frame('DATA', { data: { type: 'MODIFIED', object: lease(`node-${i}`, renewed) } }))

  let drawings = 0
  beforeEach(() => {
    drawings = 0
    // what the screen does on a change: React draws once for what comes in one batch of notifications
    notifyManager.setBatchNotifyFunction((callback) => {
      drawings += 1
      callback()
    })
  })
  afterEach(() => {
    notifyManager.setBatchNotifyFunction((callback) => callback())
  })

  const openList = () => {
    const client = new QueryClient()
    client.setQueryData(leases, Array.from({ length: 100 }, (_, i) => lease(`node-${i}`, '2026-11-06T11:59:50Z')))
    const observer = new QueryObserver(client, { queryKey: leases, enabled: false })
    const stop = observer.subscribe(notifyManager.batchCalls(() => {}))
    const deliver = (message: unknown) => applyWatchMessage(client, leases, message, applyLeaseWatchEvent)
    return { client, deliver, stop }
  }
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  // past the holder's time, then past what its delivery scheduled, whichever order a late timer ran them in
  const settled = async () => {
    await sleep(30)
    await sleep(5)
  }

  // A watch opens with every object as ADDED, which the list has just said: the rows keep their identity, and a table that
  // reads them has nothing to draw again. It takes a frame that is the list's row, which is why the rows are held to it.
  it('the frames a watch opens with leave the rows as they were', async () => {
    const { client, deliver, stop } = openList()
    const before = client.getQueryData(leases)
    for (let i = 0; i < 100; i++) {
      deliver(frame('DATA', { data: { type: 'ADDED', object: lease(`node-${i}`, '2026-11-06T11:59:50Z') } }))
    }
    expect(client.getQueryData(leases)).toBe(before)
    // what these frames scheduled is done before the next test counts its drawings
    await settled()
    stop()
  })

  it('frames that come within the time are drawn once, each row at its last', async () => {
    const { client, deliver, stop } = openList()
    const holder = frameHolder(deliver, 10)
    for (const f of renewals(100, '2026-11-06T12:00:00Z')) holder.push(f)
    holder.push(frame('DATA', { data: { type: 'MODIFIED', object: lease('node-7', '2026-11-06T12:00:01Z') } }))
    expect((client.getQueryData(leases) as { renew_time: string }[])[7].renew_time).toBe('2026-11-06T11:59:50Z')
    await settled()
    const rows = client.getQueryData(leases) as { name: string; renew_time: string }[]
    expect(rows).toHaveLength(100)
    expect(rows[7].renew_time).toBe('2026-11-06T12:00:01Z')
    expect(rows[8].renew_time).toBe('2026-11-06T12:00:00Z')
    expect(drawings).toBe(1)
    holder.stop()
    stop()
  })

  // Why they are gathered: frames of a socket come one by one, and each makes a drawing of the whole table.
  it('frames delivered one by one are drawn one by one', async () => {
    const { deliver, stop } = openList()
    for (const f of renewals(100, '2026-11-06T12:00:00Z')) deliver(f)
    await settled()
    expect(drawings).toBe(100)
    stop()
  })

  it('an object deleted and one made among them go and come, in order', async () => {
    const { client, deliver, stop } = openList()
    const holder = frameHolder(deliver, 10)
    holder.push(frame('DATA', { data: { type: 'MODIFIED', object: lease('node-1', '2026-11-06T12:00:00Z') } }))
    holder.push(frame('DATA', { data: { type: 'DELETED', object: lease('node-1', '2026-11-06T12:00:00Z') } }))
    holder.push(frame('DATA', { data: { type: 'ADDED', object: lease('node-new', '2026-11-06T12:00:00Z') } }))
    await settled()
    const names = (client.getQueryData(leases) as { name: string }[]).map((r) => r.name)
    expect(names).not.toContain('node-1')
    expect(names[names.length - 1]).toBe('node-new')
    holder.stop()
    stop()
  })

  it('a RESYNC among them reads the list again', async () => {
    const client = new QueryClient()
    const queryFn = vi.fn(async () => [lease('node-0', '2026-11-06T12:00:00Z')])
    const stop = new QueryObserver(client, { queryKey: leases, queryFn }).subscribe(() => {})
    await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1))
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const holder = frameHolder((message) => applyWatchMessage(client, leases, message, applyLeaseWatchEvent), 10)
    holder.push(frame('RESYNC'))
    expect(queryFn).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2))
    vi.restoreAllMocks()
    holder.stop()
    stop()
  })

  it('what is held when the list goes away is not applied', async () => {
    const { client, deliver, stop } = openList()
    const holder = frameHolder(deliver, 10)
    holder.push(frame('DATA', { data: { type: 'DELETED', object: lease('node-1', '2026-11-06T12:00:00Z') } }))
    holder.stop()
    await settled()
    expect((client.getQueryData(leases) as unknown[])).toHaveLength(100)
    stop()
  })

  it('the Leases list gathers its frames, a second at a time', () => {
    expect(leasesPageSrc).toContain('gatherEveryMs: 1000')
  })
})

describe('a list that opens with thousands of objects', () => {
  const NS = 'demo'
  const rsRow = (i: number, ready = 2) => ({
    name: `rs-${i}`, namespace: NS, replicas: 2, current_replicas: 2, ready_replicas: ready, available_replicas: ready, image: 'example.test/app:1', images: ['example.test/app:1'],
    containers: ['app'], owner_deployment: 'web', owner_references: [{ kind: 'Deployment', name: 'web', uid: 'u', controller: true }], labels: { app: 'web' }, selector: { app: 'web' },
    created_at: '2026-11-01T00:00:00Z', status: 'Ready',
  })
  const added = (object: object) => frame('DATA', { data: { type: 'ADDED', object } })
  const listKey = ['workloads', 'replicasets', NS]

  function openList(rows: object[]) {
    const client = new QueryClient()
    client.setQueryData(listKey, rows)
    let notified = 0
    const stop = new QueryObserver(client, { queryKey: listKey, enabled: false }).subscribe(() => { notified += 1 })
    return { client, stop, notified: () => notified }
  }
  const apply = (prev: any, event: any) => applyReplicaSetWatchEvent(prev, event)
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  it('frames gathered in one delivery change the list once, whichever their number', async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => rsRow(i))
    const { client, stop } = openList(rows)
    const setQueryData = vi.spyOn(client, 'setQueryData')
    applyWatchFrames(client, listKey, rows.map((row) => added({ ...row })), apply)
    expect(setQueryData).toHaveBeenCalledTimes(1)
    await sleep(5)
    stop()
  })

  // Measured when WATCH_BENCH is set; the number is not held here, as a laptop's times move.
  it('the rows of 2000 frames equal to the list stay the same array, so nothing is drawn again', async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => rsRow(i))
    const { client, stop, notified } = openList(rows)
    const before = client.getQueryData(listKey)
    const started = performance.now()
    applyWatchFrames(client, listKey, rows.map((row) => added({ ...row })), apply)
    const merged = performance.now() - started
    expect(client.getQueryData(listKey)).toBe(before)
    await sleep(5)
    expect(notified()).toBeLessThanOrEqual(1)
    stop()

    if (process.env.WATCH_BENCH) {
      for (const size of [500, 2000, 5000, 20000]) {
        const big = Array.from({ length: size }, (_, i) => rsRow(i))
        const one = openList(big)
        const frames = big.map((row) => added({ ...row }))
        const t0 = performance.now()
        for (const f of frames) applyWatchMessage(one.client, listKey, f, apply)
        const t1 = performance.now()
        one.stop()
        const all = openList(big)
        const t2 = performance.now()
        applyWatchFrames(all.client, listKey, frames, apply)
        const t3 = performance.now()
        all.stop()
        // ConfigMaps and Secrets ask for each object's describe again, with a page's worth of other queries in the cache
        const withDescribes = openList(big)
        for (let i = 0; i < 100; i += 1) withDescribes.client.setQueryData(['other', i], i)
        const t4 = performance.now()
        applyWatchFrames(withDescribes.client, listKey, frames, apply, (event) => {
          void withDescribes.client.invalidateQueries({ queryKey: ['configmap-describe', event.object.namespace, event.object.name] })
        })
        const t5 = performance.now()
        withDescribes.stop()
        console.info(`bench rows=${size} one-by-one=${(t1 - t0).toFixed(1)}ms gathered=${(t3 - t2).toFixed(1)}ms gathered-with-describes=${(t5 - t4).toFixed(1)}ms`)
      }
      console.info(`bench first run 2000 gathered=${merged.toFixed(1)}ms`)
    }
  })

  it('applied together they leave what one by one leaves: changed rows, order, deletes and new rows', () => {
    const rows = Array.from({ length: 6 }, (_, i) => rsRow(i))
    const frames = [
      frame('DATA', { data: { type: 'MODIFIED', object: rsRow(1, 0) } }),
      frame('DATA', { data: { type: 'DELETED', object: rsRow(2) } }),
      added(rsRow(9)),
      frame('DATA', { data: { type: 'MODIFIED', object: rsRow(1, 1) } }),
      frame('DATA', { data: { type: 'DELETED', object: rsRow(0) } }),
      added(rsRow(0)),
      frame('DATA', { data: { type: 'DELETED', object: rsRow(9) } }),
      added(rsRow(7)),
      frame('DATA', { data: { type: 'DELETED', object: rsRow(99) } }),
      frame('DATA', { data: { type: 'MODIFIED' } }),
    ]
    const one = openList(rows)
    for (const f of frames) applyWatchMessage(one.client, listKey, f, apply)
    const all = openList(rows)
    applyWatchFrames(all.client, listKey, frames, apply)
    expect(all.client.getQueryData(listKey)).toEqual(one.client.getQueryData(listKey))
    expect((all.client.getQueryData(listKey) as { name: string }[]).map((r) => r.name)).toEqual(['rs-0', 'rs-1', 'rs-3', 'rs-4', 'rs-5', 'rs-7'])
    one.stop()
    all.stop()
  })

  it('new rows go where the next read puts them, however many come together', () => {
    const rows = ['b', 'd', 'f'].map((name) => ({ name, namespace: NS }))
    const frames = ['z', 'a', 'e', 'c', 'g'].map((name) => added({ name, namespace: NS }))
    const one = openList(rows)
    for (const f of frames) applyWatchMessage(one.client, listKey, f)
    const all = openList(rows)
    applyWatchFrames(all.client, listKey, frames)
    expect((all.client.getQueryData(listKey) as { name: string }[]).map((r) => r.name)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'z'])
    expect(all.client.getQueryData(listKey)).toEqual(one.client.getQueryData(listKey))
    one.stop()
    all.stop()
  })

  it('frames a drawer only listens to reach onEvent and write nothing to the query', () => {
    const rows = [rsRow(0)]
    const { client, stop } = openList(rows)
    const onEvent = vi.fn()
    applyWatchFrames(client, listKey, [frame('DATA', { data: { type: 'MODIFIED', object: rsRow(0, 0) } })], apply, onEvent, undefined, true)
    expect(client.getQueryData(listKey)).toEqual(rows)
    expect(onEvent).toHaveBeenCalledTimes(1)
    stop()
  })

  it('each kind that gathers its frames applies them as it does one by one', () => {
    const rows: Record<string, { apply: (prev: any, event: any) => any[]; row: (i: number) => object }> = {
      job: { apply: applyJobWatchEvent, row: (i) => ({ name: `j-${i}`, namespace: NS, status: 'Running', completions: 1, succeeded: 0, failed: 0, active: 1 }) },
      secret: { apply: applySecretWatchEvent, row: (i) => ({ name: `s-${i}`, namespace: NS, type: 'Opaque', data_keys: ['a'] }) },
      configmap: { apply: applyConfigMapWatchEvent, row: (i) => ({ name: `c-${i}`, namespace: NS, data_keys: ['a'], data_count: 1 }) },
      pod: { apply: applyPodWatchEvent, row: (i) => ({ name: `p-${i}`, namespace: NS, status: 'Running', phase: 'Running', containers: [{ name: 'app' }] }) },
    }
    for (const [kind, { apply: applyKind, row }] of Object.entries(rows)) {
      const start = [row(0), row(1), row(2)]
      const frames = [added(row(1)), frame('DATA', { data: { type: 'DELETED', object: row(0) } }), added(row(3))]
      const one = openList(start)
      for (const f of frames) applyWatchMessage(one.client, listKey, f, applyKind)
      const all = openList(start)
      applyWatchFrames(all.client, listKey, frames, applyKind)
      expect(all.client.getQueryData(listKey), kind).toEqual(one.client.getQueryData(listKey))
      one.stop()
      all.stop()
    }
  })

  it('a RESYNC among them comes in its place, and each frame still reaches onEvent', async () => {
    vi.useFakeTimers()
    try {
      const rows = [rsRow(0)]
      const { client, stop } = openList(rows)
      const onEvent = vi.fn()
      const onResync = vi.fn()
      const invalidate = vi.spyOn(client, 'invalidateQueries')
      applyWatchFrames(client, listKey, [added(rsRow(1)), frame('RESYNC'), added(rsRow(2))], apply, onEvent, onResync)
      expect((client.getQueryData(listKey) as unknown[])).toHaveLength(3)
      expect(onEvent).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(5000)
      expect(invalidate).toHaveBeenCalledTimes(1)
      expect(onResync).toHaveBeenCalledTimes(1)
      stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a frame before the list has come is left for the list to answer', () => {
    const client = new QueryClient()
    const onEvent = vi.fn()
    applyWatchFrames(client, listKey, [added(rsRow(1))], apply, onEvent)
    expect(client.getQueryData(listKey)).toBeUndefined()
    expect(onEvent).toHaveBeenCalledTimes(1)
  })

  it('ReplicaSets, Jobs, Secrets and ConfigMaps gather their frames', () => {
    for (const src of [replicaSetsPageSrc, jobsPageSrc, secretsPageSrc, configMapsPageSrc]) expect(src).toContain('gatherEveryMs: LIST_GATHER_MS')
  })

  // A watch opens with every object as a frame: one pass over the rows per frame is the square of the list's length.
  it('every list a page watches gathers its frames', () => {
    const ungathered: string[] = []
    for (const [path, src] of Object.entries(pageSources)) {
      for (const block of watchBlocks(src)) {
        if (!/gatherEveryMs: (LIST_GATHER_MS|\d+),/.test(block)) ungathered.push(`${path}: ${/path:[^\n]*\n?[^\n]*/.exec(block)?.[0].trim()}`)
      }
    }
    expect(Object.keys(pageSources).length).toBeGreaterThan(40)
    expect(ungathered).toEqual([])
  })

  it('each list\'s own function applies gathered frames as it does one by one', () => {
    const applies = Object.entries(normalizeModules).flatMap(([path, module]) =>
      Object.entries(module).filter(([name, fn]) => /^apply\w*WatchEvent$/.test(name) && typeof fn === 'function').map(([name, fn]) => [`${path} ${name}`, fn] as const))
    expect(applies.length).toBeGreaterThan(40)
    const differs: string[] = []
    for (const [name, applyKind] of applies) {
      // a row as the kind's list holds it, which is what the server sends (a kind of the cluster keeps no namespace)
      const asRow = (raw: object) => (applyKind as (prev: unknown[], event: object) => unknown[])([], { type: 'ADDED', object: raw })[0] ?? raw
      const row = (i: number, ready = 1) => asRow({ name: `obj-${i}`, namespace: NS, ready_replicas: ready, status: 'Ready', labels: { app: 'web' }, created_at: '2026-11-01T00:00:00Z' })
      const start = [row(0), row(1), row(2), row(4)]
      const frames = [
        frame('DATA', { data: { type: 'MODIFIED', object: row(1, 0) } }),
        frame('DATA', { data: { type: 'DELETED', object: row(0) } }),
        added(row(3)),
        frame('DATA', { data: { type: 'MODIFIED', object: row(3, 2) } }),
        added(row(9)),
        frame('DATA', { data: { type: 'DELETED', object: row(9) } }),
      ]
      const one = openList(start)
      for (const f of frames) applyWatchMessage(one.client, listKey, f, applyKind as never)
      const all = openList(start)
      applyWatchFrames(all.client, listKey, frames, applyKind as never)
      if (JSON.stringify(all.client.getQueryData(listKey)) !== JSON.stringify(one.client.getQueryData(listKey))) differs.push(name)
      one.stop()
      all.stop()
    }
    expect(differs).toEqual([])
  })

  // These tables watch their namespace's pods: at fifty thousand pods one pass over the rows per frame never ends.
  it('a drawer\'s table of its namespace\'s pods gathers its frames', () => {
    const podWatch = /path: `\/api\/v1\/namespaces\/\$\{namespace\}\/pods`,[^}]*?\}?[^}]*?applyEvent: \(prev, event\) => applyPodWatchEvent\(prev as PodInfo\[\] \| undefined, event\),\n\s*gatherEveryMs: LIST_GATHER_MS,/
    const drawers = { namespacePodTableSrc }
    for (const [name, src] of Object.entries(drawers)) expect(podWatch.test(src), name).toBe(true)
    // the drawers' pod tables follow their pods through that one table (namespacePodTable.test.ts, ownerPodTables.test.ts)
    const users = { configMapInfoSrc, secretInfoSrc, serviceAccountInfoSrc, roleBindingInfoSrc, networkPolicyDetailSrc, serviceInfoSrc, pdbInfoSrc, ownedResourcesSrc }
    for (const [name, src] of Object.entries(users)) expect(src.includes('useNamespacePodTable({'), name).toBe(true)
  })

  it('a table of pods opened on thousands of frames changes once, what one by one leaves', () => {
    const pods = Array.from({ length: 2000 }, (_, i) => ({ name: `p-${String(i).padStart(5, '0')}`, namespace: NS, status: 'Running' }))
    const frames = pods.map((pod) => added({ ...pod, status: 'Pending' }))
    const one = openList(pods)
    for (const f of frames.slice(0, 200)) applyWatchMessage(one.client, listKey, f, applyPodWatchEvent as never)
    const all = openList(pods)
    const setQueryData = vi.spyOn(all.client, 'setQueryData')
    applyWatchFrames(all.client, listKey, frames.slice(0, 200), applyPodWatchEvent as never)
    expect(setQueryData).toHaveBeenCalledTimes(1)
    expect(all.client.getQueryData(listKey)).toEqual(one.client.getQueryData(listKey))
    one.stop()
    all.stop()
  })

  it('what a table of pods costs, measured when WATCH_BENCH is set', () => {
    if (!process.env.WATCH_BENCH) return
    for (const size of [2000, 5000, 20_000, 50_000]) {
      const pods = Array.from({ length: size }, (_, i) => ({ name: `p-${String(i).padStart(5, '0')}`, namespace: NS, status: 'Running', phase: 'Running', ready: '1/1', restart_count: 0, node_name: 'n', pod_ip: '10.0.0.1', labels: { app: 'web' } }))
      const frames = pods.map((pod) => added({ ...pod }))
      let oneByOne = 'not run: it grows with the square'
      if (size <= 5000) {
        const one = openList(pods)
        const t0 = performance.now()
        for (const f of frames) applyWatchMessage(one.client, listKey, f, applyPodWatchEvent as never)
        oneByOne = `${(performance.now() - t0).toFixed(1)}ms`
        one.stop()
      }
      const all = openList(pods)
      const t1 = performance.now()
      applyWatchFrames(all.client, listKey, frames, applyPodWatchEvent as never)
      const whole = performance.now() - t1
      all.stop()
      // as a socket brings them: a hundred millisecond's worth at a time, the queue being 256 frames
      const pieces = openList(pods)
      const t2 = performance.now()
      for (let at = 0; at < frames.length; at += 2560) applyWatchFrames(pieces.client, listKey, frames.slice(at, at + 2560), applyPodWatchEvent as never)
      const inPieces = performance.now() - t2
      pieces.stop()
      console.info(`bench pod table rows=${size} one-by-one=${oneByOne} gathered-whole=${whole.toFixed(1)}ms gathered-2560-a-time=${inPieces.toFixed(1)}ms`)
    }
  }, 300_000)
})

describe('a list the server has no room to follow', () => {
  const listKey = ['configuration', 'configmaps', 'demo']
  const refused = (path = '/api/v1/namespaces/demo/configmaps') => frame('ERROR', { path, error: { message: 'max subscriptions reached for the server (2000), cannot create new watch', reason: 'limit', limit_scope: 'server' } })
  const frames = new Map<string, (message: unknown) => void>()
  let closed: (() => void) | undefined

  function follow(paths = ['/api/v1/namespaces/demo/configmaps'], onAnswering?: (answers: boolean) => void) {
    const client = new QueryClient()
    const queryFn = vi.fn(async () => [{ name: 'web', namespace: 'demo' }])
    const stopObserver = new QueryObserver(client, { queryKey: listKey, queryFn }).subscribe(() => {})
    const stopList = followList(client, { clusterId: 'self', paths, query: 'watch=1', queryKey: listKey, onAnswering: () => onAnswering })
    return { client, queryFn, stop: () => { stopList(); stopObserver() } }
  }

  beforeEach(() => {
    frames.clear()
    closed = undefined
    vi.useFakeTimers()
    vi.spyOn(watchMultiplexer, 'subscribe').mockImplementation(async (msg, listener) => {
      frames.set(msg.path, listener as (message: unknown) => void)
      return () => {}
    })
    vi.spyOn(watchMultiplexer, 'unsubscribe').mockImplementation(() => {})
    vi.spyOn(watchMultiplexer, 'onSocketClosed').mockImplementation((listener: () => void) => {
      closed = listener
      return () => { closed = undefined }
    })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    focusManager.setFocused(undefined)
  })

  it('is read about once a minute until the server has room, and not at all while it does', async () => {
    const list = follow()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.queryFn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(300_000)
    expect(list.queryFn).toHaveBeenCalledTimes(1)

    frames.get('/api/v1/namespaces/demo/configmaps')!(refused())
    list.queryFn.mockClear()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(list.queryFn.mock.calls.length).toBeGreaterThanOrEqual(4)
    expect(list.queryFn.mock.calls.length).toBeLessThanOrEqual(7)

    frames.get('/api/v1/namespaces/demo/configmaps')!(frame('DATA', { path: '/api/v1/namespaces/demo/configmaps', data: { type: 'ADDED', object: { name: 'web', namespace: 'demo' } } }))
    list.queryFn.mockClear()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(list.queryFn).toHaveBeenCalledTimes(0)
    list.stop()
  })

  it('goes on being read while one of its namespaces is refused and another answers', async () => {
    const a = '/api/v1/namespaces/a/configmaps'
    const b = '/api/v1/namespaces/b/configmaps'
    const list = follow([a, b])
    await vi.advanceTimersByTimeAsync(0)
    frames.get(b)!(refused(b))
    frames.get(a)!(frame('DATA', { path: a, data: { type: 'ADDED', object: { name: 'web', namespace: 'a' } } }))
    list.queryFn.mockClear()
    await vi.advanceTimersByTimeAsync(100_000)
    expect(list.queryFn.mock.calls.length).toBeGreaterThanOrEqual(1)
    list.stop()
  })

  it('reads nothing in a hidden tab', async () => {
    const list = follow()
    await vi.advanceTimersByTimeAsync(0)
    frames.get('/api/v1/namespaces/demo/configmaps')!(refused())
    focusManager.setFocused(false)
    list.queryFn.mockClear()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(list.queryFn).toHaveBeenCalledTimes(0)
    list.stop()
  })

  it('forgets the refusal when its socket closes, as the next socket is told again', async () => {
    const list = follow()
    await vi.advanceTimersByTimeAsync(0)
    frames.get('/api/v1/namespaces/demo/configmaps')!(refused())
    closed!()
    list.queryFn.mockClear()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(list.queryFn).toHaveBeenCalledTimes(0)
    list.stop()
  })

  it('reads nothing once the list is gone', async () => {
    const list = follow()
    await vi.advanceTimersByTimeAsync(0)
    frames.get('/api/v1/namespaces/demo/configmaps')!(refused())
    list.stop()
    list.queryFn.mockClear()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(list.queryFn).toHaveBeenCalledTimes(0)
  })

  it('a refusal of another kind is not read on the clock', async () => {
    const list = follow()
    await vi.advanceTimersByTimeAsync(0)
    frames.get('/api/v1/namespaces/demo/configmaps')!(frame('ERROR', { path: '/api/v1/namespaces/demo/configmaps', error: { message: 'nope', reason: 'forbidden' } }))
    list.queryFn.mockClear()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(list.queryFn).toHaveBeenCalledTimes(0)
    list.stop()
  })

  it('a refusal of another kind after the limit leaves the clock too: the limit no longer decides', async () => {
    const path = '/api/v1/namespaces/demo/configmaps'
    const list = follow()
    await vi.advanceTimersByTimeAsync(0)
    frames.get(path)!(refused())
    frames.get(path)!(frame('ERROR', { path, error: { message: 'nope', reason: 'forbidden' } }))
    list.queryFn.mockClear()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(list.queryFn).toHaveBeenCalledTimes(0)
    list.stop()
  })

  it('says the watch answers at once when it joins one a frame has answered, as no frame will say so', async () => {
    const answers: boolean[] = []
    const asked = vi.spyOn(watchMultiplexer, 'answers').mockReturnValue(true)
    const list = follow(undefined, (value) => answers.push(value))
    expect(answers).toEqual([true])
    expect(asked).toHaveBeenCalledWith('self', '/api/v1/namespaces/demo/configmaps', 'watch=1')
    list.stop()
  })

  it('does not say so while a namespace of its grant has not answered', async () => {
    const answers: boolean[] = []
    vi.spyOn(watchMultiplexer, 'answers').mockImplementation((_cluster, path) => path === '/api/v1/namespaces/a/configmaps')
    const list = follow(['/api/v1/namespaces/a/configmaps', '/api/v1/namespaces/b/configmaps'], (value) => answers.push(value))
    expect(answers).toEqual([])
    list.stop()
  })

  it('says whether the watch answers: a frame yes, a refusal or a closed socket no', async () => {
    const answers: boolean[] = []
    const list = follow(undefined, (value) => answers.push(value))
    await vi.advanceTimersByTimeAsync(0)
    const deliver = frames.get('/api/v1/namespaces/demo/configmaps')!
    deliver(frame('DATA', { data: { type: 'ADDED', object: { name: 'web', namespace: 'demo' } } }))
    deliver(frame('ERROR', { error: { message: 'x', reason: 'not_served' } }))
    deliver(frame('RESYNC'))
    closed!()
    expect(answers).toEqual([true, false, true, false])
    list.stop()
  })

  // Each tab of each browser starts over when the server or its socket does: the one nobody looks at waits.
  it('a RESYNC in a hidden tab reads the list once the tab shows again', async () => {
    const list = follow()
    await vi.advanceTimersByTimeAsync(0)
    focusManager.setFocused(false)
    frames.get('/api/v1/namespaces/demo/configmaps')!(frame('RESYNC'))
    list.queryFn.mockClear()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(list.queryFn).toHaveBeenCalledTimes(0)
    focusManager.setFocused(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(list.queryFn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(list.queryFn).toHaveBeenCalledTimes(1)
    list.stop()
  })

  it('a RESYNC waiting for a hidden tab is forgotten with the list', async () => {
    const client = new QueryClient()
    const queryFn = vi.fn(async () => [{ name: 'web', namespace: 'demo' }])
    const stopObserver = new QueryObserver(client, { queryKey: listKey, queryFn }).subscribe(() => {})
    const stopList = followList(client, { clusterId: 'self', paths: ['/api/v1/namespaces/demo/configmaps'], query: 'watch=1', queryKey: listKey })
    await vi.advanceTimersByTimeAsync(0)
    focusManager.setFocused(false)
    frames.get('/api/v1/namespaces/demo/configmaps')!(frame('RESYNC'))
    await vi.advanceTimersByTimeAsync(10_000)
    stopList()
    queryFn.mockClear()
    focusManager.setFocused(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(queryFn).toHaveBeenCalledTimes(0)
    stopObserver()
  })

  it('a RESYNC waiting for its time is forgotten with the list', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.9999)
    const list = follow()
    await vi.advanceTimersByTimeAsync(0)
    frames.get('/api/v1/namespaces/demo/configmaps')!(frame('RESYNC'))
    list.stop()
    list.queryFn.mockClear()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(list.queryFn).toHaveBeenCalledTimes(0)
  })
})

// A Cluster View box leaves the screen and comes back: its query keeps the pods it had for its staleTime (10 s) and does
// not read them again, and a new watch sends the pods there are, not those deleted while the box was away.
describe('a list shown again after nobody followed it', () => {
  type Row = { name: string; namespace: string; node_name: string }
  const boxKey = ['cluster-view', 'node-pods', 'node-1', 'all']
  const path = '/api/v1/pods'
  const boxQuery = `watch=1&fieldSelector=${encodeURIComponent('spec.nodeName=node-1')}`
  const pod = (name: string): Row => ({ name, namespace: 'demo', node_name: 'node-1' })
  let asked: { msg: { resync?: boolean }; listener: (message: unknown) => void }[] = []
  let followed = false

  beforeEach(() => {
    asked = []
    followed = false
    vi.useFakeTimers()
    // the reads a RESYNC asks for at 2.5 s
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    vi.spyOn(watchMultiplexer, 'subscribe').mockImplementation(async (msg, listener) => {
      asked.push({ msg, listener: listener as (message: unknown) => void })
      return () => {}
    })
    vi.spyOn(watchMultiplexer, 'unsubscribe').mockImplementation(() => {})
    vi.spyOn(watchMultiplexer, 'onSocketClosed').mockImplementation(() => () => {})
    vi.spyOn(watchMultiplexer, 'answers').mockImplementation(() => false)
    vi.spyOn(watchMultiplexer, 'follows').mockImplementation(() => followed)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  // What the server's followWatch answers a REQUEST with: one RESYNC first when it says it missed something, once the
  // watch is on, then an ADDED for each pod there is now.
  const serve = (names: Iterable<string>) => {
    const { msg, listener } = asked[asked.length - 1]
    const frame = { clusterId: 'self', path, query: boxQuery }
    if (msg.resync) listener({ ...frame, type: 'RESYNC' })
    for (const name of names) listener({ ...frame, type: 'DATA', data: { type: 'ADDED', object: pod(name) } })
  }

  function box(client: QueryClient, queryFn: () => Promise<Row[]>, shown?: string[][]) {
    const stopObserver = new QueryObserver(client, { queryKey: boxKey, queryFn, staleTime: 10_000 }).subscribe((result) => {
      shown?.push(result.data?.map((row) => row.name) ?? [])
    })
    const stopList = followList(client, { clusterId: 'self', paths: [path], query: boxQuery, queryKey: boxKey, gatherEveryMs: LIST_GATHER_MS })
    return () => {
      stopList()
      stopObserver()
    }
  }
  const names = (client: QueryClient) => (client.getQueryData(boxKey) as Row[]).map((row) => row.name)

  it('a pod deleted while the box was away is gone after it comes back, its rows on screen until the list answers', async () => {
    const pods = new Set(['web-a', 'web-b', 'web-c'])
    const client = new QueryClient()
    const queryFn = vi.fn(async () => [...pods].map(pod))
    const away = box(client, queryFn)
    await vi.advanceTimersByTimeAsync(0)
    expect(asked[0].msg.resync).toBeUndefined()
    serve(pods)
    await vi.advanceTimersByTimeAsync(LIST_GATHER_MS)
    expect(names(client)).toEqual(['web-a', 'web-b', 'web-c'])

    away()
    pods.delete('web-b')
    await vi.advanceTimersByTimeAsync(3000)

    const shown: string[][] = []
    const stop = box(client, queryFn, shown)
    await vi.advanceTimersByTimeAsync(0)
    // within its staleTime the query reads nothing; the watch asks for the RESYNC
    expect(queryFn).toHaveBeenCalledTimes(1)
    expect(asked[1].msg).toMatchObject({ type: 'REQUEST', path, query: boxQuery, resync: true })
    serve(pods)
    await vi.advanceTimersByTimeAsync(LIST_GATHER_MS)
    expect(names(client)).toEqual(['web-a', 'web-b', 'web-c'])

    await vi.advanceTimersByTimeAsync(5000)
    expect(queryFn).toHaveBeenCalledTimes(2)
    expect(names(client)).toEqual(['web-a', 'web-c'])
    expect(shown.length).toBeGreaterThan(0)
    expect(shown.every((rows) => rows.length > 0)).toBe(true)
    stop()
  })

  it('a box back after its staleTime is read by its query once, and asks for no RESYNC', async () => {
    const client = new QueryClient()
    const queryFn = vi.fn(async () => [pod('web-a')])
    const away = box(client, queryFn)
    await vi.advanceTimersByTimeAsync(0)
    serve(['web-a'])
    await vi.advanceTimersByTimeAsync(LIST_GATHER_MS)
    away()
    await vi.advanceTimersByTimeAsync(12_000)

    const stop = box(client, queryFn)
    await vi.advanceTimersByTimeAsync(0)
    expect(asked[1].msg.resync).toBeUndefined()
    serve(['web-a'])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(queryFn).toHaveBeenCalledTimes(2)
    stop()
  })

  it('a list read again since its last follower stopped asks for nothing', async () => {
    const client = new QueryClient()
    const queryFn = vi.fn(async () => [pod('web-a')])
    const away = box(client, queryFn)
    await vi.advanceTimersByTimeAsync(0)
    away()
    await vi.advanceTimersByTimeAsync(1000)
    await client.fetchQuery({ queryKey: boxKey, queryFn, staleTime: 0 })

    const stop = box(client, queryFn)
    await vi.advanceTimersByTimeAsync(0)
    expect(asked[1].msg.resync).toBeUndefined()
    stop()
  })

  // A watch another list keeps on is on already: the server sends no RESYNC for a list that joins it, so it is read from
  // here, once and within the same spread.
  it('a list that joins a watch already on is read once, within five seconds', async () => {
    const client = new QueryClient()
    const queryFn = vi.fn(async () => [pod('web-a')])
    const away = box(client, queryFn)
    await vi.advanceTimersByTimeAsync(0)
    away()
    await vi.advanceTimersByTimeAsync(1000)

    followed = true
    const stop = box(client, queryFn)
    await vi.advanceTimersByTimeAsync(0)
    expect(queryFn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(queryFn).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(queryFn).toHaveBeenCalledTimes(2)
    stop()
  })
})

describe('frames that come while a list is read', () => {
  const listKey = ['workloads', 'pods', 'demo']
  const path = '/api/v1/namespaces/demo/pods'
  const pod = (name: string, status = 'Running') => ({ name, namespace: 'demo', status })
  const names = (rows: unknown) => (rows as { name: string }[]).map((row) => row.name)
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  let listener: ((message: unknown) => void) | undefined

  beforeEach(() => {
    listener = undefined
    vi.spyOn(watchMultiplexer, 'subscribe').mockImplementation(async (_msg, l) => {
      listener = l as (message: unknown) => void
      return () => {}
    })
    vi.spyOn(watchMultiplexer, 'unsubscribe').mockImplementation(() => {})
    vi.spyOn(watchMultiplexer, 'onSocketClosed').mockImplementation(() => () => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  // Each read waits for the answer the test gives it, so a frame can come while the read is on its way.
  function open(gatherEveryMs?: number, paths = [path]) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const answers: Array<{ resolve: (rows: unknown[]) => void; reject: (err: Error) => void }> = []
    const queryFn = vi.fn(() => new Promise<unknown[]>((resolve, reject) => answers.push({ resolve, reject })))
    const stopObserver = new QueryObserver(client, { queryKey: listKey, queryFn }).subscribe(() => {})
    const stopList = followList(client, { clusterId: 'self', paths, query: 'watch=1', queryKey: listKey, gatherEveryMs })
    const settle = () => sleep(gatherEveryMs ? gatherEveryMs + 10 : 5)
    return {
      client,
      queryFn,
      rows: () => client.getQueryData(listKey),
      send: async (type: string, object: object) => {
        listener!(frame('DATA', { path, data: { type, object } }))
        await settle()
      },
      answer: async (rows: unknown[]) => {
        answers.shift()!.resolve(rows)
        await settle()
      },
      fail: async () => {
        answers.shift()!.reject(new Error('read failed'))
        await settle()
      },
      readAgain: async () => {
        void client.invalidateQueries({ queryKey: listKey })
        await sleep(0)
      },
      stop: () => {
        stopList()
        stopObserver()
      },
    }
  }

  // The answer was made before the pod went, and came after its DELETED: the row stayed until the list's next read.
  it('a pod deleted while a RESYNC read is on its way is gone once the answer comes', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const list = open()
    await list.answer([pod('web'), pod('worker')])
    listener!(frame('RESYNC', { path }))
    await sleep(5)
    expect(list.queryFn).toHaveBeenCalledTimes(2)
    await list.send('DELETED', pod('worker'))
    expect(names(list.rows())).toEqual(['web'])
    await list.answer([pod('web'), pod('worker')])
    expect(names(list.rows())).toEqual(['web'])
    list.stop()
  })

  it('a pod made while the list is read is there once the answer comes, where the next read puts it', async () => {
    const list = open()
    await list.answer([pod('api'), pod('web')])
    await list.readAgain()
    await list.send('ADDED', pod('cache'))
    await list.answer([pod('api'), pod('web')])
    expect(names(list.rows())).toEqual(['api', 'cache', 'web'])
    list.stop()
  })

  it('a change that comes while the list is read stays once the answer comes', async () => {
    const list = open()
    await list.answer([pod('web', 'Pending')])
    await list.readAgain()
    await list.send('MODIFIED', pod('web', 'Running'))
    await list.answer([pod('web', 'Pending')])
    expect(list.rows()).toEqual([pod('web', 'Running')])
    list.stop()
  })

  // Rows carry no version, so a frame older than the answer is applied too; the frame of what changed after it follows on
  // the same watch, which has gone on since before the read.
  it('a frame older than the answer brings a deleted row back only until that row\'s next frame', async () => {
    const list = open()
    await list.answer([pod('web'), pod('worker', 'Running')])
    await list.readAgain()
    await list.send('MODIFIED', pod('worker', 'Terminating'))
    await list.answer([pod('web')])
    expect(names(list.rows())).toEqual(['web', 'worker'])
    await list.send('DELETED', pod('worker', 'Terminating'))
    expect(names(list.rows())).toEqual(['web'])
    list.stop()
  })

  it('frames that came before a read are not applied again to its answer', async () => {
    const list = open()
    await list.answer([pod('web'), pod('worker')])
    await list.send('DELETED', pod('worker'))
    await list.readAgain()
    await list.answer([pod('web'), pod('worker-2')])
    expect(names(list.rows())).toEqual(['web', 'worker-2'])
    list.stop()
  })

  it('a read that fails leaves its frames out of the next answer', async () => {
    const list = open()
    await list.answer([pod('web')])
    await list.readAgain()
    await list.send('ADDED', pod('job-1'))
    await list.fail()
    expect(names(list.rows())).toEqual(['job-1', 'web'])
    await list.readAgain()
    await list.answer([pod('web')])
    expect(names(list.rows())).toEqual(['web'])
    list.stop()
  })

  // A list still on its first read is not read again for a RESYNC: the frames held are all its answer gets. A row deleted
  // while the watch was gone comes back with it, having no DELETED frame.
  it('a RESYNC during the first read keeps the frames held, and they are applied to its answer', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const list = open()
    await list.send('MODIFIED', pod('web', 'Running'))
    await list.send('MODIFIED', pod('worker', 'Running'))
    listener!(frame('RESYNC', { path }))
    await sleep(5)
    await list.answer([pod('web', 'Pending')])
    expect(list.rows()).toEqual([pod('web', 'Running'), pod('worker', 'Running')])
    expect(list.queryFn).toHaveBeenCalledTimes(1)
    list.stop()
  })

  // A grant over several namespaces: one list, a watch for each, and each starts over on its own.
  const otherPath = '/api/v1/namespaces/other/pods'
  const otherPod = (status: string) => ({ name: 'api', namespace: 'other', status })
  const sendFrom = (from: string, type: string, object: object) => listener!(frame('DATA', { path: from, data: { type, object } }))

  it('during the first read, a RESYNC of one namespace keeps what another one changed', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const list = open(undefined, [path, otherPath])
    sendFrom(otherPath, 'MODIFIED', otherPod('Running'))
    listener!(frame('RESYNC', { path }))
    await sleep(5)
    await list.answer([pod('web'), otherPod('Pending')])
    expect(list.rows()).toEqual([pod('web'), otherPod('Running')])
    list.stop()
  })

  it('during the first read, the RESYNCs of two namespaces one after the other keep what the first one sent', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const list = open(undefined, [path, otherPath])
    listener!(frame('RESYNC', { path }))
    sendFrom(path, 'ADDED', pod('web', 'Running'))
    listener!(frame('RESYNC', { path: otherPath }))
    sendFrom(otherPath, 'ADDED', otherPod('Running'))
    await sleep(5)
    await list.answer([pod('web', 'Pending'), otherPod('Running')])
    expect(list.rows()).toEqual([pod('web', 'Running'), otherPod('Running')])
    list.stop()
  })

  it('on a list already read, a RESYNC of one namespace drops its own held frames and no other', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const list = open(undefined, [path, otherPath])
    await list.answer([pod('web'), otherPod('Pending')])
    await list.readAgain()
    sendFrom(path, 'ADDED', pod('worker'))
    sendFrom(otherPath, 'MODIFIED', otherPod('Running'))
    listener!(frame('RESYNC', { path }))
    await list.answer([pod('web'), otherPod('Pending')])
    expect(list.rows()).toEqual([pod('web'), otherPod('Running')])
    list.stop()
  })

  it('a frame after a RESYNC is applied to the answer, and one before it is not', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const list = open()
    await list.answer([pod('web'), pod('worker')])
    await list.readAgain()
    await list.send('MODIFIED', pod('worker', 'Terminating'))
    listener!(frame('RESYNC', { path }))
    await list.send('ADDED', pod('cache'))
    await list.answer([pod('web')])
    expect(names(list.rows())).toEqual(['cache', 'web'])
    list.stop()
  })

  it('a list that gathers its frames leaves out those still gathered when the RESYNC comes', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const list = open(50)
    await list.answer([pod('web'), pod('worker')])
    await list.readAgain()
    listener!(frame('DATA', { path, data: { type: 'MODIFIED', object: pod('worker', 'Terminating') } }))
    listener!(frame('RESYNC', { path }))
    listener!(frame('DATA', { path, data: { type: 'ADDED', object: pod('cache') } }))
    await list.answer([pod('web')])
    expect(names(list.rows())).toEqual(['cache', 'web'])
    list.stop()
  })

  it('frames that come before the first answer are applied to it', async () => {
    const list = open()
    await list.send('MODIFIED', pod('web', 'Running'))
    await list.send('DELETED', pod('worker'))
    expect(list.rows()).toBeUndefined()
    await list.answer([pod('web', 'Pending'), pod('worker')])
    expect(list.rows()).toEqual([pod('web', 'Running')])
    list.stop()
  })

  it('a list that gathers its frames applies them again to the answer too', async () => {
    const list = open(10)
    await list.answer([pod('web'), pod('worker')])
    await list.readAgain()
    await list.send('DELETED', pod('worker'))
    await list.send('ADDED', pod('cache'))
    await list.answer([pod('web'), pod('worker')])
    expect(names(list.rows())).toEqual(['cache', 'web'])
    list.stop()
  })

  // React reads the query once the notifications of a change are out: the answer and the frames applied to it are one.
  it('the screen gets the answer with the frames on it, never the answer alone', async () => {
    const list = open()
    await list.answer([pod('web'), pod('worker')])
    const observer = new QueryObserver(list.client, { queryKey: listKey, enabled: false })
    const seen: string[][] = []
    const stopSeen = observer.subscribe(notifyManager.batchCalls(() => seen.push(names(observer.getCurrentResult().data))))
    await list.readAgain()
    await list.send('DELETED', pod('worker'))
    seen.length = 0
    await list.answer([pod('web'), pod('worker')])
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every((rows) => !rows.includes('worker'))).toBe(true)
    stopSeen()
    list.stop()
  })

  it('applies nothing once the list is gone', async () => {
    const list = open()
    await list.answer([pod('web'), pod('worker')])
    await list.readAgain()
    await list.send('DELETED', pod('worker'))
    // another screen keeps the query, so the read goes on without this list
    const stopKeep = new QueryObserver(list.client, { queryKey: listKey, enabled: false }).subscribe(() => {})
    list.stop()
    await list.answer([pod('web'), pod('worker')])
    expect(names(list.rows())).toEqual(['web', 'worker'])
    stopKeep()
  })
})
