import { describe, expect, it } from 'vitest'
import hookSrc from './useEnrich.ts?raw'
import panelSrc from './AlertEnrichPanel.tsx?raw'

import { ENRICH_KINDS, MAX_ENRICH_READS, enrichKindOf, enrichReads, enrichTarget, onSelectedCluster } from './kinds'
import { ENRICH_QUERY_OPTIONS, planReads } from './useEnrich'
import { podFact } from './facts'

describe('the alert names the context panel knows', () => {
  it('names the five kinds by the kube-prometheus names and their usual spellings', () => {
    expect(['KubePodCrashLooping', 'PodCrashLoopBackOff'].map(enrichKindOf)).toEqual(['crashLoop', 'crashLoop'])
    expect(['KubeContainerOOMKilled', 'ContainerOOMKilled', 'PodOOM', 'oom-killed'].map(enrichKindOf)).toEqual(['oom', 'oom', 'oom', 'oom'])
    expect(['KubeNodeNotReady', 'KubeNodeUnreachable'].map(enrichKindOf)).toEqual(['notReady', 'notReady'])
    expect(['KubeJobFailed', 'JobFailed'].map(enrichKindOf)).toEqual(['jobFailed', 'jobFailed'])
    expect(['KubePodImagePullBackOff', 'ErrImagePull'].map(enrichKindOf)).toEqual(['imagePull', 'imagePull'])
  })

  it('names nothing for the alerts it has no words for', () => {
    expect(['KubePodNotReady', 'KubeContainerWaiting', 'CPUThrottlingHigh', 'Watchdog', 'Zoom', '', 'KubeNodeReadinessFlapping'].map(enrichKindOf)).toEqual([null, null, null, null, null, null, null])
  })

  it('reads the object a scrape without honorLabels moved, not the collector beside it', () => {
    expect(enrichTarget('crashLoop', { job: 'kube-state-metrics', namespace: 'monitoring', pod: 'ksm-0', container: 'kube-state-metrics', exported_namespace: 'shop', exported_pod: 'cart-1', exported_container: 'app', uid: '6f1c' }))
      .toEqual({ kind: 'pod', namespace: 'shop', pod: 'cart-1', container: 'app' })
  })

  it('takes the object from the labels the kind reads, and none without them', () => {
    expect(enrichTarget('crashLoop', { namespace: 'web', pod: 'api-1', container: 'app' })).toEqual({ kind: 'pod', namespace: 'web', pod: 'api-1', container: 'app' })
    expect(enrichTarget('oom', { namespace: 'web', pod: 'api-1' })).toEqual({ kind: 'pod', namespace: 'web', pod: 'api-1', container: '' })
    expect(enrichTarget('notReady', { node: 'n1' })).toEqual({ kind: 'node', node: 'n1' })
    expect(enrichTarget('jobFailed', { namespace: 'batch', job_name: 'nightly-1' })).toEqual({ kind: 'job', namespace: 'batch', job: 'nightly-1' })
    expect(enrichTarget('crashLoop', { namespace: 'web' })).toBeNull()
    expect(enrichTarget('notReady', { namespace: 'web', pod: 'p' })).toBeNull()
    expect(enrichTarget('jobFailed', { job_name: 'j' })).toBeNull()
  })
})

// The most reads one opening of the window makes is 4 (docs/dashboards.md), whatever the alert names and what the
// reads answer.
describe('the reads of the alert window', () => {
  const pod = (extra: Record<string, unknown> = {}) => podFact({
    name: 'api-1', node_name: 'n1', containers: [{ name: 'app', restart_count: 3, ready: false, state: { waiting: { reason: 'CrashLoopBackOff' } }, ...extra }, { name: 'side', restart_count: 1, state: { running: {} } }],
  })
  const targets = {
    crashLoop: { kind: 'pod', namespace: 'web', pod: 'api-1', container: 'app' },
    oom: { kind: 'pod', namespace: 'web', pod: 'api-1', container: 'app' },
    imagePull: { kind: 'pod', namespace: 'web', pod: 'api-1', container: '' },
    notReady: { kind: 'node', node: 'n1' },
    jobFailed: { kind: 'job', namespace: 'batch', job: 'j1' },
  } as const

  it('is at most four for every kind, with the Pod answered or not', () => {
    for (const kind of ENRICH_KINDS) {
      expect(enrichReads(kind).length, kind).toBeLessThanOrEqual(MAX_ENRICH_READS)
      for (const p of [null, pod()]) expect(planReads(kind, targets[kind], true, p, '').reads.length, kind).toBeLessThanOrEqual(MAX_ENRICH_READS)
    }
  })

  it('keeps an answer for 120 seconds and never asks again on its own', () => {
    expect(ENRICH_QUERY_OPTIONS).toMatchObject({ staleTime: 120_000, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false })
    expect(ENRICH_QUERY_OPTIONS.gcTime).toBeGreaterThanOrEqual(120_000)
    expect(ENRICH_QUERY_OPTIONS).not.toHaveProperty('refetchInterval')
  })

  it('reads nothing for a person who may not read Pods, or an alert that names no object', () => {
    for (const kind of ENRICH_KINDS) {
      expect(planReads(kind, targets[kind], false, pod(), '').reads, kind).toEqual([])
      expect(planReads(kind, null, true, pod(), '').reads, kind).toEqual([])
    }
  })

  it('reads the Pod alone first, then its log, use and node once the Pod answered', () => {
    expect(planReads('crashLoop', targets.crashLoop, true, null, '').reads).toEqual(['pod'])
    expect(planReads('crashLoop', targets.crashLoop, true, pod(), '')).toEqual({ reads: ['pod', 'previousLogs', 'podMetrics', 'node'], node: 'n1', logContainer: 'app' })
    expect(planReads('imagePull', targets.imagePull, true, pod(), '').reads).toEqual(['pod'])
  })

  it('reads no earlier log for a Pod that never restarted, and the one container that was picked', () => {
    const fresh = podFact({ name: 'api-1', node_name: 'n1', containers: [{ name: 'app', restart_count: 0, state: { running: {} } }] })
    expect(planReads('crashLoop', targets.crashLoop, true, fresh, '').reads).toEqual(['pod', 'podMetrics', 'node'])
    expect(planReads('crashLoop', targets.crashLoop, true, pod(), 'side').logContainer).toBe('side')
    expect(planReads('crashLoop', targets.crashLoop, true, pod(), 'nope').logContainer).toBe('app')
  })

  it('reads a node alert\'s node, its events and use, and a Job and its Pods, with no Pod read', () => {
    expect(planReads('notReady', targets.notReady, true, null, '')).toEqual({ reads: ['node', 'nodeEvents', 'nodeMetrics'], node: 'n1', logContainer: '' })
    expect(planReads('jobFailed', targets.jobFailed, true, null, '').reads).toEqual(['job', 'jobPods'])
  })
})

describe('an alert of another cluster than the selected one', () => {
  it('is read for only when the alert is on the selected cluster (an alert that names none counts as on it)', () => {
    // the panel hands the alert's cluster to the reads, and the reads' permission to go out includes it
    expect(panelSrc).toContain('alert.cluster)')
    expect(hookSrc).toMatch(/const allowed = has\('resource\.pod\.read'\) && target !== null && sameCluster/)
    expect([onSelectedCluster('c1', 'c1'), onSelectedCluster('', 'c1'), onSelectedCluster('c1', 'c2'), onSelectedCluster('c1', ''), onSelectedCluster('', '')]).toEqual([true, true, false, false, false])
  })
})
