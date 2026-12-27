import { describe, expect, it } from 'vitest'

import type { Conn, ConnEnd, ConnSet } from './connections'
import { MAX_NODES, MAX_PODS, crossed, withZones, zoneStats, zonesLayout, zonesOfNodes, zonesView } from './zones'

const end = (over: Partial<ConnEnd>): ConnEnd => ({ namespace: 'shop', pod: '', workload: '', label: '', ip: '', node: '', az: '', outside: false, where: 'pod', ...over })
const conn = (own: Partial<ConnEnd>, peer: Partial<ConnEnd>, weight = 1, dir: Conn['dir'] = 'out'): Conn => ({ own: end({ pod: 'web-1', ...own }), peer: end({ pod: 'api-1', ...peer }), weight, dir })
const set = (conns: Conn[], over: Partial<ConnSet> = {}): ConnSet => ({ source: 'hubble', conns, unit: 'connections', truncated: false, redacted: false, skipped: 0, ...over })

describe('the zones of the nodes', () => {
  it('are the nodes\' zone labels, and a node without one has none', () => {
    const z = zonesOfNodes([{ name: 'n1', labels: { 'topology.kubernetes.io/zone': 'az-a' } }, { name: 'n2', labels: {} }, { name: 'n3' }])
    expect([...z]).toEqual([['n1', 'az-a']])
  })
  it('go onto the ends by node and an end that has its zone keeps it', () => {
    const z = new Map([['n1', 'az-a'], ['n2', 'az-b']])
    const [c] = withZones([conn({ node: 'n1' }, { node: 'n2', az: 'az-c' })], z)
    expect([c.own.az, c.peer.az]).toEqual(['az-a', 'az-c'])
    expect(withZones([conn({ node: 'n1' }, {})], null)[0].own.az).toBe('')
  })
})

describe('a connection that crosses zones', () => {
  it('is said only when both zones are known', () => {
    expect(crossed(conn({ az: 'a' }, { az: 'b' }))).toBe(true)
    expect(crossed(conn({ az: 'a' }, { az: 'a' }))).toBe(false)
    expect(crossed(conn({ az: 'a' }, {}))).toBeNull()
    expect(crossed(conn({}, {}))).toBeNull()
    expect(crossed(conn({ az: 'a' }, { outside: true, where: 'outside', az: 'b' }))).toBeNull()
  })

  it('is counted for a peer whose name is not known when both zones are', () => {
    const peer = { pod: '', label: '10.0.2.7', namespace: '', where: 'unknown' as const, node: 'i-2', az: 'b' }
    const conns = [conn({ az: 'a' }, peer, 9), conn({ az: 'a' }, { az: 'a' }, 1)]
    expect(zoneStats(set(conns, { source: 'nfm', unit: 'bytes' }))).toMatchObject({ crossed: 9, known: 10, unknown: 0, percent: 90 })
    const l = zonesLayout(conns)
    expect(l.peer.map((z) => z.name)).toEqual(['a', 'b'])
    expect(l.peer[1].nodes[0].pods[0].label).toBe('Not known: 10.0.2.7')
  })

  it('is counted by bytes for Network Flow Monitor, leaving the unknown out of both counts', () => {
    const conns = [conn({ az: 'a' }, { az: 'b' }, 380), conn({ az: 'a' }, { az: 'a' }, 620), conn({ az: 'a' }, {}, 5000)]
    expect(zoneStats(set(conns, { source: 'nfm', unit: 'bytes' }))).toMatchObject({ unit: 'bytes', crossed: 380, known: 1000, total: 6000, unknown: 5000, percent: 38 })
  })

  it('is counted by connections for Hubble, and no percent is made when no zone is known', () => {
    const conns = [conn({ az: 'a' }, { az: 'b' }), conn({ az: 'a' }, { az: 'a' }), conn({ az: 'b' }, { az: 'a' })]
    expect(zoneStats(set(conns))).toMatchObject({ unit: 'connections', crossed: 2, known: 3, percent: 66.7 })
    expect(zoneStats(set([conn({}, {}), conn({}, {})]))).toMatchObject({ known: 0, unknown: 2, percent: null })
  })

  it('takes Hubble\'s one direction, and all the rows of Network Flow Monitor, which has none', () => {
    const conns = [conn({}, {}, 1, 'out'), conn({}, {}, 1, 'in'), conn({}, {}, 1, 'in')]
    expect(zonesView(set(conns), null, 'in').conns).toHaveLength(2)
    expect(zonesView(set(conns), null, 'out').conns).toHaveLength(1)
    expect(zonesView(set(conns, { source: 'nfm' }), null, 'out').conns).toHaveLength(3)
    expect(zonesView(null, null, 'out')).toEqual({ conns: [], stats: null })
  })
})

