import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { perPodCpuQuery } from './perPodCpuQuery'

describe('a workload drawer\'s per-pod CPU query', () => {
  it('asks the store for the busiest 200 pods, as the server keeps no more than 200 series', () => {
    const q = perPodCpuQuery('namespace="shop"', 'pod=~"web-.+"')
    expect(q.startsWith('topk(200, sum by(pod)(rate(')).toBe(true)
    expect(q).toContain('namespace="shop",pod=~"web-.+"')
    expect(q.endsWith('* 1000)')).toBe(true)
  })

  it('is the query the drawer sends', () => {
    const src = readFileSync(new URL('./useWorkloadData.ts', import.meta.url), 'utf8')
    expect(src).toContain("name: 'cpu_per_pod', promql: perPodCpuQuery(")
    expect(src).not.toContain('sum by(pod)')
  })
})
