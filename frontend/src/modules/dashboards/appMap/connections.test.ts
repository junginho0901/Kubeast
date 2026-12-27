import { describe, expect, it } from 'vitest'

import type { NfmResult } from '@/services/api/types'
import { connsOfHubble, connsOfNfm, connectionsTold, peersOfBox, relatedOf, unplacedCount, type FlowAnswer, type FlowGroup } from './connections'
import { zoneStats } from './zones'
import { availabilityOf } from './useConnections'
import { isCancelled, zonesKept } from './connectionsRead'
import type { ClusterFeatures } from '@/services/api/types'

const self = { kind: 'Deployment', namespace: 'shop', name: 'web' }
const web = (pod: string, node = '') => ({ namespace: 'shop', pod, workload: { kind: 'Deployment', name: 'web' }, node })
const api = (pod: string) => ({ namespace: 'shop', pod, workload: { kind: 'Deployment', name: 'api' } })
const group = (source: FlowGroup['source'], destination: FlowGroup['destination']): FlowGroup => ({ source, destination, observed: [], verdict: 'FORWARDED', count: 5, replies: 5, first: '', last: '' })
const answer = (groups: FlowGroup[], over: Partial<FlowAnswer> = {}): FlowAnswer => ({ cluster: 'c1', mode: 'proxy', namespace: 'shop', since: '15m', groups, flows: [], truncated: false, ...over })

describe('the connections of a Hubble answer', () => {
  it('keeps the app\'s end first, whichever side began the connection', () => {
    const set = connsOfHubble(answer([group(web('web-1'), api('api-1')), group(api('api-2'), web('web-2')), group(api('api-1'), api('api-2'))]), self)
    expect(set.conns.map((c) => [c.own.pod, c.peer.pod, c.dir])).toEqual([['web-1', 'api-1', 'out'], ['web-2', 'api-2', 'in']])
    expect(set.skipped).toBe(1)
    expect(set.conns[0].peer.workload).toBe('Deployment/shop/api')
  })

  it('says a cut answer is cut, and a hidden peer is a namespace only, never a pod or a workload', () => {
    const hidden = { namespace: 'ops', ip: '10.0.0.9' }
    const set = connsOfHubble(answer([group(web('web-1'), hidden)], { truncated: true, redacted: true }), self)
    expect(set).toMatchObject({ truncated: true, redacted: true })
    expect(set.conns[0].peer).toMatchObject({ pod: '', workload: '', namespace: 'ops', outside: false })
    // an address of the world identity (or a CIDR one) is outside the cluster
    expect(connsOfHubble(answer([group(web('web-1'), { ip: '93.184.216.34', identity: 2 })]), self).conns[0].peer).toMatchObject({ outside: true, where: 'outside' })
    expect(connsOfHubble(answer([group(web('web-1'), { ip: '1.1.1.1', identity: (1 << 24) + 7 })]), self).conns[0].peer.where).toBe('outside')
  })

  it('does not call a node, the API server or a Service address "outside the cluster", nor an end with no identity', () => {
    const peerOf = (end: object) => connsOfHubble(answer([group(web('web-1'), end)]), self).conns[0].peer
    expect(peerOf({ ip: '10.0.0.1', identity: 1 })).toMatchObject({ outside: false, where: 'cluster' })
    expect(peerOf({ ip: '10.0.0.2', identity: 6 })).toMatchObject({ outside: false, where: 'cluster' })
    expect(peerOf({ ip: '10.0.0.3', identity: 7 })).toMatchObject({ outside: false, where: 'cluster' })
    expect(peerOf({ ip: '172.20.0.9', service_address: true })).toMatchObject({ outside: false, where: 'cluster' })
    expect(peerOf({ ip: '10.0.0.4' })).toMatchObject({ outside: false, where: 'unknown' })
  })

  it('leaves out the names of a Calico pod set, which is not a pod', () => {
    const set = connsOfHubble(answer([group({ namespace: 'shop', pod: 'web-*' }, api('api-1'))]), { ...self, kind: 'Pod', name: 'web-abcde' })
    expect(set.conns[0].own.pod).toBe('')
  })
})

