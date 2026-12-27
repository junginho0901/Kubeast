import { describe, expect, it } from 'vitest'
import { alertResource, inboxState, liveLineOf, liveStateOf, previewAnswers, severityChoices, silenceStart, storeLimited, storeLimitedSeconds, storeRefetchMs } from './alertInbox'

describe('the object an alert is about', () => {
  it('takes the most specific namespaced label first', () => {
    expect(alertResource({ namespace: 'apps', pod: 'api-1', deployment: 'api', node: 'n1' })).toEqual({ kind: 'Pod', namespace: 'apps', name: 'api-1' })
    expect(alertResource({ namespace: 'apps', deployment: 'api', service: 'kube-state-metrics' })).toEqual({ kind: 'Deployment', namespace: 'apps', name: 'api' })
    expect(alertResource({ namespace: 'batch', job_name: 'nightly' })).toEqual({ kind: 'Job', namespace: 'batch', name: 'nightly' })
  })

  it('a node or volume alert opens the cluster-scoped object; without a match there is nothing to open', () => {
    expect(alertResource({ node: 'n1', instance: '10.0.0.1:9100' })).toEqual({ kind: 'Node', name: 'n1' })
    expect(alertResource({ pod: 'api-1' })).toBeNull() // a pod name without its namespace is not enough
    expect(alertResource({ namespace: 'apps', service: 'api' })).toBeNull()
    expect(alertResource({ alertname: 'Watchdog' })).toBeNull()
  })
})

// The labels kube-prometheus-stack gives these alerts: kube-state-metrics' series keep the labels of the scrape that the
// object does not have (honorLabels), so a Deployment's alert carries the collector's pod, service and container.
const KSM = { job: 'kube-state-metrics', endpoint: 'http', instance: '10.0.1.5:8080', service: 'kps-kube-state-metrics', container: 'kube-state-metrics', pod: 'kps-kube-state-metrics-6d8f9c7b5-abcde' }
const EXPORTER = { job: 'node-exporter', endpoint: 'http-metrics', instance: '10.0.0.7:9100', service: 'kps-prometheus-node-exporter', container: 'node-exporter', pod: 'kps-prometheus-node-exporter-x7k2p' }
const KUBELET = { job: 'kubelet', endpoint: 'https-metrics', metrics_path: '/metrics/cadvisor', instance: '10.0.0.7:10250', service: 'kps-kubelet', node: 'n1' }
// a series about a Pod carries the Pod's own labels and its uid
const REAL = { job: 'kube-state-metrics', endpoint: 'http', instance: '10.0.1.5:8080', service: 'kps-kube-state-metrics', uid: '6f1c' }

