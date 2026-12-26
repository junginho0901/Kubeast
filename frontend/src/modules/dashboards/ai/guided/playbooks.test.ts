import { describe, expect, it } from 'vitest'

import { alertPanels } from '@/modules/registry'
import { dashboardsModule } from '../../contract'
import cases from './guidedPlaybooks.cases.json'
import {
  DASHBOARD_READ_PERMISSION, GUIDED_TOOL_PERMISSION, MAX_STEP_READS, OBJECTS_READ_PERMISSION, PLAYBOOKS, PLAYBOOK_STEPS, POD_READ_PERMISSION,
  guidedShown, stepWindow, visibleSteps, workloadOf,
} from './playbooks'

describe('the playbooks are the server\'s', () => {
  it('names the same four symptoms, each with a first step the screen draws and the server\'s steps after it', () => {
    expect([...PLAYBOOKS]).toEqual(Object.keys(cases.playbooks))
    for (const p of PLAYBOOKS) {
      const steps = PLAYBOOK_STEPS[p]
      expect(steps[0].id, p).toBe('first')
      expect(steps[0].server, p).toBe(false)
      // the steps the server's guided.py holds; a 'k8s' step is one read of the cluster's objects (k8s-service route-check)
      const queried = steps.slice(1).filter((s) => s.source !== 'k8s')
      expect(queried.map((s) => s.id), p).toEqual(Object.keys(cases.playbooks[p]))
      expect(steps.slice(1).every((s) => s.server), p).toBe(true)
    }
  })

  it('adds one route step to the failing-requests row only, read as the person with no model', () => {
    const k8s = PLAYBOOKS.flatMap((p) => PLAYBOOK_STEPS[p].filter((s) => s.source === 'k8s').map((s) => `${p}/${s.id}`))
    expect(k8s).toEqual(['errors/routes'])
    expect(PLAYBOOK_STEPS.errors.map((s) => s.id)).toEqual(['first', 'rates', 'routes', 'restarts'])
    const routes = PLAYBOOK_STEPS.errors[2]
    expect(routes.needs).toEqual([OBJECTS_READ_PERMISSION])
    const held = (...keys: string[]) => (perm: string) => keys.includes(perm)
    expect(visibleSteps('errors', held(OBJECTS_READ_PERMISSION)).map((s) => s.id)).toEqual(['routes'])
    expect(visibleSteps('errors', held(GUIDED_TOOL_PERMISSION, DASHBOARD_READ_PERMISSION)).map((s) => s.id)).toEqual(['rates', 'restarts'])
  })

  it('reads at most four queries in any step, the number the server holds too', () => {
    expect(MAX_STEP_READS).toBe(cases.maxStepReads)
    expect(MAX_STEP_READS).toBe(4)
    for (const p of PLAYBOOKS) for (const n of Object.values(cases.playbooks[p])) expect(n, p).toBeLessThanOrEqual(MAX_STEP_READS)
  })
})

describe('what a person is shown', () => {
  const held = (...keys: string[]) => (perm: string) => keys.includes(perm)

  it('hides a step whose keys are not held and goes on with the others', () => {
    expect(visibleSteps('latency', held()).map((s) => s.id)).toEqual([])
    expect(visibleSteps('latency', held(POD_READ_PERMISSION)).map((s) => s.id)).toEqual(['first'])
    expect(visibleSteps('latency', held(GUIDED_TOOL_PERMISSION, DASHBOARD_READ_PERMISSION)).map((s) => s.id)).toEqual(['percentiles', 'pressure'])
    expect(visibleSteps('latency', held(GUIDED_TOOL_PERMISSION)).map((s) => s.id)).toEqual([])
    expect(visibleSteps('workload', held(POD_READ_PERMISSION, GUIDED_TOOL_PERMISSION, DASHBOARD_READ_PERMISSION)).map((s) => s.id)).toEqual(['first', 'replicas', 'pods'])
  })

  it('is drawn only with AI on, on the console\'s cluster, for a namespace and workload, and with a step to show', () => {
    const base = { ai: 'on', cluster: 'c1', alertCluster: 'c1', namespace: 'web', workload: 'api', has: held(POD_READ_PERMISSION) }
    expect(guidedShown(base)).toBe(true)
    expect(guidedShown({ ...base, ai: 'off' })).toBe(false)
    expect(guidedShown({ ...base, ai: 'unknown' })).toBe(false)
    expect(guidedShown({ ...base, cluster: '' })).toBe(false)
    expect(guidedShown({ ...base, alertCluster: 'c2' })).toBe(false)
    expect(guidedShown({ ...base, namespace: 'Web' })).toBe(false)
    expect(guidedShown({ ...base, workload: null })).toBe(false)
    expect(guidedShown({ ...base, has: held() })).toBe(false)
    expect(guidedShown({ ...base, has: held(GUIDED_TOOL_PERMISSION, DASHBOARD_READ_PERMISSION) })).toBe(true)
  })

  it('is drawn in the alert window only with the module on', () => {
    expect(alertPanels([]).map((p) => p.id)).toEqual([])
    expect(alertPanels([dashboardsModule]).map((p) => p.id)).toEqual(['dashboards-alert-enrich', 'dashboards-guided-checks'])
  })
})

