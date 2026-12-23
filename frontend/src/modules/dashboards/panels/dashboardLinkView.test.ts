import { describe, expect, it } from 'vitest'

import { grafanaPath, linkTarget, pickByUid, storedDashboardPath, withView } from './dataLinks'

describe('pickByUid', () => {
  const r = (id: string, cluster: string) => ({ id, scope: { cluster } })
  it('goes at once to the only one, or to the only one of the cluster', () => {
    expect(pickByUid([r('a', 'c2')], 'c1')).toEqual({ go: r('a', 'c2') })
    expect(pickByUid([r('a', 'c2'), r('b', 'c1')], 'c1')).toEqual({ go: r('b', 'c1') })
  })
  it('asks the person among those of the cluster, else among all', () => {
    expect(pickByUid([r('a', 'c1'), r('b', 'c1'), r('c', 'c2')], 'c1')).toEqual({ choose: [r('a', 'c1'), r('b', 'c1')] })
    expect(pickByUid([r('a', 'c2'), r('b', 'c3')], 'c1')).toEqual({ choose: [r('a', 'c2'), r('b', 'c3')] })
  })
  it('has none for none', () => {
    expect(pickByUid([], 'c1')).toBeNull()
  })
})

describe('a link to a Grafana dashboard', () => {
  it('is read as a uid and a query', () => {
    expect(grafanaPath('/d/abc_1-X')).toEqual({ uid: 'abc_1-X', query: '' })
    expect(grafanaPath('/d/abc/some-slug?var-ns=a&from=now-1h#x')).toEqual({ uid: 'abc', query: 'var-ns=a&from=now-1h' })
    expect(grafanaPath('/dashboards/abc')).toBeNull()
    expect(grafanaPath('//d/abc')).toBeNull()
    expect(grafanaPath('https://example.com/d/abc')).toBeNull()
  })

  it('is a console address of the dashboards page that finds it, wherever a link is drawn (a table column, a value menu, a dashboard link)', () => {
    expect(linkTarget('/d/abc/some-slug?var-ns=a b&from=now-1h', 'c1')).toEqual({ kind: 'console', path: '/dashboards/grafana/abc?var-ns=a%20b&from=now-1h', cluster: 'c1' })
    expect(linkTarget('/d/abc', 'c1')).toEqual({ kind: 'console', path: '/dashboards/grafana/abc', cluster: 'c1' })
    expect(linkTarget('/d/abc', '')).toBeNull()
    expect(linkTarget('/d/ab c', 'c1')).toBeNull()
  })

  it('opens the stored dashboard with its query written for an address', () => {
    expect(storedDashboardPath('123e4567-e89b-12d3-a456-426614174000', 'var-q=a b&var-f=k|=|v')).toBe('/dashboards/123e4567-e89b-12d3-a456-426614174000?var-q=a%20b&var-f=k%7C%3D%7Cv')
    expect(storedDashboardPath('not-an-id', '')).toBeNull()
  })
})

const ID = '123e4567-e89b-12d3-a456-426614174000'
const view = { range: { from: 'now-6h', to: 'now' }, params: new URLSearchParams('var-env=prod&var-ns=a&var-ns=b&from=now-1h&refresh=10s') }

describe('withView', () => {
  it('leaves an address alone when the link asks for nothing', () => {
    expect(withView(`/dashboards/${ID}`, {}, view)).toBe(`/dashboards/${ID}`)
  })

  it('adds the range for keepTime', () => {
    expect(withView(`/dashboards/${ID}`, { keepTime: true }, view)).toBe(`/dashboards/${ID}?from=now-6h&to=now`)
  })

  it('adds every value of the variables for includeVars, and no other key of the address', () => {
    expect(withView(`/dashboards/${ID}`, { includeVars: true }, view)).toBe(`/dashboards/${ID}?var-env=prod&var-ns=a&var-ns=b`)
  })

  it('keeps what the address names itself', () => {
    expect(withView(`/dashboards/${ID}?from=now-1d`, { keepTime: true }, view)).toBe(`/dashboards/${ID}?from=now-1d&to=now`)
  })

  it('writes an address a console path accepts', () => {
    const out = withView(`/dashboards/${ID}`, { keepTime: true, includeVars: true }, { range: { from: 'now-5m', to: 'now' }, params: new URLSearchParams([['var-q', "a(b)*'"]]) })
    expect(linkTarget(out, 'c1')).toEqual({ kind: 'console', path: out, cluster: 'c1' })
  })
})