describe('the rows of a Network Flow Monitor answer', () => {
  const res = (rows: NfmResult['rows']): NfmResult => ({ cluster: 'c1', monitor: 'm', namespace: 'shop', metric: 'DATA_TRANSFERRED', unit: 'Bytes', view: 'cluster', range: '1h', rows, truncated: false })
  it('counts bytes, takes the zone and instance from the row and does not say a direction', () => {
    const own = { namespace: 'shop', pod: 'web-1', workload: { kind: 'Deployment', name: 'web' }, az: 'az-a', instance: 'i-1' }
    const peer = { namespace: 'shop', pod: 'api-1', workload: { kind: 'Deployment', name: 'api' }, az: 'az-b', instance: 'i-2' }
    const set = connsOfNfm(res([{ local: peer, remote: own, value: 2048, category: 'x' }, { local: peer, remote: { ip: '1.2.3.4' }, value: 1, category: 'x' }]), self)
    expect(set.unit).toBe('bytes')
    expect(set.skipped).toBe(1)
    expect(set.conns).toHaveLength(1)
    expect(set.conns[0]).toMatchObject({ weight: 2048, dir: '', own: { pod: 'web-1', az: 'az-a', node: 'i-1' }, peer: { pod: 'api-1', az: 'az-b' } })
  })

  // the App map reads the traffic inside the cluster only (INTRA_AZ, INTER_AZ): a host network pod comes as its node's
  // address, a Service of a namespace the reader may not list as its address
  it('says an end with no name is not known, not outside the cluster', () => {
    const own = { namespace: 'shop', pod: 'web-1', workload: { kind: 'Deployment', name: 'web' }, az: 'az-a', instance: 'i-1' }
    const set = connsOfNfm(res([{ local: own, remote: { ip: '10.0.2.7', az: 'az-b', instance: 'i-2' }, value: 9, category: 'INTER_AZ' }]), self)
    expect(set.conns[0].peer).toMatchObject({ outside: false, where: 'unknown', az: 'az-b', label: '10.0.2.7' })
  })
})

describe('a peer whose zone is not shown', () => {
  // a peer outside the reader's namespaces comes without its zone; the row's category still says whether the two differ
  it('is counted by the row\'s category, with nothing more of the peer', () => {
    const own = { namespace: 'shop', pod: 'web-1', workload: { kind: 'Deployment', name: 'web' }, az: 'az-a', instance: 'i-1' }
    const hidden = (ip: string) => ({ namespace: 'ops', ip })
    const set = connsOfNfm({ cluster: 'c1', monitor: 'm', namespace: 'shop', metric: 'DATA_TRANSFERRED', unit: 'Bytes', view: 'cluster', range: '1h', truncated: false, rows: [
      { local: own, remote: hidden('10.0.2.7'), value: 3072, category: 'INTER_AZ' },
      { local: own, remote: hidden('10.0.1.8'), value: 1024, category: 'INTRA_AZ' },
    ] }, self)
    expect(zoneStats(set)).toMatchObject({ crossed: 3072, known: 4096, unknown: 0, percent: 75 })
    expect(set.conns.map((c) => [c.peer.az, c.peer.node, c.peer.pod])).toEqual([['', '', ''], ['', '', '']])
  })
})

