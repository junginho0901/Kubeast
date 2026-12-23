import { describe, expect, it } from 'vitest'
import podsSrc from './MonitoringPods.tsx?raw'
import nodesSrc from './MonitoringNodes.tsx?raw'

describe('Monitoring tables are sortable', () => {
  it('puts every column of the Pods table and the Nodes table under a sort header', () => {
    for (const key of ['name', 'namespace', 'cpu', 'cpuLimit', 'memory', 'memoryLimit']) expect(podsSrc).toContain(`sortHead('${key}')`)
    for (const key of ['name', 'cpu', 'cpuPct', 'memory', 'memoryPct']) expect(nodesSrc).toContain(`sortHead('${key}')`)
  })

  it('sorts before the search and the page cut', () => {
    expect(podsSrc).toMatch(/sortedPodRows\(podMetrics, sort\)/)
    expect(nodesSrc).toMatch(/const ordered = sortedNodes\(allNodes, sort\)/)
  })
})