describe('the workload and the range', () => {
  it('takes the workload from its own label or from the Pod\'s name', () => {
    expect(workloadOf({ deployment: 'api' })).toBe('api')
    expect(workloadOf({ pod: 'api-5d9c8b7f6d-x2x4k' })).toBe('api')
    expect(workloadOf({ pod: 'db-0' })).toBe('db')
    for (const [pod, workload] of Object.entries(cases.podNames)) expect(workloadOf({ pod }), pod).toBe(workload)
    // a DaemonSet's two-word name is not cut to its first word, and a Pod name that fits no shape names no workload
    expect(workloadOf({ pod: 'node-exporter-x7k2p' })).toBe('node-exporter')
    expect(workloadOf({ pod: 'api-gateway-x7k2p' })).toBe('api-gateway')
    expect(workloadOf({ pod: 'api' })).toBeNull()
    expect(workloadOf({ namespace: 'web' })).toBeNull()
    expect(workloadOf({ deployment: 'Api.*' })).toBeNull()
  })

  it('names no workload from the collector\'s Pod on an alert about another object', () => {
    const ksm = { job: 'kube-state-metrics', service: 'kps-kube-state-metrics', container: 'kube-state-metrics', pod: 'kps-kube-state-metrics-6d8f9c7b5-x2x4k' }
    expect(workloadOf({ ...ksm, namespace: 'batch', job_name: 'nightly' })).toBeNull()
    expect(workloadOf({ ...ksm, namespace: 'monitoring', node: 'n1' })).toBeNull()
    expect(workloadOf({ ...ksm, namespace: 'shop', horizontalpodautoscaler: 'web' })).toBeNull()
    expect(workloadOf({ ...ksm, namespace: 'monitoring' })).toBe('kps-kube-state-metrics')
  })

  it('reads the range the alert\'s dashboard link shows, an hour at least, at most 120 points', () => {
    const now = Date.parse('2026-12-11T12:00:00Z')
    const w = stepWindow('2026-12-11T11:50:00Z', null, now)
    expect(w.end - w.start).toBe(3600)
    expect(Math.floor((w.end - w.start) / w.step)).toBeLessThanOrEqual(120)
    const old = stepWindow('2026-12-09T00:00:00Z', '2026-12-09T06:00:00Z', now)
    expect(old.start).toBe(Date.parse('2026-12-08T23:45:00Z') / 1000)
    expect(Math.floor((old.end - old.start) / old.step)).toBeLessThanOrEqual(300)
    expect(stepWindow('garbage', null, now).end - stepWindow('garbage', null, now).start).toBe(3600)
  })
})

describe('the workload of an alert whose labels the scrape moved', () => {
  it('is the object\'s, never the collector\'s', () => {
    const scraped = { job: 'kube-state-metrics', namespace: 'monitoring', pod: 'kps-kube-state-metrics-6d8f9c7b5-bcdfg', exported_namespace: 'shop' }
    expect(workloadOf({ ...scraped, exported_pod: 'cart-7d9f8b6c5-xk2lp' })).toBe('cart')
    expect(workloadOf(scraped)).toBeNull()
    // a node-exporter disk alert names no workload
    expect(workloadOf({ job: 'node-exporter', instance: '10.0.0.7:9100', namespace: 'monitoring', pod: 'kps-prometheus-node-exporter-x7k2p', device: '/dev/sda1' })).toBeNull()
  })
})
