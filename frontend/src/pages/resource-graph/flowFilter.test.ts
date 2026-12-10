import { describe, expect, it } from 'vitest'
import type { Node } from '@xyflow/react'
import type { ResourceGraphNode, TrafficLine } from '@/services/api'
import { filterLines, flowFilterContext, parseChip, parseChips } from './flowFilter'
import { flowPartitions } from './elkLayout'
import { PEER_KIND } from './traffic'

const web = { namespace: 'shop', kind: 'Deployment', name: 'web' }
const db = { namespace: 'shop', kind: 'StatefulSet', name: 'db' }
const jobs = { namespace: 'batch', kind: 'Deployment', name: 'jobs' }
const out = { outside: '203.0.113.9' }
const line = (from: TrafficLine['from'], to: TrafficLine['to']): TrafficLine => ({ from, to, allowed: 1, dropped: 0 })
const lines = [line(out, web), line(web, db), line(jobs, db)]
const nodes: ResourceGraphNode[] = [
  { id: 'Deployment/shop/web', kind: 'Deployment', name: 'web', namespace: 'shop', status: 'ok', labels: { app: 'web', tier: 'front' } },
  { id: 'StatefulSet/shop/db', kind: 'StatefulSet', name: 'db', namespace: 'shop', status: 'ok', labels: { app: 'db' } },
  { id: 'Deployment/batch/jobs', kind: 'Deployment', name: 'jobs', namespace: 'batch', status: 'ok' },
]
const run = (...chips: string[]) => filterLines(lines, parseChips(chips), nodes)

describe('parseChip', () => {
  it('reads each shape', () => {
    expect(parseChip('shop/web')).toMatchObject({ kind: 'name', namespace: 'shop', name: 'web', side: 'either', negate: false })
    expect(parseChip('shop/')).toMatchObject({ kind: 'namespace', namespace: 'shop' })
    expect(parseChip('203.0.')).toMatchObject({ kind: 'outside', outside: '203.0.' })
    expect(parseChip('label:app=web')).toMatchObject({ kind: 'label', label: { key: 'app', value: 'web' } })
    expect(parseChip('!from:shop/web')).toMatchObject({ negate: true, side: 'from', kind: 'name' })
    expect(parseChip('to:label:tier')).toMatchObject({ side: 'to', label: { key: 'tier', value: '' } })
  })
  it('drops empty and half chips and repeats', () => {
    expect(parseChip('  ')).toBeNull()
    expect(parseChip('!')).toBeNull()
    expect(parseChip('/web')).toBeNull()
    expect(parseChip('label:')).toBeNull()
    expect(parseChips(['shop/', 'shop/', ''])).toHaveLength(1)
  })
})

describe('filterLines', () => {
  it('returns the same array with no chip', () => {
    expect(filterLines(lines, [], nodes)).toBe(lines)
  })
  it('matches a name, a namespace and an outside text at either end', () => {
    expect(run('shop/web')).toEqual([lines[0], lines[1]])
    expect(run('batch/')).toEqual([lines[2]])
    expect(run('203.0.113')).toEqual([lines[0]])
  })
  it('limits to a direction', () => {
    expect(run('from:shop/web')).toEqual([lines[1]])
    expect(run('to:shop/web')).toEqual([lines[0]])
  })
  it('negates: neither end may match', () => {
    expect(run('!shop/web')).toEqual([lines[2]])
    expect(run('!from:shop/web')).toEqual([lines[0], lines[2]])
  })
  it('takes every chip together', () => {
    expect(run('shop/', '!shop/web')).toEqual([lines[2]])
    expect(run('batch/', '!shop/db')).toEqual([])
    expect(run('to:shop/db', '!batch/')).toEqual([lines[1]])
  })
  it('matches a label through the graph box of an end', () => {
    expect(run('label:app=web')).toEqual([lines[0], lines[1]])
    expect(run('label:tier')).toEqual([lines[0], lines[1]])
    expect(run('to:label:app=db')).toEqual([lines[1], lines[2]])
    expect(run('label:app=none')).toEqual([])
  })
})

describe('flowFilterContext', () => {
  it('adds nothing with no chip, so the floating chat is told the same bytes', () => {
    const base = { namespaces: ['shop'], search: undefined, group_by: 'none', status_filter: 'all' }
    expect(JSON.stringify({ ...base, ...flowFilterContext([]) })).toBe(JSON.stringify(base))
    expect(Object.keys(flowFilterContext([]))).toEqual([])
  })
  it('names the chips as typed when there are some', () => {
    expect(flowFilterContext(parseChips(['!from:shop/web', 'label:app=db']))).toEqual({ flow_filters: ['!from:shop/web', 'label:app=db'] })
  })
})

describe('flowPartitions', () => {
  const peer = (id: string, end: object): Node => ({ id, position: { x: 0, y: 0 }, data: { raw: { id, kind: PEER_KIND, name: id, namespace: '', status: '', end } } })
  const box = (id: string): Node => ({ id, position: { x: 0, y: 0 }, data: { raw: { id, kind: 'Deployment', name: id, namespace: 'shop', status: 'ok' } } })
  it('puts a sender outside the pods in column 0 and the rest in column 1', () => {
    const ns = [peer('out', { outside: '1.2.3.4' }), box('a'), box('b')]
    const map = flowPartitions(ns, [{ source: 'out', target: 'a' }, { source: 'a', target: 'b' }])
    expect([...map!.entries()]).toEqual([['out', '0'], ['a', '1'], ['b', '1']])
  })
  it('leaves the layout alone with no such end', () => {
    expect(flowPartitions([box('a'), box('b')], [{ source: 'a', target: 'b' }])).toBeNull()
    // an outside end that also receives is not a pure sender
    expect(flowPartitions([peer('out', { outside: 'x' }), box('a')], [{ source: 'out', target: 'a' }, { source: 'a', target: 'out' }])).toBeNull()
    // a namespace stand-in is not outside
    expect(flowPartitions([peer('ns', { namespace: 'other' }), box('a')], [{ source: 'ns', target: 'a' }])).toBeNull()
  })
})