type Case = [string, Record<string, string>, { kind: string; name: string; namespace?: string } | null, Record<string, string>]
const CASES: Case[] = [
  ['KubePodCrashLooping', { ...REAL, namespace: 'shop', pod: 'cart-7d9f8b6c5-xk2lp', container: 'app', reason: 'CrashLoopBackOff' },
    { kind: 'Pod', namespace: 'shop', name: 'cart-7d9f8b6c5-xk2lp' }, { namespace: 'shop', pod: 'cart-7d9f8b6c5-xk2lp' }],
  ['KubePodNotReady', { namespace: 'shop', pod: 'cart-7d9f8b6c5-xk2lp' },
    { kind: 'Pod', namespace: 'shop', name: 'cart-7d9f8b6c5-xk2lp' }, { namespace: 'shop', pod: 'cart-7d9f8b6c5-xk2lp' }],
  ['KubePodCrashLooping', { ...REAL, namespace: 'monitoring', pod: KSM.pod, container: 'kube-state-metrics' },
    { kind: 'Pod', namespace: 'monitoring', name: KSM.pod }, { namespace: 'monitoring', pod: KSM.pod }],
  ['CPUThrottlingHigh', { ...KUBELET, namespace: 'monitoring', pod: KSM.pod, container: 'kube-state-metrics' },
    { kind: 'Pod', namespace: 'monitoring', name: KSM.pod }, { namespace: 'monitoring', pod: KSM.pod }],
  ['KubeDeploymentReplicasMismatch', { ...KSM, namespace: 'shop', deployment: 'web' },
    { kind: 'Deployment', namespace: 'shop', name: 'web' }, { namespace: 'shop', deployment: 'web' }],
  ['KubeStatefulSetReplicasMismatch', { ...KSM, namespace: 'shop', statefulset: 'db' },
    { kind: 'StatefulSet', namespace: 'shop', name: 'db' }, { namespace: 'shop', statefulset: 'db' }],
  ['KubeJobFailed', { ...KSM, namespace: 'batch', job_name: 'nightly-29111' },
    { kind: 'Job', namespace: 'batch', name: 'nightly-29111' }, { namespace: 'batch', job_name: 'nightly-29111' }],
  ['KubeHpaMaxedOut', { ...KSM, namespace: 'shop', horizontalpodautoscaler: 'web' },
    { kind: 'HorizontalPodAutoscaler', namespace: 'shop', name: 'web' }, { namespace: 'shop', horizontalpodautoscaler: 'web' }],
  ['KubePdbNotEnoughHealthyPods', { ...KSM, namespace: 'shop', poddisruptionbudget: 'web' },
    { kind: 'PodDisruptionBudget', namespace: 'shop', name: 'web' }, { namespace: 'shop', poddisruptionbudget: 'web' }],
  // its rule divides two series ignoring job and instance, so the Pod is not certainly the collector's: both are asked
  ['KubeQuotaFullyUsed', { service: KSM.service, container: KSM.container, endpoint: KSM.endpoint, pod: KSM.pod, namespace: 'shop', resourcequota: 'compute', resource: 'cpu' },
    { kind: 'ResourceQuota', namespace: 'shop', name: 'compute' }, { namespace: 'shop', pod: KSM.pod, resourcequota: 'compute' }],
  // a Pod's series joined with its node carries the same: the Pod stays beside the Node
  ['KubeNodeNotReady', { ...KSM, namespace: 'monitoring', node: 'n1', condition: 'Ready', status: 'true' },
    { kind: 'Node', name: 'n1' }, { namespace: 'monitoring', pod: KSM.pod, node: 'n1' }],
  ['NodeClockNotSynchronising', { ...EXPORTER, namespace: 'monitoring', node: 'n1' },
    { kind: 'Node', name: 'n1' }, { namespace: 'monitoring', pod: EXPORTER.pod, node: 'n1' }],
  ['NodeFilesystemAlmostOutOfSpace', { ...EXPORTER, namespace: 'monitoring', device: '/dev/nvme0n1p1' },
    null, { namespace: 'monitoring', pod: EXPORTER.pod }],
  ['KubePersistentVolumeFillingUp', { ...KUBELET, metrics_path: '/metrics', namespace: 'shop', persistentvolumeclaim: 'data-db-0' },
    { kind: 'PersistentVolumeClaim', namespace: 'shop', name: 'data-db-0' }, { namespace: 'shop', persistentvolumeclaim: 'data-db-0' }],
]

const matches = (conditions: Record<string, string>, labels: Record<string, string>) => Object.entries(conditions).every(([k, v]) => labels[k] === v)

