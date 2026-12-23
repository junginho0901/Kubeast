import { describe, expect, it } from 'vitest'

import { aboutContainer, jobFact, jobPods, nodeFact, nodeProblem, nodeUsage, podFact, podMetricRow, recentEvents, restartedContainers, usageBar, usageRows } from './facts'
import { cpuMillis, formatCpu, formatMemory, memoryBytes, percentOf } from './quantity'

describe('quantities', () => {
  it('reads CPU in millicores and memory in bytes, null for what it cannot read', () => {
    expect([cpuMillis('250m'), cpuMillis('2'), cpuMillis('1.5'), cpuMillis('500000n'), cpuMillis(''), cpuMillis(undefined)]).toEqual([250, 2000, 1500, 0.5, null, null])
    expect([memoryBytes('128Mi'), memoryBytes('1Gi'), memoryBytes('1G'), memoryBytes('512'), memoryBytes('x')]).toEqual([128 * 1024 ** 2, 1024 ** 3, 1e9, 512, null])
    expect([formatCpu(250), formatCpu(2000), formatMemory(128 * 1024 ** 2), formatMemory(1536 * 1024 ** 2)]).toEqual(['250m', '2 cores', '128Mi', '1.5Gi'])
    expect([percentOf(50, 200), percentOf(1, 0), percentOf(null, 5), percentOf(5, null)]).toEqual([25, null, null, null])
  })
})

const describePod = {
  name: 'api-1', node_name: 'n1', phase: 'Running',
  containers: [
    {
      name: 'app', ready: false, restart_count: 4,
      state: { waiting: { reason: 'CrashLoopBackOff', message: 'back-off 5m0s' } },
      last_state: { terminated: { exit_code: 137, reason: 'OOMKilled', finished_at: '2026-12-11T01:00:00Z' } },
      resources: { requests: { cpu: '100m', memory: '128Mi' }, limits: { cpu: '500m', memory: '256Mi' } },
    },
    { name: 'side', ready: true, restart_count: 0, state: { running: { started_at: 'x' } }, resources: { requests: { cpu: '50m' } } },
  ],
  events: [
    { type: 'Normal', reason: 'Pulled', message: 'ok', count: 1, last_timestamp: '2026-12-11T00:50:00Z' },
    { type: 'Warning', reason: 'BackOff', message: 'Back-off restarting', count: 9, last_timestamp: '2026-12-11T01:05:00Z' },
  ],
}

describe('a Pod\'s facts', () => {
  it('reads each container\'s state, restarts, last end, requests and limits', () => {
    const pod = podFact(describePod)
    expect(pod.node).toBe('n1')
    expect(pod.containers[0]).toMatchObject({ name: 'app', state: 'waiting', reason: 'CrashLoopBackOff', restarts: 4, lastExitCode: 137, lastReason: 'OOMKilled', requestCpu: 100, requestMemory: 128 * 1024 ** 2, limitCpu: 500, limitMemory: 256 * 1024 ** 2 })
    expect(pod.containers[1]).toMatchObject({ name: 'side', state: 'running', restarts: 0, lastExitCode: null, limitCpu: null })
    expect(restartedContainers(pod).map((c) => c.name)).toEqual(['app'])
  })

  it('lists the newest events first and cuts the list', () => {
    expect(recentEvents(describePod.events).map((e) => e.reason)).toEqual(['BackOff', 'Pulled'])
    expect(recentEvents(Array.from({ length: 9 }, (_, i) => ({ reason: `r${i}`, last_timestamp: `2026-12-11T01:0${i}:00Z` })), 3).map((e) => e.reason)).toEqual(['r8', 'r7', 'r6'])
    expect(recentEvents(undefined)).toEqual([])
  })

  it('picks the labeled container, else the one that restarted or waits', () => {
    const pod = podFact(describePod)
    expect(aboutContainer(pod, 'side')?.name).toBe('side')
    expect(aboutContainer(pod, '')?.name).toBe('app')
    expect(aboutContainer(podFact({ containers: [] }), '')).toBeNull()
  })

  it('sets the use against the sums of requests and limits, and a missing limit stays missing', () => {
    const pod = podFact(describePod)
    const rows = usageRows(pod, { name: 'api-1', cpu: '250m', memory: '200Mi' })
    // the second container has no CPU limit and no memory request: the sum over containers is then not known
    expect(rows[0]).toMatchObject({ resource: 'cpu', used: 250, request: 150, limit: null, percentOfLimit: null, percentOfRequest: 167 })
    expect(rows[1]).toMatchObject({ resource: 'memory', used: 200 * 1024 ** 2, request: null, limit: null })
    const single = podFact({ containers: [describePod.containers[0]] })
    expect(usageRows(single, { cpu: '250m', memory: '200Mi' }).map((r) => r.percentOfLimit)).toEqual([50, 78])
    expect(usageRows(single, null).map((r) => r.used)).toEqual([null, null])
  })

  it('draws a bar with a line at the request and the limit only from values the row holds', () => {
    const single = podFact({ containers: [describePod.containers[0]] })
    const rows = usageRows(single, { cpu: '250m', memory: '200Mi' })
    // CPU: 250m of a 500m limit and a 100m request; memory: 200Mi of 256Mi and 128Mi
    expect(usageBar(rows[0])).toEqual({ usedPct: 50, requestPct: 20, limitPct: 100 })
    expect(usageBar(rows[1])).toEqual({ usedPct: 78.1, requestPct: 50, limitPct: 100 })
    // no limit: the bar ends at the larger of use and request, and the limit has no line
    expect(usageBar({ resource: 'cpu', used: 300, request: 150, limit: null, percentOfLimit: null, percentOfRequest: 200 })).toEqual({ usedPct: 100, requestPct: 50, limitPct: null })
    // a request above the use with no limit: the bar ends at the request
    expect(usageBar({ resource: 'cpu', used: 100, request: 400, limit: null, percentOfLimit: null, percentOfRequest: 25 })).toEqual({ usedPct: 25, requestPct: 100, limitPct: null })
    // neither value, or no use: no bar
    expect(usageBar({ resource: 'cpu', used: 300, request: null, limit: null, percentOfLimit: null, percentOfRequest: null })).toBeNull()
    expect(usageBar({ resource: 'cpu', used: null, request: 100, limit: 200, percentOfLimit: null, percentOfRequest: null })).toBeNull()
  })

  it('takes a Pod\'s row out of the namespace\'s metrics by name', () => {
    expect(podMetricRow([{ name: 'a', cpu: '1m' }, { name: 'b', cpu: '2m' }], 'b')).toEqual({ name: 'b', cpu: '2m' })
    expect(podMetricRow([{ name: 'a' }], 'z')).toBeNull()
  })
})

