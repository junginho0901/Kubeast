import { describe, expect, it, vi } from 'vitest'
import type { RouteNode } from '@/services/api/alertInbox'
import { routeRows, routingTest } from './routingView'

const get = vi.hoisted(() => vi.fn())
vi.mock('@/services/api/client', () => ({ client: { get } }))

describe('routeRows', () => {
  const tree: RouteNode = {
    receiver: 'default', group_by: ['alertname'], group_wait: '10s',
    routes: [
      { receiver: 'pager', matchers: ['severity="critical"'], continue: true, repeat_interval: '1h', group_by: ['alertname'], group_by_unknown: true, routes: [{ receiver: 'db', matchers: ['team="db"'], group_by: ['cluster'] }] },
      { receiver: 'default', inherited: true, group_by: ['alertname'], group_by_unknown: true, matchers: ['kubeast_e2e="store"'], mute_time_intervals: ['nights'] },
    ],
  }

  it('lists the routes in the order Alertmanager tries them, each with its depth', () => {
    const rows = routeRows(tree)
    expect(rows.map((r) => [r.depth, r.node.receiver])).toEqual([[0, 'default'], [1, 'pager'], [2, 'db'], [1, 'default']])
  })

  it('gives a route the grouping and timings of its parents, and Alertmanager\'s defaults where none set one', () => {
    const rows = routeRows(tree)
    expect(rows[0].timings.group_wait).toEqual({ value: '10s', from: 'own' })
    expect(rows[0].timings.group_interval).toEqual({ value: '5m', from: 'default' })
    expect(rows[1].timings.group_wait).toEqual({ value: '10s', from: 'parent' })
    expect(rows[1].timings.repeat_interval).toEqual({ value: '1h', from: 'own' })
    expect(rows[2].timings.repeat_interval).toEqual({ value: '1h', from: 'parent' })
    expect(rows[2].timings.group_interval.from).toBe('default')
    expect(rows[1].groupBy).toEqual(['alertname'])
    expect(rows[2].groupBy).toEqual(['cluster'])
  })

  it('does not say a route shows no group_by under a grouping one inherits it: the status drops group_by: [] (unknown)', () => {
    const rows = routeRows(tree)
    expect(rows.map((r) => r.groupByUnknown)).toEqual([false, true, false, true])
    // under a root that groups nothing, a route showing none is certain
    expect(routeRows({ receiver: 'a', routes: [{ receiver: 'b' }] }).map((r) => r.groupByUnknown)).toEqual([false, false])
    // the server decides: a route it did not mark under a grouping one (an explicit group_by: [] in a configuration given as written) is not marked here
    expect(routeRows({ receiver: 'a', group_by: ['x'], routes: [{ receiver: 'b', group_by: [] }] }).map((r) => r.groupByUnknown)).toEqual([false, false])
  })

  it('takes the grouping a route works with from the server and does not look for it in the parents: an empty list stays empty', () => {
    const rows = routeRows({ receiver: 'a', group_by: ['x'], routes: [{ receiver: 'b', group_by: [] }] })
    expect(rows.map((r) => r.groupBy)).toEqual([['x'], []])
  })

  it('stops at the limit', () => {
    expect(routeRows(tree, 2)).toHaveLength(2)
  })
})

describe('routingTest', () => {
  it('reads an alert name and one name=value per line', () => {
    expect(routingTest(' Foo ', 'namespace=pay\n\nseverity=critical')).toEqual({ test: { alertname: 'Foo', labels: [['namespace', 'pay'], ['severity', 'critical']] } })
  })
  it('splits a line at the first = only, so a value may hold one', () => {
    expect(routingTest('', 'expr=a=b')).toEqual({ test: { alertname: '', labels: [['expr', 'a=b']] } })
  })
  it('says a line that is not a pair, and a name given twice, instead of sending', () => {
    expect(routingTest('Foo', 'oops')).toEqual({ error: { line: 'oops', why: 'pair' } })
    expect(routingTest('Foo', '=x')).toEqual({ error: { line: '=x', why: 'pair' } })
    expect(routingTest('Foo', 'a=1\na=2')).toEqual({ error: { line: 'a=2', why: 'twice' } })
    expect(routingTest('Foo', 'alertname=Bar')).toEqual({ error: { line: 'alertname=Bar', why: 'twice' } })
  })
  it('asks for nothing when there is neither a name nor a label', () => {
    expect(routingTest('  ', '\n')).toEqual({ empty: true })
  })
})

describe('the read the tab makes', () => {
  const answer = { route: { receiver: 'r' }, receivers: [], time_intervals: [], inhibit_rules: 0, nodes: 1, read_at: '2026-12-22T00:00:00Z' }
  it('is one plain GET when the tab opens, and carries the test as the AI\'s explain query (alertname=, label=name=value)', async () => {
    const { api } = await import('@/services/api')
    get.mockResolvedValue({ data: answer })
    await api.getAlertRouting()
    expect(get).toHaveBeenLastCalledWith('/alertstore/routing')
    await api.getAlertRouting({ alertname: 'Foo', labels: [['namespace', 'pay'], ['expr', 'a=b']] })
    expect(get).toHaveBeenLastCalledWith('/alertstore/routing?alertname=Foo&label=namespace%3Dpay&label=expr%3Da%3Db')
  })
  it('refuses an answer that is not a routing', async () => {
    const { api } = await import('@/services/api')
    get.mockResolvedValue({ data: '<html>' })
    await expect(api.getAlertRouting()).rejects.toThrow('not an alert store answer')
  })
})