describe('the alerts kube-prometheus-stack sends', () => {
  it.each(CASES)('%s: the object and where its silence starts', (alertname, labels, target, conditions) => {
    const all = { alertname, severity: 'warning', ...labels }
    expect(alertResource(all)).toEqual(target)
    const start = silenceStart(all)
    expect(start).toEqual({ alertname, ...conditions })
    expect(matches(start, all)).toBe(true)
    // the same alert of another object of this namespace, scraped from the same collector
    const object = Object.keys(conditions).at(-1) as string
    expect(matches(start, { ...all, [object]: `${all[object as keyof typeof all]}-other` })).toBe(false)
  })

  it('asks both the Pod and the workload where the Pod may be a collector by another name', () => {
    const labels = { alertname: 'KubeDeploymentReplicasMismatch', ...KSM, pod: 'ksm-0', container: 'exporter', namespace: 'shop', deployment: 'web' }
    expect(silenceStart(labels)).toEqual({ alertname: 'KubeDeploymentReplicasMismatch', namespace: 'shop', pod: 'ksm-0', deployment: 'web' })
  })

  it('never widens: the collector Pod stays when no other condition can be taken', () => {
    const labels = { alertname: 'KubeNodeNotReady', ...KSM, namespace: 'monitoring', node: 'n1' }
    expect(silenceStart(labels, 'node')).toEqual({ alertname: 'KubeNodeNotReady', namespace: 'monitoring', pod: KSM.pod })
  })

  it('keeps a Pod an aggregated rule names beside a Node: the Node alone would mute its other Pods', () => {
    const labels = { alertname: 'PodStuck', namespace: 'monitoring', pod: KSM.pod, node: 'n1', job: 'kube-state-metrics' }
    expect(silenceStart(labels)).toEqual({ alertname: 'PodStuck', namespace: 'monitoring', pod: KSM.pod, node: 'n1' })
  })

  it('asks the object beside a Node: the prometheus chart puts the collector\'s node on its series', () => {
    for (const key of ['ingress', 'workload', 'hpa', 'resourcequota', 'poddisruptionbudget']) {
      expect(silenceStart({ alertname: 'A', namespace: 'shop', node: 'n1', [key]: 'web' })).toEqual({ alertname: 'A', namespace: 'shop', node: 'n1', [key]: 'web' })
    }
    expect(silenceStart({ alertname: 'A', node: 'n1', customresource_kind: 'Certificate', name: 'web-tls' })).toEqual({ alertname: 'A', node: 'n1' })
  })

  it('starts a custom resource\'s silence from its own name', () => {
    const labels = { alertname: 'CertExpiring', ...KSM, namespace: 'shop', customresource_group: 'cert-manager.io', customresource_version: 'v1', customresource_kind: 'Certificate', name: 'web-tls' }
    expect(silenceStart(labels)).toEqual({ alertname: 'CertExpiring', namespace: 'shop', customresource_group: 'cert-manager.io', customresource_kind: 'Certificate', name: 'web-tls' })
  })
})

// victoria-metrics-k8s-stack keeps honorLabels and drops uid: a Pod's series with no `container` of its own keeps the
// collector's
const VM = { job: 'kube-state-metrics', instance: '10.0.1.5:8080', service: 'vm-kube-state-metrics', container: 'kube-state-metrics' }
const CART = 'cart-7d9f8b6c5-xk2lp'