describe('which pods light up', () => {
  const set = connsOfHubble(answer([group(web('web-1'), api('api-1')), group(web('web-2'), api('api-2')), group(api('api-1'), web('web-2'))]), self)
  it('lights the peers a held pod really talked to, both ways', () => {
    const rel = relatedOf(set.conns, { side: 'own', key: 'web-2' })
    expect([...(rel?.peer ?? [])].sort()).toEqual(['Deployment/shop/api', 'shop/api-1', 'shop/api-2'])
    expect([...(rel?.own ?? [])]).toEqual(['web-2'])
    const relPeer = relatedOf(set.conns, { side: 'peer', key: 'shop/api-1' })
    expect([...(relPeer?.own ?? [])].sort()).toEqual(['web-1', 'web-2'])
    expect(relatedOf(set.conns, { side: 'own', key: 'web-1' })?.peer.has('shop/api-2')).toBe(false)
    expect(relatedOf(set.conns, null)).toBeNull()
  })

  it('lists a box\'s pods with their connections and counts those with no box', () => {
    expect(peersOfBox(set.conns, 'Deployment/shop/api')).toEqual([{ key: 'shop/api-1', label: 'api-1', count: 2 }, { key: 'shop/api-2', label: 'api-2', count: 1 }])
    expect(unplacedCount(set.conns, new Set(['Deployment/shop/api']))).toBe(0)
    expect(unplacedCount(set.conns, new Set())).toBe(3)
  })

  it('tells the chat counts and the held pod, never a peer\'s name', () => {
    expect(connectionsTold('read', set, { side: 'own', key: 'web-2' })).toMatchObject({ source: 'hubble', count: 3, held: 'web-2', sample: true })
    expect(connectionsTold('read', set, { side: 'peer', key: 'shop/api-1' })).toMatchObject({ held: 'a peer pod' })
    expect(connectionsTold('failed', null, null, 'nope')).toEqual({ state: 'failed', reason: 'nope' })
  })
})

describe('what the cluster reads connections from', () => {
  const f = (over: Partial<ClusterFeatures>): ClusterFeatures => ({ prometheus: { enabled: true }, ...over } as ClusterFeatures)
  const hubble = { networkFlows: { enabled: true, clusters: ['c1'], providers: { c1: 'hubble' as const } } }
  const calico = { networkFlows: { enabled: true, clusters: ['c1'], providers: { c1: 'calico' as const } } }
  const nfm = { networkFlowMonitor: { enabled: true, clusters: ['c1'] } }
  it('prefers Hubble and offers Network Flow Monitor beside it', () => {
    expect(availabilityOf(f({ ...hubble, ...nfm }), 'c1', true)).toEqual({ state: 'ready', sources: ['hubble', 'nfm'] })
    expect(availabilityOf(f(nfm), 'c1', true)).toEqual({ state: 'ready', sources: ['nfm'] })
  })
  it('gives a reason and no button for Calico, a cluster with none, no permission; and says nothing while unknown', () => {
    expect(availabilityOf(f(calico), 'c1', true)).toEqual({ state: 'calico' })
    expect(availabilityOf(f({}), 'c1', true)).toEqual({ state: 'none' })
    expect(availabilityOf(f(hubble), 'c1', false)).toEqual({ state: 'permission' })
    expect(availabilityOf(undefined, 'c1', true)).toEqual({ state: 'unknown' })
    // Calico beside Network Flow Monitor still reads NFM
    expect(availabilityOf(f({ ...calico, ...nfm }), 'c1', true)).toEqual({ state: 'ready', sources: ['nfm'] })
  })
})

describe('the zones read with the connections', () => {
  it('keeps the connections when the node list fails: the zones are said unread with the reason', async () => {
    const z = await zonesKept(() => Promise.reject(new Error('nodes timed out')))
    expect(z).toMatchObject({ zones: null, refused: false })
    expect(z.failed).toContain('nodes timed out')
  })
  it('passes an answer on as it is', async () => {
    const ok = { zones: new Map([['n1', 'a']]), refused: false, failed: '' }
    expect(await zonesKept(() => Promise.resolve(ok))).toBe(ok)
  })
  it('lets a read that was ended on purpose through: it is no failure of the nodes', async () => {
    const stop = Object.assign(new Error('canceled'), { name: 'CanceledError', code: 'ERR_CANCELED' })
    await expect(zonesKept(() => Promise.reject(stop))).rejects.toBe(stop)
    expect(isCancelled(stop)).toBe(true)
    expect(isCancelled(new DOMException('x', 'AbortError'))).toBe(true)
    expect(isCancelled(new Error('nodes timed out'))).toBe(false)
    expect(isCancelled(null)).toBe(false)
  })
})
