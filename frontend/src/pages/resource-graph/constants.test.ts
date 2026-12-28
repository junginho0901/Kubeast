import { describe, expect, it } from 'vitest'

// @ts-expect-error the checker is a plain script with no types
import { ratio, tokenColour } from '../../../scripts/token-contrast.mjs'
import type { ColorMode } from '@/utils/colorMode'
import { chosenChipStroke, edgeStroke, edgeStyles, isIssueNode, kindWeight, nodeColor, nodeState, pointsUp, statusColor, edgeDrawn } from './constants'
import { lineColorFor } from './traffic'

// Every edge k8s-service draws (internal/k8s/resource_graph*.go), source → target.
const SERVER_EDGES: Array<[string, string]> = [
  ['Deployment', 'ReplicaSet'], ['StatefulSet', 'Pod'], ['DaemonSet', 'Pod'], ['ReplicaSet', 'Pod'],
  ['CronJob', 'Job'], ['Job', 'Pod'],
  ['Pod', 'ConfigMap'], ['Pod', 'Secret'], ['Pod', 'PersistentVolumeClaim'],
  ['Service', 'Pod'], ['Ingress', 'Service'], ['Ingress', 'Secret'], ['HorizontalPodAutoscaler', 'Deployment'],
  ['NetworkPolicy', 'Pod'], ['EndpointSlice', 'Service'],
  ['PersistentVolumeClaim', 'PersistentVolume'], ['StorageClass', 'PersistentVolume'],
  ['RoleBinding', 'Role'], ['RoleBinding', 'ServiceAccount'], ['ServiceAccount', 'Deployment'], ['ServiceAccount', 'DaemonSet'], ['ServiceAccount', 'Pod'],
]

describe('resource graph rows', () => {
  it('lays every server edge down the rows once the upward ones are turned', () => {
    for (const [source, target] of SERVER_EDGES) {
      const [top, bottom] = pointsUp(source, target) ? [target, source] : [source, target]
      expect(kindWeight[top], `${source} → ${target}`).toBeGreaterThanOrEqual(kindWeight[bottom])
    }
  })

  it('turns only the edges whose source kind sits below the target', () => {
    expect(SERVER_EDGES.filter(([s, t]) => pointsUp(s, t))).toEqual([
      ['NetworkPolicy', 'Pod'],
      ['EndpointSlice', 'Service'],
      ['StorageClass', 'PersistentVolume'],
      ['RoleBinding', 'Role'],
      ['RoleBinding', 'ServiceAccount'],
      ['ServiceAccount', 'Deployment'],
      ['ServiceAccount', 'DaemonSet'],
      ['ServiceAccount', 'Pod'],
    ])
  })

  it('puts a Service on the row of the workloads it selects for', () => {
    expect(kindWeight.Service).toBe(kindWeight.Deployment)
  })
})

// Every status the server gives a node (internal/k8s/resource_graph*.go): the Issues filter and the floating chat's
// problem count keep the same ones — a Service's type, a StorageClass's provisioner or "Active" is not a problem.
describe('resource graph issues', () => {
  it('counts as problems only the statuses the Issues filter keeps', () => {
    // a Deployment not yet ready ("Progressing") is drawn yellow, so the Issues filter keeps it too
    const issues = ['Pending', 'Failed', 'CrashLoopBackOff', 'ImagePullBackOff', 'Error', 'Terminating', 'Progressing', 'Lost']
    const fine = ['Running', 'Succeeded', 'Active', 'Bound', 'ClusterIP', 'NodePort', 'LoadBalancer', 'ExternalName', 'rancher.io/local-path', 'Available', 'Complete', '', undefined]
    expect(issues.filter((status) => !isIssueNode({ status }))).toEqual([])
    expect(fine.filter((status) => isIssueNode({ status }))).toEqual([])
    // every status drawn yellow or red is an issue, and no other
    for (const status of [...issues, ...fine]) {
      const c = statusColor(status ?? '')
      expect(isIssueNode({ status }), `${status} is ${c}`).toBe(c === '#eab308' || c === '#ef4444')
    }
  })

  // A pod or workload box is drawn as its list draws it (the server's health): a pod Running but not ready is yellow,
  // CrashLoopBackOff red whatever its phase, a StatefulSet short of ready yellow, an Idle one grey.
  it('takes the lists\' health over the status text', () => {
    expect(nodeColor({ status: 'Running', health: 'warn' })).toBe('#eab308')
    expect(isIssueNode({ status: 'Running', health: 'warn' })).toBe(true)
    expect(isIssueNode({ status: 'CrashLoopBackOff', health: 'error' })).toBe(true)
    expect(isIssueNode({ status: 'Degraded', health: 'warn' })).toBe(true)
    expect(isIssueNode({ status: 'Completed', health: 'ok' })).toBe(false)
    expect(nodeColor({ status: 'Idle' })).toBe('#64748b')
    expect(isIssueNode({ status: 'Idle' })).toBe(false)
  })
})