describe('a node\'s and a Job\'s facts', () => {
  it('finds the condition that makes a node not ready, else a pressure that is on', () => {
    const down = nodeFact({ name: 'n1', status: 'NotReady', conditions: [{ type: 'Ready', status: 'Unknown', reason: 'NodeStatusUnknown' }, { type: 'MemoryPressure', status: 'False' }] })
    expect(nodeProblem(down)).toMatchObject({ type: 'Ready', status: 'Unknown', reason: 'NodeStatusUnknown' })
    const pressured = nodeFact({ name: 'n1', conditions: [{ type: 'Ready', status: 'True' }, { type: 'DiskPressure', status: 'True', reason: 'KubeletHasDiskPressure' }] })
    expect(nodeProblem(pressured)?.type).toBe('DiskPressure')
    expect(nodeProblem(nodeFact({ conditions: [{ type: 'Ready', status: 'True' }] }))).toBeNull()
  })

  it('keeps the cpu and memory allocation rows and the reason they could not be read', () => {
    const n = nodeFact({ name: 'n1', allocated_resources: [{ resource: 'cpu', requests: '1 (25%)', limits: '2 (50%)' }, { resource: 'pods', requests: '9', limits: '0' }, { resource: 'memory', requests: '1Gi (10%)', limits: '2Gi (20%)' }] })
    expect(n.allocated.map((r) => r.resource)).toEqual(['cpu', 'memory'])
    expect(nodeFact({ allocated_error: 'forbidden' }).allocatedError).toBe('forbidden')
    expect(nodeUsage([{ name: 'n1', cpu_percent: '40%', memory_percent: '55%' }], 'n1')).toEqual({ cpu: '40%', memory: '55%' })
    expect(nodeUsage([{ name: 'n2' }], 'n1')).toBeNull()
  })

  it('reads a Job\'s counts, its Failed condition and its newest Pods', () => {
    const job = jobFact({ name: 'j1', failed: 3, succeeded: 0, active: 0, backoff_limit: 3, conditions: [{ type: 'Failed', status: 'True', reason: 'BackoffLimitExceeded', message: 'Job has reached the specified backoff limit' }] })
    expect(job).toMatchObject({ name: 'j1', failed: 3, backoffLimit: 3, failure: { reason: 'BackoffLimitExceeded' } })
    expect(jobFact({ name: 'j2', conditions: [{ type: 'Complete', status: 'True' }] }).failure).toBeNull()
    expect(jobPods([{ name: 'a', created_at: '2026-12-11T01:00:00Z', status: 'Error', restart_count: 0 }, { name: 'b', created_at: '2026-12-11T02:00:00Z', status: 'Running', restart_count: 1 }], 1)).toEqual([{ name: 'b', status: 'Running', restarts: 1 }])
  })
})