describe('a Pod\'s own series with its uid dropped', () => {
  it.each([
    ['pending, joined with its node', { ...VM, namespace: 'shop', pod: CART, phase: 'Pending', node: 'n1' }],
    ['kube_pod_info', { ...VM, namespace: 'shop', pod: CART, node: 'n1', host_ip: '10.0.0.7' }],
    ['with a claim', { ...VM, namespace: 'shop', pod: 'db-0', persistentvolumeclaim: 'data-db-0' }],
  ] as [string, Record<string, string>][])('%s: stays about the Pod', (_, labels) => {
    // a claim's name is asked beside the Pod: narrower
    const claim = labels.persistentvolumeclaim ? { persistentvolumeclaim: labels.persistentvolumeclaim } : {}
    expect(alertResource(labels)).toEqual({ kind: 'Pod', namespace: 'shop', name: labels.pod })
    expect(silenceStart({ alertname: 'A', ...labels })).toEqual({ alertname: 'A', namespace: 'shop', pod: labels.pod, ...claim })
  })

  it('still names the object where the collector goes by another Pod name, asking both', () => {
    const labels = { alertname: 'A', ...VM, namespace: 'shop', pod: 'ksm-0', deployment: 'web' }
    expect(alertResource(labels)).toEqual({ kind: 'Deployment', namespace: 'shop', name: 'web' })
    expect(silenceStart(labels)).toEqual({ alertname: 'A', namespace: 'shop', pod: 'ksm-0', deployment: 'web' })
  })

  it('keeps the Pod of an application whose job is no collector', () => {
    const labels = { alertname: 'A', job: 'cart', instance: '10.0.0.3:8080', namespace: 'shop', pod: CART, deployment: 'web' }
    expect(silenceStart(labels)).toEqual({ alertname: 'A', namespace: 'shop', pod: CART, deployment: 'web' })
  })

  // the prometheus chart puts kube-state-metrics' own Node on every series: the silence would end when it moves
  it.each([['uid', '8d1f'], ['job', 'kubelet']])('leaves the Node out where the alert carries %s %s', (label, value) => {
    const labels = { alertname: 'KubePodCrashLooping', namespace: 'monitoring', pod: KSM.pod, node: 'n5', [label]: value }
    expect(silenceStart(labels)).toEqual({ alertname: 'KubePodCrashLooping', namespace: 'monitoring', pod: KSM.pod })
  })

  it('keeps the collector\'s Pod where only a Node would be left for it', () => {
    const labels = { alertname: 'A', ...KSM, namespace: 'monitoring', node: 'n1', customresource_kind: 'Certificate' }
    expect(silenceStart(labels)).toEqual({ alertname: 'A', namespace: 'monitoring', pod: KSM.pod, node: 'n1' })
  })

  it('asks both where the Pod may be one of the object\'s own', () => {
    const labels = { alertname: 'A', ...KSM, namespace: 'monitoring', deployment: 'kps-kube-state-metrics' }
    expect(silenceStart(labels)).toEqual({ alertname: 'A', namespace: 'monitoring', pod: KSM.pod, deployment: 'kps-kube-state-metrics' })
  })
})

// the conditions a silence started from before the collector's Pod was told apart (32b1f3b58)
function before(labels: Record<string, string>): Record<string, string> {
  const namespaced = ['pod', 'deployment', 'statefulset', 'daemonset', 'job_name', 'cronjob', 'persistentvolumeclaim', 'horizontalpodautoscaler', 'replicaset']
  const object = [...(labels.namespace ? namespaced : []), 'node', 'persistentvolume'].find((k) => labels[k])
  const out: Record<string, string> = {}
  for (const k of ['alertname', 'namespace', ...(object ? [object] : [])]) if (labels[k]) out[k] = labels[k]
  return out
}

describe('where a silence starts, against before', () => {
  // wider = a condition it had is gone, but for the collector's own Pod where the object is certainly another
  const certain = (l: Record<string, string>) => l.job === 'kube-state-metrics' && !!l.instance && !!l.pod?.includes('kube-state-metrics') && !l.uid
    && ['deployment', 'ingress', 'resourcequota', 'customresource_kind'].some((k) => l[k])

  it('is never wider, and always matches its alert', () => {
    const optional: [string, string][] = [['namespace', 'shop'], ['deployment', 'web'], ['node', 'n1'], ['ingress', 'in'], ['workload', 'w'],
      ['job', 'kube-state-metrics'], ['instance', KSM.instance], ['uid', 'u1'], ['customresource_kind', 'Certificate'], ['name', 'tls'],
      ['container', 'kube-state-metrics'], ['persistentvolumeclaim', 'data'], ['resourcequota', 'compute']]
    const pods = ['', KSM.pod, CART, 'ksm-0']
    const wider: Record<string, string>[] = []
    const unmatched: Record<string, string>[] = []
    for (const pod of pods) {
      for (let mask = 0; mask < 1 << optional.length; mask++) {
        const labels: Record<string, string> = { alertname: 'A', ...(pod ? { pod } : {}), ...Object.fromEntries(optional.filter((_, i) => mask & (1 << i))) }
        const start = silenceStart(labels)
        if (!matches(start, labels)) unmatched.push(labels)
        if (Object.entries(before(labels)).some(([k, v]) => start[k] !== v && !(k === 'pod' && certain(labels)))) wider.push(labels)
      }
    }
    expect(unmatched.slice(0, 3)).toEqual([])
    expect([wider.length, wider.slice(0, 3)]).toEqual([0, []])
  })
})

