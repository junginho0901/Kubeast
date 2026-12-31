import { describe, expect, it } from 'vitest'
import { node, podMap, reads, svc } from './fixtures.test-util'
import cases from './podMap.cases.json'
import type { PodMap } from '@/services/api/types'
import { enforceTokenBudget } from '@/utils/aiContext/tokenBudget'
import { buildInfraMap, mapOverLimits, mapProblems, unreadLayers, worstState } from './model'

const ing = (name: string, backends: string[], namespace = 'shop', fallback?: string) => ({
  name,
  namespace,
  hosts: [`${name}.example.com`],
  backends,
  default_backend: fallback ? { service_name: fallback } : null,
})

describe('buildInfraMap', () => {
  it('links a Service to the pods its selector picks, in its own namespace', () => {
    const m = buildInfraMap(
      reads({
        pods: podMap([{ app: 'cart' }, { app: 'cart', health: 2 }, { app: 'web' }, { ns: 'pay', app: 'cart' }, {}]),
        services: { items: [svc('cart', 'cart'), svc('web', 'web')] },
      }),
    )
    expect(m.services.map((s) => [s.name, s.pods, s.state, s.why])).toEqual([
      ['cart', [0, 1], 'error', null],
      ['web', [2], 'ok', null],
    ])
    expect(m.pods.map((p) => p.services)).toEqual([[0], [0], [1], [], []])
    expect(m.pods[0].id).toBe('Pod/shop/pod-0000')
  })

  it('gives a pod of two Services both', () => {
    const m = buildInfraMap(reads({ pods: podMap([{ app: 'cart' }]), services: { items: [svc('a', 'cart'), svc('b', 'cart')] } }))
    expect(m.pods[0].services).toEqual([0, 1])
  })

  it('selects no pod with an empty selector and does not call it ok', () => {
    const empty = { ...svc('empty', ''), selector: {} }
    const m = buildInfraMap(reads({ pods: podMap([{ app: 'cart' }]), services: { items: [svc('manual', null), empty] } }))
    expect(m.services.map((s) => [s.pods, s.state, s.why])).toEqual([
      [[], 'unknown', 'noSelector'],
      [[], 'unknown', 'noSelector'],
    ])
  })

  it('warns about a Service whose selector picks no pod', () => {
    const m = buildInfraMap(reads({ services: { items: [svc('cart', 'cart')] } }))
    expect([m.services[0].state, m.services[0].why]).toEqual(['warn', 'noPods'])
  })

  it('does not warn about a Service whose namespace pods were not read', () => {
    const pods = { ...podMap([]), read_namespaces: ['shop'] }
    const m = buildInfraMap(reads({ pods, services: { items: [svc('cart', 'cart'), svc('pay', 'pay', 'pay')] }, clusterWide: false }))
    expect(m.services.map((s) => [s.namespace, s.state, s.why])).toEqual([
      ['pay', 'unknown', 'podsNotRead'],
      ['shop', 'warn', 'noPods'],
    ])
  })

  it('reads an empty set as unknown, not ok', () => {
    expect(worstState([])).toBe('unknown')
    expect(worstState(['ok', 'unknown', 'warn'])).toBe('warn')
    expect(worstState(['error', 'warn'])).toBe('error')
    expect(worstState(['ok', 'unknown'])).toBe('unknown')
  })

  it('takes the backends and the default backend of an Ingress, and the Service backendRefs of an HTTPRoute', () => {
    const route = {
      name: 'r',
      namespace: 'shop',
      hostnames: ['r.example.com'],
      rules: [
        { backendRefs: [{ name: 'cart' }, { name: 'pay', namespace: 'pay', kind: 'Service' }] },
        { backendRefs: [{ name: 'bucket', kind: 'Bucket', group: 'example.com' }] },
        {},
      ],
    }
    const m = buildInfraMap(
      reads({
        services: { items: [svc('cart', 'cart'), svc('web', 'web'), svc('pay', 'pay', 'pay')] },
        ingresses: { items: [ing('i', ['cart'], 'shop', 'web')] },
        routes: { items: [route] },
      }),
    )
    const named = (i: number) => m.entries[i].services.map((s) => m.services[s].name)
    expect(named(0)).toEqual(['cart', 'web'])
    expect(named(1)).toEqual(['pay', 'cart'])
    expect(m.entries[1].missing).toEqual([])
    expect(m.services.find((s) => s.name === 'cart')?.entries).toEqual([0, 1])
  })

  it('says a Service is missing only when the read covers its namespace', () => {
    const of = (over: Parameters<typeof reads>[0]) => {
      const e = buildInfraMap(reads({ ingresses: { items: [ing('i', ['gone'])] }, ...over })).entries[0]
      return [e.state, e.missing, e.unseen]
    }
    expect(of({})).toEqual(['warn', ['shop/gone'], []])
    expect(of({ namespace: 'shop', clusterWide: false })).toEqual(['warn', ['shop/gone'], []])
    expect(of({ clusterWide: false })).toEqual(['unknown', [], ['shop/gone']])
    expect(of({ services: { failed: 'error' } })).toEqual(['unknown', [], ['shop/gone']])
    expect(of({ services: { failed: 'forbidden' } })).toEqual(['unknown', [], ['shop/gone']])
    const across = { name: 'r', namespace: 'shop', rules: [{ backendRefs: [{ name: 'pay', namespace: 'pay' }] }] }
    const chosen = buildInfraMap(reads({ namespace: 'shop', routes: { items: [across] } })).entries[0]
    expect([chosen.state, chosen.missing, chosen.unseen]).toEqual(['unknown', [], ['pay/pay']])
  })

  it('leaves an entry with no Service backend unknown', () => {
    expect(buildInfraMap(reads({ ingresses: { items: [ing('i', [])] } })).entries[0].state).toBe('unknown')
  })

  it('takes a node state from its status and calls a node it did not read unknown', () => {
    const pods = podMap([{ node: 'ready' }, { node: 'gone' }, { node: '' }])
    const nodes = [node('ready'), node('cordoned', 'a', 'Ready,SchedulingDisabled'), node('down', 'b', 'NotReady'), node('lost', '', 'Unknown')]
    const states = (m: ReturnType<typeof buildInfraMap>) => m.nodes.map((n) => [n.name, n.state, n.zone])
    expect(states(buildInfraMap(reads({ pods, nodes: { items: nodes } })))).toEqual([
      ['cordoned', 'warn', 'a'],
      ['down', 'error', 'b'],
      ['gone', 'unknown', ''],
      ['lost', 'error', ''],
      ['ready', 'ok', 'a'],
    ])
    expect(states(buildInfraMap(reads({ pods, nodes: { failed: 'forbidden' } })))).toEqual([
      ['gone', 'unknown', ''],
      ['ready', 'unknown', ''],
    ])
    expect(buildInfraMap(reads({ pods, nodes: { items: nodes }, namespace: 'shop' })).nodes.map((n) => n.name)).toEqual(['gone', 'ready'])
  })

  it('names what is over its limit', () => {
    const many = reads({ services: { items: Array.from({ length: 1001 }, (_, i) => svc(`s${i}`, null)) } })
    expect(mapOverLimits(many.pods, buildInfraMap(many))).toEqual([{ what: 'services', count: 1001, limit: 1000 }])
    const pods = { ...podMap([]), over: true, total: 3001 }
    expect(mapOverLimits(pods, buildInfraMap(reads({ pods })))).toEqual([{ what: 'pods', count: 3001, limit: 3000 }])
  })
})

