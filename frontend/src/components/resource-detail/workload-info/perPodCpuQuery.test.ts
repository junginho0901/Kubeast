import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { perPodCpuQuery } from './perPodCpuQuery'
import { podNamePattern } from './podNamePattern'

describe('a workload drawer\'s per-pod CPU query', () => {
  it('asks the store for the busiest 200 pods, as the server keeps no more than 200 series', () => {
    const q = perPodCpuQuery('namespace="shop"', 'pod=~"web-x"')
    expect(q.startsWith('topk(200, sum by(pod)(rate(')).toBe(true)
    expect(q).toContain('namespace="shop",pod=~"web-x"')
    expect(q.endsWith('* 1000)')).toBe(true)
  })

  it('is the query the drawer sends', () => {
    const src = readFileSync(new URL('./useWorkloadData.ts', import.meta.url), 'utf8')
    expect(src).toContain("name: 'cpu_per_pod', promql: perPodCpuQuery(")
    expect(src).not.toContain('sum by(pod)')
    expect(src).toContain('pod=~${promString(podNamePattern(kind, name))}')
    expect(src).not.toContain('.+')
  })
})

describe('a workload drawer\'s pod names', () => {
  // PromQL anchors =~ at both ends
  const takes = (kind: string, name: string, pod: string) => new RegExp(`^(?:${podNamePattern(kind, name)})$`).test(pod)

  it('takes its own pods and none of a sibling whose name starts with its own', () => {
    expect(takes('Deployment', 'cart', 'cart-7d9f8b6c5d-x2x4k')).toBe(true)
    for (const other of ['cart-api-7d9f8b6c5d-x2x4k', 'cart-worker-x2x4k', 'cart-api-0', 'cart-x2x4k']) expect(takes('Deployment', 'cart', other)).toBe(false)
    for (const kind of ['ReplicaSet', 'DaemonSet']) {
      expect(takes(kind, 'cart', 'cart-x2x4k')).toBe(true)
      for (const other of ['cart-api-x2x4k', 'cart-7d9f8b6c5d-x2x4k', 'cart-0']) expect(takes(kind, 'cart', other)).toBe(false)
    }
    expect(takes('StatefulSet', 'cart', 'cart-12')).toBe(true)
    for (const other of ['cart-api-0', 'cart-x2x4k']) expect(takes('StatefulSet', 'cart', other)).toBe(false)
    expect(takes('StatefulSet', 'a.b', 'axb-0')).toBe(false)
  })

  it('takes the pods of a long name as the API server cuts it', () => {
    const five = 'x2x4k'
    for (const length of [45, 46, 47, 52, 55, 56, 57, 58, 70]) {
      const name = 'n'.repeat(length)
      for (const [kind, base] of [['Deployment', `${name}-7d9f8b6c5d-`], ['ReplicaSet', `${name}-`]]) {
        expect(takes(kind, name, base.slice(0, 58) + five), `${kind} ${length}`).toBe(true)
      }
    }
  })

  it('answers for every pod name as tool-server and ai-service do', () => {
    const file = new URL('../../../../../services/tool-server/testdata/owned_names.cases.json', import.meta.url)
    const cases: { kind: string; workload: string; object_kind: string; name: string; own: boolean }[] = JSON.parse(readFileSync(file, 'utf8'))
    const pods = cases.filter((c) => c.object_kind === 'Pod')
    expect(pods.length).toBeGreaterThan(30)
    expect(pods.filter((c) => takes(c.kind, c.workload, c.name) !== c.own)).toEqual([])
  })
})