describe('what the alert store says now', () => {
  const firing = { status: 'firing' as const, fingerprint: 'a', cluster: 'c1' }
  const store = (alerts: { fingerprint: string; state: string }[], truncated = false) => ({ alerts, truncated })

  it('matches the inbox alert by fingerprint', () => {
    expect(liveStateOf(firing, store([{ fingerprint: 'a', state: 'firing' }]))).toBe('firing')
    expect(liveStateOf(firing, store([{ fingerprint: 'a', state: 'silenced' }]))).toBe('silenced')
    expect(liveStateOf(firing, store([{ fingerprint: 'a', state: 'inhibited' }]))).toBe('inhibited')
    expect(liveStateOf({ ...firing, status: 'stale' }, store([]))).toBe('absent')
  })

  it('says nothing without a store, for a resolved alert, or when the list was cut short', () => {
    expect(liveStateOf(firing, undefined)).toBeNull()
    expect(liveStateOf({ ...firing, status: 'resolved' }, store([]))).toBeNull()
    expect(liveStateOf(firing, store([{ fingerprint: 'b', state: 'firing' }], true))).toBeNull()
  })
})

describe('an alert the store was not asked about', () => {
  const answer = { alerts: [], total: 0, truncated: false, filter: ['cluster="pr\\"od"'] }
  const item = { status: 'firing' as const, fingerprint: 'a', cluster: 'c1' }

  it('is not told as absent when it does not carry the label value the read was limited to', () => {
    expect(liveStateOf({ ...item, labels: {} }, answer)).toBeNull()
    expect(liveStateOf({ ...item, labels: { cluster: 'dev' } }, answer)).toBeNull()
    expect(liveStateOf({ ...item, labels: { cluster: 'pr"od' } }, answer)).toBe('absent')
    expect(liveStateOf({ ...item, labels: {} }, { ...answer, filter: [] })).toBe('absent')
    expect(liveLineOf({ ...item, labels: {} }, { on: true, answer, failed: false })).toEqual({ unknown: 'filtered', condition: 'cluster="pr\\"od"' })
  })
})

describe('an alert of Kubeast\'s engine in the store', () => {
  const engine = { status: 'firing' as const, fingerprint: 'a', source: 'engine', cluster: 'c1' }
  const store = (alerts: { fingerprint: string; state: string; engineAlert?: string }[], truncated = false) => ({ alerts, truncated })

  it('is told by the name the engine gave it there, never by the store\'s fingerprint', () => {
    expect(liveStateOf(engine, store([{ fingerprint: 'x', state: 'silenced', engineAlert: 'c1/a' }]))).toBe('silenced')
    expect(liveStateOf(engine, store([{ fingerprint: 'a', state: 'firing' }]))).toBeNull()
    expect(liveStateOf(engine, store([{ fingerprint: 'x', state: 'firing', engineAlert: 'c2/a' }]))).toBeNull()
  })

  it('has no line unless the store holds it', () => {
    expect(liveLineOf(engine, { on: false, failed: false })).toBeNull()
    expect(liveLineOf(engine, { on: true, failed: true })).toBeNull()
    expect(liveLineOf(engine, { on: true, failed: false, answer: { alerts: [], total: 0, truncated: false } })).toBeNull()
    expect(liveLineOf(engine, { on: true, failed: false, answer: { alerts: [{ fingerprint: 'x', state: 'active', engineAlert: 'c1/a' }], total: 1, truncated: false } })).toEqual({ state: 'firing' })
  })
})