describe('Services and their pods', () => {
  it('ties no pod to an ExternalName Service and does not warn about it', () => {
    const external = { ...svc('cart', 'cart'), type: 'ExternalName' }
    for (const specs of [[{ app: 'cart', health: 2 as const }], [{ app: 'other' }]]) {
      const model = buildInfraMap(reads({ pods: podMap(specs), services: { items: [external] } }))
      expect([model.services[0].pods, model.services[0].state, model.services[0].why]).toEqual([[], 'unknown', 'externalName'])
    }
  })

  it('counts no pod that ended as a Service pod, and keeps its own state', () => {
    const only = buildInfraMap(reads({ pods: podMap([{ app: 'job', ended: true }]), services: { items: [svc('job', 'job')] } }))
    expect([only.services[0].pods, only.services[0].why]).toEqual([[], 'noPods'])
    const evicted = podMap([{ app: 'web' }, { app: 'web' }, { app: 'web' }, { app: 'web', health: 2, ended: true }])
    const model = buildInfraMap(reads({ pods: evicted, services: { items: [svc('web', 'web')] } }))
    expect([model.services[0].pods, model.services[0].state, model.pods[3].state]).toEqual([[0, 1, 2], 'ok', 'error'])
  })

  // the file the server's test writes (TestPodMapFixture), read column by column
  it('reads every column of the answer the server writes', () => {
    const map = cases as unknown as PodMap
    const model = buildInfraMap(reads({ pods: map, services: { items: ['cart', 'report', 'front'].map((a) => svc(a, a, a === 'front' ? 'web' : 'shop')).concat(svc('key', 'key', 'vault')) } }))
    expect(model.pods.map((p) => [p.namespace, p.name, p.node, p.owner?.name ?? '', p.state, p.reason, p.restarts, p.ended])).toEqual([
      ['shop', 'cart-1', 'n1', 'cart-7c9f', 'ok', 'Running', 3, false],
      ['shop', 'cart-2', 'n2', '', 'error', 'Evicted', 0, true],
      ['shop', 'report-1', 'n1', '', 'ok', 'Succeeded', 0, true],
      ['web', 'front-1', '', '', 'warn', 'Pending', 0, false],
    ])
    expect(model.services.map((s) => [s.name, s.pods.map((i) => model.pods[i].name), s.why])).toEqual([
      ['cart', ['cart-1'], null],
      ['report', [], 'noPods'],
      ['key', [], 'podsNotRead'],
      ['front', ['front-1'], null],
    ])
  })
})

