import { describe, expect, it } from 'vitest'

import { chipsShown, expandLink, labelChips, linkTarget, rowLinks, type LinkAccess, type LinkRow } from './dataLinks'

const row = (over: Partial<LinkRow> = {}): LinkRow => ({ valueText: '12.5 ms', valueRaw: '12.5', valueNumeric: '12.5', fieldName: 'Value', labels: { pod: 'web-1', namespace: 'apps' }, seriesName: 'latency', ...over })
const UUID = '0123abcd-0123-4abc-8abc-0123456789ab'
const open: LinkAccess = { modules: { known: true, names: ['dashboards'] }, has: () => true, grant: () => null }
const write = (s: string) => s

describe('a data link written from its row', () => {
  it('puts the value, field and label of the row in, each as a URL part', () => {
    expect(expandLink('/x?v=${__value.text}&r=${__value.raw}&n=${__value.numeric}&f=${__field.name}&s=${__series.name}', row())).toBe('/x?v=12.5%20ms&r=12.5&n=12.5&f=Value&s=latency')
    expect(expandLink('${__value}', row())).toBe('12.5%20ms')
    expect(expandLink('p=${__field.labels.pod}', row())).toBe('p=web-1')
  })

  it('leaves what it does not know, and a value that looks like a name stays text', () => {
    expect(expandLink('${__field.labels.zone}${__value.nope}${env}', row())).toBe('${__field.labels.zone}${__value.nope}${env}')
    expect(expandLink('${__value.text}', row({ valueText: '${__field.name}&x=1#' }))).toBe('%24%7B__field.name%7D%26x%3D1%23')
  })
})

describe('where an address leads', () => {
  it('takes Explore with its cluster, a stored dashboard on the dashboard\'s cluster and an http(s) address', () => {
    expect(linkTarget('/explore?cluster=c1&query=up', '')).toEqual({ kind: 'console', path: '/explore?cluster=c1&query=up', cluster: 'c1' })
    expect(linkTarget(`/dashboards/${UUID}?viewPanel=p1`, 'c2')).toEqual({ kind: 'console', path: `/dashboards/${UUID}?viewPanel=p1`, cluster: 'c2' })
    expect(linkTarget('https://example.com/a?b=1', 'c1')).toEqual({ kind: 'external', href: 'https://example.com/a?b=1' })
  })

  it('refuses the rest', () => {
    for (const bad of ['', '//evil.example/explore?cluster=c1', '/explore?query=up', '/pods', '/explore?cluster=c1\\x', 'javascript:alert(1)', 'ftp://h/x', `/dashboards/${UUID}?x=<`, '/explore?' + 'a'.repeat(4001)]) {
      expect(linkTarget(bad, 'c1')).toBeNull()
    }
    expect(linkTarget(`/dashboards/${UUID}`, '')).toBeNull()
  })
})

describe('the links of a row', () => {
  const links = [{ title: 'pod ${__field.labels.pod}', url: '/explore?cluster=c1&query=${__field.labels.pod}' }, { url: 'https://example.com/${__value.raw}' }]

  it('writes each, the outside one in a new tab', () => {
    const got = rowLinks(links, row(), write, 'c1', open)
    expect(got.map((l) => [l.title, l.target.kind, l.newTab])).toEqual([['pod web-1', 'console', false], ['https://example.com/12.5', 'external', true]])
    expect(got[0].target).toEqual({ kind: 'console', path: '/explore?cluster=c1&query=web-1', cluster: 'c1' })
  })

  it('hides a console address while the module is off or unknown, the grant is missing or limited to namespaces', () => {
    const outside = (a: LinkAccess) => rowLinks(links, row(), write, 'c1', a).map((l) => l.target.kind)
    expect(outside({ ...open, modules: { known: false, names: [] } })).toEqual(['external'])
    expect(outside({ ...open, modules: { known: true, names: [] } })).toEqual(['external'])
    expect(outside({ ...open, has: () => false })).toEqual(['external'])
    expect(outside({ ...open, grant: () => ['apps'] })).toEqual(['external'])
  })
})

describe('the console chips of a row', () => {
  it('make one of a pod, node, service and namespace label that holds a name', () => {
    const chips = labelChips({ namespace: 'apps', pod: 'web-1', node: 'ip-10-0-0-1.ec2.internal', service: 'web' }, true)
    expect(chips.map((c) => `${c.kind}:${c.namespace ?? ''}/${c.name}`)).toEqual(['Pod:apps/web-1', 'Node:/ip-10-0-0-1.ec2.internal', 'Service:apps/web', 'Namespace:/apps'])
  })

  it('leave out another cluster, a pod without a namespace and a value that is not a name', () => {
    expect(labelChips({ namespace: 'apps', pod: 'web-1' }, false)).toEqual([])
    expect(labelChips({ pod: 'web-1' }, true)).toEqual([])
    expect(labelChips({ namespace: 'apps', pod: '../secrets', node: 'Bad_Name', service: '' }, true).map((c) => c.kind)).toEqual(['Namespace'])
  })

  it('are shown by the grant: a pod by its own, the rest by the objects\', and a limited grant only its namespaces', () => {
    const chips = labelChips({ namespace: 'apps', pod: 'web-1', node: 'n1' }, true)
    expect(chipsShown(chips, 'c1', (p) => p === 'resource.pod.read', () => null).map((c) => c.kind)).toEqual(['Pod'])
    expect(chipsShown(chips, 'c1', () => true, () => null).map((c) => c.kind)).toEqual(['Pod', 'Node', 'Namespace'])
    expect(chipsShown(chips, 'c1', () => true, () => ['apps']).map((c) => c.kind)).toEqual(['Pod', 'Namespace'])
    expect(chipsShown(chips, 'c1', () => true, () => ['other'])).toEqual([])
  })
})