describe('the alert window\'s "Alertmanager now" line', () => {
  const firing = { status: 'firing' as const, fingerprint: 'a', cluster: 'c1' }
  const listed = (n: number) => Array.from({ length: n }, (_, i) => ({ fingerprint: `x${i}`, state: 'firing' }))
  const read = (answer?: { alerts: { fingerprint: string; state: string }[]; total: number; truncated: boolean }, extra: { on?: boolean; failed?: boolean } = {}) =>
    ({ on: true, failed: false, answer, ...extra })

  it('says what the store says when it knows', () => {
    expect(liveLineOf(firing, read({ alerts: [{ fingerprint: 'a', state: 'silenced' }], total: 1, truncated: false }))).toEqual({ state: 'silenced' })
    expect(liveLineOf(firing, read({ alerts: [], total: 0, truncated: false }))).toEqual({ state: 'absent' })
    // found in a cut list: known
    expect(liveLineOf(firing, read({ alerts: [{ fingerprint: 'a', state: 'firing' }, ...listed(99)], total: 105, truncated: true }))).toEqual({ state: 'firing' })
  })

  it('tells a cut list, no answer yet, a failed answer and no store apart', () => {
    expect(liveLineOf(firing, read({ alerts: listed(100), total: 105, truncated: true }))).toEqual({ unknown: 'cut', listed: 100, total: 105 })
    expect(liveLineOf(firing, read(undefined))).toEqual({ unknown: 'loading' })
    expect(liveLineOf(firing, read(undefined, { failed: true }))).toEqual({ unknown: 'failed' })
    expect(liveLineOf(firing, read(undefined, { on: false }))).toEqual({ unknown: 'none' })
    expect(liveLineOf({ ...firing, status: 'resolved' }, read(undefined, { on: false }))).toBeNull()
  })

  it('says the store was not read because of the request limit, and in how many seconds it is read again', () => {
    expect(liveLineOf(firing, { on: true, failed: true, limited: 12 })).toEqual({ unknown: 'limited', seconds: 12 })
    // while the next read is on its way the line stays
    expect(liveLineOf(firing, { on: true, failed: false, limited: 1 })).toEqual({ unknown: 'limited', seconds: 1 })
    // an answer in hand still says what the store last said
    expect(liveLineOf(firing, { on: true, failed: true, limited: 12, answer: { alerts: [{ fingerprint: 'a', state: 'silenced' }], total: 1, truncated: false } })).toEqual({ state: 'silenced' })
  })
})

describe('a read of the alert store refused at the request limit', () => {
  const refused = (status: number, retryAfter?: string) => ({ response: { status, headers: retryAfter === undefined ? {} : { 'retry-after': retryAfter } } })

  it('reads the seconds the server names', () => {
    expect(storeLimited(refused(429, '17'))).toEqual({ retryAfter: 17 })
    expect(storeLimited(refused(429, '1'))).toEqual({ retryAfter: 1 })
  })

  it('without a usable Retry-After waits as long as the page reads anyway', () => {
    expect(storeLimited(refused(429))).toEqual({ retryAfter: 60 })
    expect(storeLimited(refused(429, 'soon'))).toEqual({ retryAfter: 60 })
    expect(storeLimited(refused(429, '0'))).toEqual({ retryAfter: 60 })
  })

  it('is no other failure', () => {
    expect(storeLimited(refused(502, '17'))).toBeNull()
    expect(storeLimited(new Error('timeout'))).toBeNull()
    expect(storeLimited(null)).toBeNull()
  })

  it('is read again when the server said, not at the next minute', () => {
    expect(storeRefetchMs(refused(429, '17'))).toBe(17_000)
    expect(storeRefetchMs(refused(502))).toBe(60_000)
    expect(storeRefetchMs(null)).toBe(60_000)
  })

  it('counts down to the next read and never says zero while it waits', () => {
    expect(storeLimitedSeconds(100_000, 83_000)).toBe(17)
    expect(storeLimitedSeconds(100_000, 99_400)).toBe(1)
    expect(storeLimitedSeconds(100_000, 120_000)).toBe(1)
    expect(storeLimitedSeconds(null, 120_000)).toBeNull()
  })
})