describe('unreadLayers', () => {
  it('names the layers that were refused or failed, so their counts are not taken as none', () => {
    expect(unreadLayers(reads())).toEqual([])
    expect(unreadLayers(reads({ nodes: { failed: 'forbidden' }, routes: { failed: 'error' } }))).toEqual(['Nodes', 'HTTPRoutes'])
  })
})

describe('mapProblems', () => {
  it('names what the map counts as an error or a warning, errors first, with why', () => {
    const model = buildInfraMap(
      reads({
        pods: podMap([{ app: 'cart', health: 1 }, { app: 'web', health: 2 }, { app: 'ok' }]),
        services: { items: [svc('nothing', 'gone')] },
        nodes: { items: [node('n1', 'a', 'NotReady')] },
        ingresses: { items: [ing('front', ['absent'])] },
      }),
    )
    expect(mapProblems(model).map((p) => [p.kind, p.namespace, p.name, p.state, p.reason])).toEqual([
      ['Node', '', 'n1', 'error', 'NotReady'],
      ['Pod', 'shop', 'pod-0001', 'error', 'Error'],
      ['Pod', 'shop', 'pod-0000', 'warn', 'Pending'],
      ['Service', 'shop', 'nothing', 'warn', 'no pod matches its selector'],
      ['Ingress', 'shop', 'front', 'warn', 'backend not found: shop/absent'],
    ])
  })

  it('says first that a Service behind an entry is in error, and then the backend that is not there', () => {
    const model = buildInfraMap(
      reads({
        pods: podMap([{ app: 'web', health: 2 }]),
        services: { items: [svc('web', 'web')] },
        ingresses: { items: [ing('front', ['web', 'absent'])] },
      }),
    )
    const front = mapProblems(model).find((p) => p.kind === 'Ingress')!
    expect([front.state, front.reason]).toEqual(['error', 'a Service behind it is in error; backend not found: shop/absent'])
  })
})

describe('mapProblems, a long reason', () => {
  const route = (name: string, namespace: string, refs: Array<{ name: string; namespace?: string }>) =>
    ({ name, namespace, hostnames: [], rules: [{ backendRefs: refs }] })
  const gone = (long: string) => Array.from({ length: 256 }, (_, i) => ({ name: `${long}${String(i).padStart(3, '0')}` }))

  it('names three of the backends that are not there and counts the rest', () => {
    const model = buildInfraMap(reads({ routes: { items: [route('front', 'shop', gone('s'))] } }))
    expect(mapProblems(model)[0].reason).toBe('backend not found: shop/s000, shop/s001, shop/s002 and 253 more')
  })

  it('cuts a long reason between characters, never inside one', () => {
    const model = buildInfraMap(reads({ routes: { items: [route('front', 'shop', [{ name: `a${'\u{1F600}'.repeat(600)}` }])] } }))
    const { reason } = mapProblems(model)[0]
    expect(/\p{Surrogate}/u.test(reason)).toBe(false)
    expect([...reason].length).toBe(501)
  })

  it('keeps eight rows of the longest names and reasons within the layer budget', () => {
    const refs = [{ name: 'web', namespace: 'shop' }, ...gone('s'.repeat(250))]
    const names = Array.from({ length: 8 }, (_, i) => `${'r'.repeat(252)}${i}`)
    const model = buildInfraMap(
      reads({
        pods: podMap([{ app: 'web', health: 2 }]),
        services: { items: [svc('web', 'web')] },
        routes: { items: names.map((n) => route(n, 'n'.repeat(63), refs)) },
      }),
    )
    const rows = mapProblems(model).filter((p) => p.kind === 'HTTPRoute')
    expect(Math.max(...rows.map((p) => p.reason.length))).toBe(501)
    const data = { selected: `HTTPRoute/${'n'.repeat(63)}/${names[0]}`, errors: 10, warnings: 0, problematic_items: rows, problematic_scope: 'the first 8 only', problematic_total: 10 }
    const sent = enforceTokenBudget({ source: 'base', summary: '', data }).data!
    expect((sent.problematic_items as typeof rows).map((p) => p.name)).toEqual(names)
    expect([JSON.stringify(rows).length, JSON.stringify(data).length]).toEqual([7129, 7579])
  })
})