describe('the picture', () => {
  it('draws a line between the pods, marked as crossing, staying or not known', () => {
    const l = zonesLayout([conn({ az: 'a', node: 'n1' }, { az: 'b', node: 'n2' }), conn({ pod: 'web-2', az: 'a', node: 'n1' }, { pod: 'api-2', az: 'a', node: 'n3' }), conn({ pod: 'web-3', node: 'n1' }, { pod: 'api-3', az: 'b' })])
    expect(l.lines.map((x) => x.crossed)).toEqual([true, false, null])
    expect(l.own.map((z) => z.name)).toEqual(['a', ''])
    expect(l.peer.map((z) => z.name)).toEqual(['a', 'b'])
  })

  it('folds past 12 nodes and 10 pods and still draws their lines', () => {
    const peers = Array.from({ length: MAX_NODES + 3 }, (_, i) => conn({ pod: `web-${i}`, az: 'a', node: 'n1' }, { pod: `api-${i}`, az: 'a', node: `node-${String(i).padStart(2, '0')}` }, 100 - i))
    const l = zonesLayout(peers)
    const zone = l.peer[0]
    expect(zone.nodes).toHaveLength(MAX_NODES)
    expect(zone.hiddenNodes).toBe(3)
    expect(l.lines).toHaveLength(MAX_NODES + 3)
    const own = l.own[0].nodes[0]
    expect(own.pods).toHaveLength(MAX_PODS)
    expect(own.hiddenPods).toBe(MAX_NODES + 3 - MAX_PODS)
    expect(l.lines.every((x) => Number.isFinite(x.y1) && Number.isFinite(x.y2))).toBe(true)
  })

  it('puts a peer that is no pod of the cluster in one box', () => {
    const l = zonesLayout([conn({ az: 'a', node: 'n1' }, { pod: '', label: '93.184.216.34', ip: '93.184.216.34', outside: true, where: 'outside', namespace: '' }), conn({ pod: 'web-2', az: 'a', node: 'n1' }, { pod: '', label: '1.1.1.1', outside: true, where: 'outside', namespace: '' })], 'Outside the cluster')
    expect(l.peer.map((z) => z.name)).toEqual(['Outside the cluster'])
    expect(l.peer[0].nodes).toHaveLength(1)
    expect(l.lines.map((x) => x.crossed)).toEqual([null, null])
  })

  it('draws nothing for no connections', () => {
    expect(zonesLayout([]).lines).toEqual([])
  })
})

describe('an end that is neither a pod nor the world', () => {
  it('is drawn in a box of its own, not in "Outside the cluster", and crosses no zone', () => {
    const node = conn({ az: 'a', node: 'n1' }, { pod: '', label: '10.0.0.1', namespace: '', where: 'cluster', az: '' })
    const unknown = conn({ az: 'a', node: 'n1' }, { pod: '', label: '10.0.0.4', namespace: '', where: 'unknown', az: '' })
    const l = zonesLayout([node, unknown], 'Outside the cluster', { cluster: 'Node or control plane', unknown: 'Not known' })
    expect(l.peer.map((z) => z.name)).toEqual(['Node or control plane', 'Not known'])
    expect(crossed(node)).toBeNull()
    expect(crossed(unknown)).toBeNull()
  })
})