describe('the severity filter', () => {
  it('offers every severity the alerts carry after the usual three, and keeps the one chosen', () => {
    expect(severityChoices(undefined, '')).toEqual(['critical', 'warning', 'info'])
    expect(severityChoices(['error', 'info', 'none'], '')).toEqual(['critical', 'warning', 'info', 'error', 'none'])
    expect(severityChoices([], 'page')).toEqual(['critical', 'warning', 'info', 'page'])
  })
})

describe('where a silence of an alert starts', () => {
  it('takes the name, the namespace and the object, never the cluster label', () => {
    expect(silenceStart({ alertname: 'KubePodCrashLooping', namespace: 'shop', pod: 'cart-1', container: 'app', cluster: 'eks-alpha', severity: 'warning' }))
      .toEqual({ alertname: 'KubePodCrashLooping', namespace: 'shop', pod: 'cart-1' })
    expect(silenceStart({ alertname: 'NodeDiskFull', node: 'n1', k8s_cluster: 'eks' }, 'k8s_cluster')).toEqual({ alertname: 'NodeDiskFull', node: 'n1' })
    expect(silenceStart({ alertname: 'Watchdog' })).toEqual({ alertname: 'Watchdog' })
    expect(silenceStart({ alertname: 'X', namespace: 'apps' }, 'namespace')).toEqual({ alertname: 'X' }) // a store whose cluster label is namespace
  })
})

describe('whether the Alerts page asks the inbox', () => {
  const prom = { enabled: false }
  it('waits while only the features placeholder is there', () => {
    expect(inboxState({ prometheus: { enabled: true } }, true)).toBe('wait')
  })

  it('asks with alert investigation on, and when the features could not be read', () => {
    expect(inboxState({ prometheus: prom, ai: { enabled: true }, alertInvestigation: { enabled: true } }, false)).toBe('on')
    expect(inboxState(undefined, false)).toBe('on')
  })

  it('does not ask with alert investigation off, and tells AI off apart (the server reports investigation off then too)', () => {
    expect(inboxState({ prometheus: prom, ai: { enabled: true }, alertInvestigation: { enabled: false } }, false)).toBe('off')
    expect(inboxState({ prometheus: prom }, false)).toBe('off')
    expect(inboxState({ prometheus: prom, ai: { enabled: false }, alertInvestigation: { enabled: false } }, false)).toBe('aiOff')
  })
})

// The silence window listed the alerts of the conditions asked before the last edit, for 400 ms after each, as the
// alerts the conditions on screen would mute. The preview is drawn only while it answers the conditions on screen.
describe('previewAnswers', () => {
  const m = (name: string, value: string, isRegex = false, isEqual = true) => ({ name, value, isRegex, isEqual })
  const asked = [m('alertname', 'KubePodCrashLooping'), m('namespace', 'shop')]

  it('answers the conditions it was asked for', () => {
    expect(previewAnswers(asked, [m('alertname', 'KubePodCrashLooping'), m('namespace', 'shop')])).toBe(true)
    expect(previewAnswers([], [])).toBe(true)
  })

  it('does not answer edited conditions: a value, an operator, a condition more or less', () => {
    expect(previewAnswers(asked, [m('alertname', 'KubePodCrashLooping'), m('namespace', 'billing')])).toBe(false)
    expect(previewAnswers(asked, [m('alertname', 'KubePodCrashLooping'), m('namespace', 'shop', false, false)])).toBe(false)
    expect(previewAnswers(asked, [m('alertname', 'KubePodCrashLooping'), m('namespace', 'shop', true)])).toBe(false)
    expect(previewAnswers(asked, [m('alertname', 'KubePodCrashLooping')])).toBe(false)
    expect(previewAnswers(asked, [...asked, m('severity', 'info')])).toBe(false)
  })
})