// The graph draws its boxes' borders, its lines and its arrowheads in hex: marker colours and the legend's SVG
// attributes do not read a variable. Light has its own set, High contrast (black) draws the default values; each is 3:1 or more on its grounds
// (WCAG 2.2 SC 1.4.11); the default and dark modes draw what they drew.
const ratioOf = (a: string, b: string) => ratio(tokenColour(a, new Map()), tokenColour(b, new Map()))
const GROUNDS = ['#000000', '#0a0a0a']

describe('resource graph colours by mode', () => {
  it('draws the default and dark modes in the values they had', () => {
    for (const mode of ['default', 'dark'] as const) {
      expect(nodeColor({ health: 'ok' }, mode)).toBe('#22c55e')
      expect(nodeColor({ health: 'warn' }, mode)).toBe('#eab308')
      expect(nodeColor({ health: 'error' }, mode)).toBe('#ef4444')
      expect(nodeColor({ status: 'Idle' }, mode)).toBe('#64748b')
      expect(edgeStroke('owns', mode)).toBe('#94a3b8')
      expect(edgeStroke('selects', mode)).toBe('#3b82f6')
      expect(lineColorFor('allowed', mode)).toBe('#10b981')
    }
    expect(Object.fromEntries(Object.entries(edgeStyles).map(([k, v]) => [k, v.stroke]))).toEqual({
      owns: '#94a3b8', selects: '#3b82f6', mounts: '#a855f7', routes: '#22c55e', binds: '#f97316', bound_to: '#d946ef',
      provisions: '#6b7280', hpa_targets: '#eab308', network_policy: '#ef4444', endpoint_of: '#06b6d4', sa_used_by: '#f97316', tls: '#14b8a6',
    })
  })

  // light: white and the page (#f5f7f8); hc: black and its card surface (#0a0a0a)
  it.each([['light', ['#ffffff', '#f5f7f8']], ['hc', GROUNDS]] as [ColorMode, string[]][])('keeps every %s colour at 3:1 on its grounds', (mode, grounds) => {
    const colours = [
      ...(['ok', 'warn', 'error'] as const).map((health) => nodeColor({ health }, mode)),
      nodeColor({ status: 'Idle' }, mode),
      ...Object.keys(edgeStyles).map((type) => edgeStroke(type, mode)),
      ...(['allowed', 'dropped', 'mixed'] as const).map((s) => lineColorFor(s, mode)),
    ]
    expect(colours).toHaveLength(4 + 12 + 3)
    const under = colours.flatMap((c) => grounds.map((g) => ({ c, g, r: ratioOf(c, g) })).filter((x) => x.r < 3))
    expect(under).toEqual([])
  })

  it('names the issues by state, whatever the mode draws', () => {
    expect(nodeState({ health: 'warn' })).toBe('warn')
    expect(nodeState({ status: 'CrashLoopBackOff' })).toBe('error')
    expect(nodeState({ status: 'Running' })).toBe('ok')
    expect(nodeState({ status: 'Idle' })).toBe('other')
    expect(isIssueNode({ health: 'warn' })).toBe(true)
    expect(isIssueNode({ status: 'Running' })).toBe(false)
  })
})

// the fills of a chosen chip: the ink of each mode (the four of the console, then carrot and green, light and dark)
describe('a chosen legend chip', () => {
  const lum = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0)
  const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05)

  it('draws its line 3:1 and over on its fill in every mode', () => {
    for (const [mode, fill] of [['default', '#ffffff'], ['dark', '#ffffff'], ['hc', '#ffffff'], ['light', '#1f2328'], ['light', '#2a3038'], ['dark', '#f3f4f5']] as const) {
      for (const type of [...Object.keys(edgeStyles), 'unknown']) {
        expect(ratio(chosenChipStroke(type, mode), fill), `${type} ${mode} ${fill}`).toBeGreaterThanOrEqual(3)
      }
    }
  })
})

describe('edgeDrawn', () => {
  const tr = (_key: string, fallback: string) => fallback
  it('draws and names a policy line to a host network pod apart', () => {
    expect(edgeDrawn('network_policy', false, tr)).toEqual({ strokeDasharray: '4 4', word: 'policy' })
    expect(edgeDrawn('network_policy', true, tr)).toEqual({ strokeDasharray: '1 5', word: 'policy (host network: depends on the plugin)' })
    expect(edgeDrawn('mounts', true, tr)).toEqual({ strokeDasharray: '5 5', word: 'mounts' })
    expect(edgeDrawn('not_known', true, tr)).toEqual({ strokeDasharray: undefined, word: 'owns' })
  })
})
