import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver, type QueryFunctionContext } from '@tanstack/react-query'
import { followList } from './useKubeWatchList'
import { watchMultiplexer } from './watchMultiplexer'
import { setCurrentClusterRef } from './clusterRef'
import { FIRST_FRAME_WAIT_MS, FIRST_ROWS_WAIT_MS, firstRowsOn, rowsFirst } from './firstRows'

// The list pages of the kinds whose list reads the server shares (k8s-service routes/shared_lists.go): each reads through
// rowsFirst, and no other page does.
const pageSources = import.meta.glob(['../pages/**/*.tsx', '../pages/**/*.ts', '!../pages/**/*.test.*'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const FIRST_ROWS_PAGES = [
  'cluster/Leases.tsx',
  'cluster/LimitRanges.tsx',
  'cluster/MutatingWebhookConfigurations.tsx',
  'cluster/PriorityClasses.tsx',
  'cluster/ResourceQuotas.tsx',
  'cluster/RuntimeClasses.tsx',
  'cluster/ValidatingWebhookConfigurations.tsx',
  'configuration/ConfigMaps.tsx',
  'custom-resources/CustomResourceDefinitions.tsx',
  'network/EndpointSlices.tsx',
  'network/Endpoints.tsx',
  'network/IngressClasses.tsx',
  'network/Ingresses.tsx',
  'network/NetworkPolicies.tsx',
  'network/Services.tsx',
  'security/ClusterRoleBindings.tsx',
  'security/ClusterRoles.tsx',
  'security/RoleBindings.tsx',
  'security/Roles.tsx',
  'security/ServiceAccounts.tsx',
  'storage/PersistentVolumeClaims.tsx',
  'storage/PersistentVolumes.tsx',
  'storage/StorageClasses.tsx',
  'storage/VolumeAttachments.tsx',
  'workloads/CronJobs.tsx',
  'workloads/DaemonSets.tsx',
  'workloads/Deployments.tsx',
  'workloads/HPAs.tsx',
  'workloads/Jobs.tsx',
  'workloads/PDBs.tsx',
  'workloads/ReplicaSets.tsx',
  'workloads/StatefulSets.tsx',
]

const listKey = ['workloads', 'deployments', 'demo']
const path = '/apis/apps/v1/namespaces/demo/deployments'
const row = (name: string, status = 'Available') => ({ name, namespace: 'demo', status })
const names = (rows: unknown) => (rows as { name: string }[] | undefined)?.map((one) => one.name)
const frame = (type: string, extra: object = {}) => ({ type, clusterId: 'self', path, query: 'watch=1', ...extra })
const resyncRows = (n: number) => frame('RESYNC', { n, data: { rows: true } })
const rowsOf = (n: number, rows: unknown) => frame('ROWS', { n, data: rows })
const rowsEnd = (n: number, count: number) => frame('ROWS_END', { n, data: { count } })
const rowsNone = (reason: string, n?: number) => frame('ROWS_NONE', { ...(n === undefined ? {} : { n }), data: { reason } })
const change = (type: string, object: object) => frame('DATA', { data: { type, object } })
const on = { prometheus: { enabled: true }, sharedWatch: { firstRows: true } }

describe('a shared list that takes its first rows from its watch', () => {
  let listener: ((message: unknown) => void) | undefined
  let closed: (() => void) | undefined
  let silentListener: (() => void) | undefined
  let requests: unknown[]
  let answered: boolean
  let refused: boolean
  let silent: boolean

  beforeEach(() => {
    vi.useFakeTimers()
    setCurrentClusterRef('self')
    listener = undefined
    closed = undefined
    silentListener = undefined
    requests = []
    answered = false
    refused = false
    silent = false
    vi.spyOn(watchMultiplexer, 'refuses').mockImplementation(() => refused)
    vi.spyOn(watchMultiplexer, 'silent').mockImplementation(() => silent)
    vi.spyOn(watchMultiplexer, 'onSilent').mockImplementation((l: () => void) => {
      silentListener = l
      return () => {
        silentListener = undefined
      }
    })
    vi.spyOn(watchMultiplexer, 'subscribe').mockImplementation(async (msg, l) => {
      requests.push(msg)
      listener = l as (message: unknown) => void
      return () => {}
    })
    vi.spyOn(watchMultiplexer, 'unsubscribe').mockImplementation(() => {})
    vi.spyOn(watchMultiplexer, 'answers').mockImplementation(() => answered)
    vi.spyOn(watchMultiplexer, 'follows').mockImplementation(() => false)
    vi.spyOn(watchMultiplexer, 'onSocketClosed').mockImplementation((l: () => void) => {
      closed = l
      return () => {
        closed = undefined
      }
    })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    setCurrentClusterRef('')
  })

  // A page as React draws it: its useQuery's observer is made, then subscribed (the read starts), then the watch of the
  // same drawing starts; watchFirst draws the two the other way round.
  function open(options: { switchOn?: boolean; throughRowsFirst?: boolean; watchFirst?: boolean; gatherEveryMs?: number } = {}) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    if (options.switchOn !== false) client.setQueryData(['cluster-features', 'self'], on)
    let reads = 0
    const get = vi.fn(async () => {
      reads += 1
      return [row(`read-${reads}`)]
    })
    const observer = new QueryObserver(client, { queryKey: listKey, queryFn: options.throughRowsFirst === false ? get : rowsFirst(get) })
    const watch = () =>
      followList(client, { clusterId: 'self', paths: [path], query: 'watch=1', queryKey: listKey, gatherEveryMs: options.gatherEveryMs, firstRows: firstRowsOn(client) })
    let stopList: () => void
    let stopObserver: () => void
    if (options.watchFirst) {
      stopList = watch()
      stopObserver = observer.subscribe(() => {})
    } else {
      stopObserver = observer.subscribe(() => {})
      stopList = watch()
    }
    return {
      client,
      get,
      rows: () => client.getQueryData(listKey),
      send: (message: unknown) => listener!(message),
      stop: () => {
        stopList()
        stopObserver()
      },
    }
  }

  describe('with the switch off', () => {
    it('reads at once, as the read it wraps', () => {
      const client = new QueryClient()
      const get = vi.fn(async () => [row('web')])
      const context = { client, queryKey: ['configuration', 'configmaps', 'all'], signal: new AbortController().signal, meta: undefined } as unknown as QueryFunctionContext
      void rowsFirst(get)(context)
      expect(get).toHaveBeenCalledTimes(1)
    })

    it('asks with the REQUEST it asked with before and reads again after a RESYNC, as before', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0)
      const list = open({ switchOn: false })
      await vi.advanceTimersByTimeAsync(0)
      expect(requests.map((msg) => JSON.stringify(msg))).toEqual(['{"type":"REQUEST","clusterId":"self","path":"/apis/apps/v1/namespaces/demo/deployments","query":"watch=1"}'])
      expect(list.get).toHaveBeenCalledTimes(1)
      expect(names(list.rows())).toEqual(['read-1'])

      list.send(frame('RESYNC'))
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(2)
      expect(names(list.rows())).toEqual(['read-2'])
      list.stop()
    })

    it('a list whose read does not go through rowsFirst asks as before with the switch on', async () => {
      const list = open({ throughRowsFirst: false })
      await vi.advanceTimersByTimeAsync(0)
      expect(requests).toEqual([{ type: 'REQUEST', clusterId: 'self', path, query: 'watch=1' }])
      expect(list.get).toHaveBeenCalledTimes(1)
      list.stop()
    })
  })

  describe('with the switch on', () => {
    it.each([false, true])('takes the rows its watch brings and reads nothing (watch drawn first: %s)', async (watchFirst) => {
      const list = open({ watchFirst })
      await vi.advanceTimersByTimeAsync(0)
      expect(requests).toEqual([{ type: 'REQUEST', clusterId: 'self', path, query: 'watch=1', rows: true }])
      expect(list.rows()).toBeUndefined()

      list.send(resyncRows(1))
      list.send(rowsOf(1, [row('api'), row('web')]))
      list.send(rowsEnd(1, 2))
      await vi.advanceTimersByTimeAsync(0)
      expect(names(list.rows())).toEqual(['api', 'web'])
      await vi.advanceTimersByTimeAsync(60_000)
      expect(list.get).not.toHaveBeenCalled()
      list.stop()
    })

    it('a list that asked goes by its frames when a later features answer says off', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.client.setQueryData(['cluster-features', 'self'], { prometheus: { enabled: true } })
      list.send(resyncRows(1))
      list.send(rowsOf(1, [row('web')]))
      list.send(rowsEnd(1, 1))
      await vi.advanceTimersByTimeAsync(0)
      expect(names(list.rows())).toEqual(['web'])
      list.send(resyncRows(2))
      list.send(rowsOf(2, [row('web'), row('api')]))
      list.send(rowsEnd(2, 2))
      await vi.advanceTimersByTimeAsync(0)
      expect(names(list.rows())).toEqual(['web', 'api'])
      expect(list.get).not.toHaveBeenCalled()
      list.stop()
    })

    it('reads at once when the server sends no rows for the turn (ROWS_NONE)', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.send(resyncRows(1))
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).not.toHaveBeenCalled()
      list.send(rowsNone('off', 1))
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(1)
      expect(names(list.rows())).toEqual(['read-1'])
      list.stop()
    })

    it('reads at once when the list is too long to come as rows (ROWS_NONE big)', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.send(resyncRows(1))
      await vi.advanceTimersByTimeAsync(0)
      list.send(rowsNone('big', 1))
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(1)
      expect(names(list.rows())).toEqual(['read-1'])
      await vi.advanceTimersByTimeAsync(FIRST_ROWS_WAIT_MS)
      expect(list.get).toHaveBeenCalledTimes(1)
      list.stop()
    })

    it('joins the rows of a turn that come in several ROWS, in order, and reads nothing', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.send(resyncRows(1))
      list.send(rowsOf(1, [row('api'), row('cache')]))
      list.send(rowsOf(1, [row('web')]))
      list.send(rowsOf(1, [row('worker')]))
      list.send(rowsEnd(1, 4))
      await vi.advanceTimersByTimeAsync(0)
      expect(names(list.rows())).toEqual(['api', 'cache', 'web', 'worker'])
      await vi.advanceTimersByTimeAsync(60_000)
      expect(list.get).not.toHaveBeenCalled()
      list.stop()
    })

    it('reads at once when the list is off the shared watch (ROWS_NONE with no turn)', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.send(rowsNone('nohub'))
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(1)
      list.send(change('ADDED', row('read-1')))
      await vi.advanceTimersByTimeAsync(60_000)
      expect(list.get).toHaveBeenCalledTimes(1)
      list.stop()
    })

    it('reads once it has waited its time for the first frame', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(FIRST_FRAME_WAIT_MS - 1)
      expect(list.get).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(list.get).toHaveBeenCalledTimes(1)
      expect(names(list.rows())).toEqual(['read-1'])
      list.stop()
    })

    it('reads once it has waited its time for the rows of the turn the RESYNC opened', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(5_000)
      list.send(resyncRows(1))
      await vi.advanceTimersByTimeAsync(FIRST_ROWS_WAIT_MS - 1)
      expect(list.get).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(list.get).toHaveBeenCalledTimes(1)
      // rows of that turn that come late are left
      list.send(rowsOf(1, [row('late')]))
      list.send(rowsEnd(1, 1))
      await vi.advanceTimersByTimeAsync(0)
      expect(names(list.rows())).toEqual(['read-1'])
      list.stop()
    })

    it('reads when ROWS_END counts other rows than came', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.send(resyncRows(1))
      list.send(rowsOf(1, [row('api'), row('web')]))
      list.send(rowsEnd(1, 3))
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(1)
      expect(names(list.rows())).toEqual(['read-1'])
      list.stop()
    })

    it('reads when the rows are not a list', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.send(resyncRows(1))
      list.send(rowsOf(1, { items: [] }))
      list.send(rowsEnd(1, 0))
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(1)
      list.stop()
    })

    it.each([undefined, 10])('applies the changes that came during the first rows to them, in order (gathered every %s ms)', async (gatherEveryMs) => {
      const list = open({ gatherEveryMs })
      await vi.advanceTimersByTimeAsync(0)
      list.send(resyncRows(1))
      list.send(change('MODIFIED', row('web', 'Progressing')))
      list.send(change('DELETED', row('worker')))
      list.send(change('ADDED', row('cache')))
      list.send(rowsOf(1, [row('web', 'Available'), row('worker')]))
      list.send(rowsEnd(1, 2))
      await vi.advanceTimersByTimeAsync(50)
      expect(list.rows()).toEqual([row('cache'), row('web', 'Progressing')])
      expect(list.get).not.toHaveBeenCalled()
      list.stop()
    })

    it('leaves the frames of a turn another RESYNC replaced', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.send(resyncRows(1))
      list.send(resyncRows(2))
      list.send(rowsOf(1, [row('before')]))
      list.send(rowsEnd(1, 1))
      await vi.advanceTimersByTimeAsync(0)
      expect(list.rows()).toBeUndefined()
      list.send(rowsOf(2, [row('after')]))
      list.send(rowsEnd(2, 1))
      await vi.advanceTimersByTimeAsync(0)
      expect(names(list.rows())).toEqual(['after'])
      expect(list.get).not.toHaveBeenCalled()
      list.stop()
    })

    it('an open list does not read again after a RESYNC: the rows stay until the turn\'s rows come', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.send(resyncRows(1))
      list.send(rowsOf(1, [row('web'), row('worker')]))
      list.send(rowsEnd(1, 2))
      await vi.advanceTimersByTimeAsync(0)
      expect(names(list.rows())).toEqual(['web', 'worker'])

      list.send(resyncRows(2))
      await vi.advanceTimersByTimeAsync(0)
      expect(list.client.getQueryState(listKey)?.fetchStatus).toBe('fetching')
      expect(names(list.rows())).toEqual(['web', 'worker'])
      // the turn's rows were read before this change came
      list.send(change('DELETED', row('worker')))
      await vi.advanceTimersByTimeAsync(0)
      expect(names(list.rows())).toEqual(['web'])
      list.send(rowsOf(2, [row('web'), row('worker')]))
      list.send(rowsEnd(2, 2))
      await vi.advanceTimersByTimeAsync(0)
      expect(names(list.rows())).toEqual(['web'])
      await vi.advanceTimersByTimeAsync(60_000)
      expect(list.get).not.toHaveBeenCalled()
      list.stop()
    })

    it('an open list told ROWS_NONE after a RESYNC reads within the seconds a RESYNC\'s read takes', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.5)
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.send(resyncRows(1))
      list.send(rowsOf(1, [row('web')]))
      list.send(rowsEnd(1, 1))
      await vi.advanceTimersByTimeAsync(0)
      list.send(resyncRows(2))
      list.send(rowsNone('failed', 2))
      await vi.advanceTimersByTimeAsync(2_499)
      expect(list.get).not.toHaveBeenCalled()
      expect(names(list.rows())).toEqual(['web'])
      await vi.advanceTimersByTimeAsync(1)
      expect(list.get).toHaveBeenCalledTimes(1)
      expect(names(list.rows())).toEqual(['read-1'])
      list.stop()
    })

    it.each([
      ['a refusal', frame('ERROR', { error: { message: 'no', reason: 'scope' } })],
      ['a RESYNC without rows (a server before them)', frame('RESYNC')],
      ['a change before any RESYNC', change('ADDED', row('web'))],
    ])('reads at once on %s', async (_name, message) => {
      // a RESYNC without rows also reads again later as before: not within this test's time
      vi.spyOn(Math, 'random').mockReturnValue(0.9999)
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.send(message)
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(1)
      list.stop()
    })

    it('reads at once when its socket closes while it waits', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.send(resyncRows(1))
      closed!()
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(1)
      list.stop()
    })

    it('reads at once when it joins a watch that has answered on this socket, as no RESYNC comes for it', async () => {
      answered = true
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(1)
      list.stop()
    })

    it('reads nothing once the list is gone', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.stop()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(list.get).not.toHaveBeenCalled()
    })

    it('a read asked for by hand, as after a delete, reads at once', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.send(resyncRows(1))
      list.send(rowsOf(1, [row('web')]))
      list.send(rowsEnd(1, 1))
      await vi.advanceTimersByTimeAsync(0)
      void list.client.invalidateQueries({ queryKey: listKey })
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(1)
      list.stop()
    })

    it('a read asked for by hand after a turn past its time reads at once', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.send(resyncRows(1))
      list.send(rowsOf(1, [row('web')]))
      list.send(rowsEnd(1, 1))
      await vi.advanceTimersByTimeAsync(0)
      list.send(resyncRows(2))
      await vi.advanceTimersByTimeAsync(FIRST_ROWS_WAIT_MS + 5_000)
      expect(list.get).toHaveBeenCalledTimes(1)
      void list.client.invalidateQueries({ queryKey: listKey })
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(2)
      list.stop()
    })
  })

  // A refused watch gets no frame until the server answers it otherwise: every read of its list goes as before the first
  // rows, at once, with no wait for a first frame and no spread.
  describe('a list whose watch was refused', () => {
    const limited = frame('ERROR', { error: { message: 'max subscriptions reached for the server (2000), cannot create new watch', reason: 'limit', limit_scope: 'server' } })
    const forbidden = frame('ERROR', { error: { message: 'deployments is forbidden', reason: 'forbidden' } })

    it('reads on the clock of the limit at once: 45 s and its spread, not 15 s more and a RESYNC\'s spread', async () => {
      // the clock at 45 s + 0.5 × 30 s; a RESYNC's spread would be 2.5 s
      vi.spyOn(Math, 'random').mockReturnValue(0.5)
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.send(limited)
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(60_000 - 1)
      expect(list.get).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(list.get).toHaveBeenCalledTimes(2)
      expect(names(list.rows())).toEqual(['read-2'])
      await vi.advanceTimersByTimeAsync(60_000)
      expect(list.get).toHaveBeenCalledTimes(3)
      list.stop()
    })

    it.each([['the limit', limited], ['the grant', forbidden]])('reads at once when asked by hand after a refusal (%s), as Refresh does', async (_name, refusal) => {
      vi.spyOn(Math, 'random').mockReturnValue(0.9999)
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.send(refusal)
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(1)
      void list.client.invalidateQueries({ queryKey: listKey })
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(2)
      void list.client.invalidateQueries({ queryKey: listKey })
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(3)
      list.stop()
    })

    it('a read waiting when the refusal comes reads at once, the rows on screen or not', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.9999)
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.send(resyncRows(1))
      list.send(rowsOf(1, [row('web')]))
      list.send(rowsEnd(1, 1))
      await vi.advanceTimersByTimeAsync(0)
      // the socket came back and asked again: a read asked for meanwhile waits for the new socket's first frame
      closed!()
      void list.client.invalidateQueries({ queryKey: listKey })
      await vi.advanceTimersByTimeAsync(1_000)
      expect(list.get).not.toHaveBeenCalled()
      list.send(forbidden)
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(1)
      expect(names(list.rows())).toEqual(['read-1'])
      list.stop()
    })

    it('a list opened on a watch this socket refused reads at once, as no frame comes for it', async () => {
      refused = true
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(1)
      list.stop()
    })

    it('waits for its rows again once the server answers otherwise: a RESYNC opens a turn and its rows answer the list', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.send(limited)
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(1)
      list.send(resyncRows(1))
      list.send(rowsOf(1, [row('web')]))
      list.send(rowsEnd(1, 1))
      await vi.advanceTimersByTimeAsync(0)
      expect(names(list.rows())).toEqual(['web'])
      // a turn the server opens again is waited for, not read past
      list.send(resyncRows(2))
      void list.client.invalidateQueries({ queryKey: listKey })
      await vi.advanceTimersByTimeAsync(1_000)
      list.send(rowsOf(2, [row('web'), row('api')]))
      list.send(rowsEnd(2, 2))
      await vi.advanceTimersByTimeAsync(0)
      expect(names(list.rows())).toEqual(['web', 'api'])
      await vi.advanceTimersByTimeAsync(120_000)
      expect(list.get).toHaveBeenCalledTimes(1)
      list.stop()
    })

    it('waits for the first frame again once its socket closed, since the next socket asks again', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.send(forbidden)
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(1)
      closed!()
      void list.client.invalidateQueries({ queryKey: listKey })
      await vi.advanceTimersByTimeAsync(1_000)
      expect(list.get).toHaveBeenCalledTimes(1)
      list.send(resyncRows(1))
      list.send(rowsOf(1, [row('web')]))
      list.send(rowsEnd(1, 1))
      await vi.advanceTimersByTimeAsync(0)
      expect(names(list.rows())).toEqual(['web'])
      expect(list.get).toHaveBeenCalledTimes(1)
      list.stop()
    })
  })

  // A socket of a server that answers carries its ALIVE first, right behind its open: one that has carried nothing
  // (watchMultiplexer SILENT_OPEN_MS) has no first frame coming, and its lists read themselves.
  describe('a list on a socket that says nothing', () => {
    it('reads at once on a socket already silent', async () => {
      silent = true
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(1)
      list.stop()
    })

    it('reads once its socket is found silent, not after the first frame wait, and goes on by the frames that come later', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(2_000)
      expect(list.get).not.toHaveBeenCalled()
      silent = true
      silentListener!()
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).toHaveBeenCalledTimes(1)
      expect(names(list.rows())).toEqual(['read-1'])

      // the server answers after all
      silent = false
      list.send(resyncRows(1))
      list.send(rowsOf(1, [row('web')]))
      list.send(rowsEnd(1, 1))
      await vi.advanceTimersByTimeAsync(0)
      expect(names(list.rows())).toEqual(['web'])
      expect(list.get).toHaveBeenCalledTimes(1)
      list.stop()
    })

    it('a list on a socket that has said something (its ALIVE) keeps the wait for its rows', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(FIRST_FRAME_WAIT_MS - 1_000)
      expect(list.get).not.toHaveBeenCalled()
      list.send(resyncRows(1))
      list.send(rowsOf(1, [row('web')]))
      list.send(rowsEnd(1, 1))
      await vi.advanceTimersByTimeAsync(0)
      expect(names(list.rows())).toEqual(['web'])
      expect(list.get).not.toHaveBeenCalled()
      list.stop()
    })

    it('a silent socket heard after a turn opened changes nothing of that turn', async () => {
      const list = open()
      await vi.advanceTimersByTimeAsync(0)
      list.send(resyncRows(1))
      await vi.advanceTimersByTimeAsync(0)
      silentListener!()
      await vi.advanceTimersByTimeAsync(0)
      expect(list.get).not.toHaveBeenCalled()
      list.send(rowsOf(1, [row('web')]))
      list.send(rowsEnd(1, 1))
      await vi.advanceTimersByTimeAsync(0)
      expect(names(list.rows())).toEqual(['web'])
      list.stop()
    })
  })

  it('every list page of a kind whose list reads are shared reads through rowsFirst, and no other page does', () => {
    const through = Object.entries(pageSources)
      .filter(([, src]) => src.includes('rowsFirst('))
      .map(([file]) => file.replace('../pages/', ''))
      .sort()
    expect(through).toEqual([...FIRST_ROWS_PAGES].sort())
    for (const file of FIRST_ROWS_PAGES) expect(pageSources[`../pages/${file}`]).toContain('queryFn: rowsFirst(')
  })
})
