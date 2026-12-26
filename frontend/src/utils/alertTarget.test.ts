import { describe, expect, it } from 'vitest'
import { alertResource, silenceStart } from './alertInbox'

// Whose labels are whose: the collector's (or the exporter's) own against the object's. Where that cannot be told,
// nothing is opened, and a silence still asks only labels the alert carries.
const KSM = { job: 'kube-state-metrics', endpoint: 'http', instance: '10.0.1.5:8080', service: 'kps-kube-state-metrics', container: 'kube-state-metrics', pod: 'kps-kube-state-metrics-6d8f9c7b5-abcde' }
const EXPORTER = { job: 'node-exporter', endpoint: 'http-metrics', instance: '10.0.0.7:9100', service: 'kps-prometheus-node-exporter', container: 'node-exporter', pod: 'kps-prometheus-node-exporter-x7k2p' }
// honorLabels false: the scrape keeps its own namespace, pod, service and container and moves the series' ones
const MOVED = { ...KSM, namespace: 'monitoring', exported_namespace: 'shop' }
const NGINX = { job: 'ingress-nginx', instance: '10.0.1.9:10254', namespace: 'ingress-nginx', pod: 'ingress-nginx-controller-7d9f8b6c5-xk2lp', service: 'ingress-nginx-metrics', container: 'controller', exported_namespace: 'shop' }

type Target = { kind: string; name: string; namespace?: string } | null
type Case = [string, Record<string, string>, Target, Record<string, string>]
const ksmAt = { namespace: 'shop', pod: KSM.pod }
const CASES: Case[] = [
  ['moved: a Deployment', { ...MOVED, deployment: 'web' }, { kind: 'Deployment', namespace: 'shop', name: 'web' },
    { namespace: 'monitoring', exported_namespace: 'shop', deployment: 'web' }],
  ['moved: a Pod', { ...MOVED, exported_pod: 'cart-1', exported_container: 'app', uid: '6f1c' }, { kind: 'Pod', namespace: 'shop', name: 'cart-1' },
    { namespace: 'monitoring', exported_namespace: 'shop', exported_pod: 'cart-1' }],
  ['moved: an Ingress of ingress-nginx', { ...NGINX, ingress: 'web' }, { kind: 'Ingress', namespace: 'shop', name: 'web' },
    { namespace: 'ingress-nginx', exported_namespace: 'shop', ingress: 'web' }],
  ['moved: a rule that keeps only the exported namespace', { exported_namespace: 'shop', deployment: 'web' }, { kind: 'Deployment', namespace: 'shop', name: 'web' },
    { exported_namespace: 'shop', deployment: 'web' }],
  ['moved: nothing names the object, the exporter Pod stays asked', { ...MOVED }, null,
    { namespace: 'monitoring', exported_namespace: 'shop', pod: KSM.pod }],
  ['moved: a Node the relabel also names', { ...KSM, namespace: 'monitoring', node: 'collectors-node', exported_node: 'n1' }, { kind: 'Node', name: 'n1' },
    { namespace: 'monitoring', pod: KSM.pod, node: 'collectors-node', exported_node: 'n1' }],
  ['a Pod moved without its namespace', { namespace: 'monitoring', pod: KSM.pod, exported_pod: 'cart-1' }, null,
    { namespace: 'monitoring', pod: KSM.pod, exported_pod: 'cart-1' }],
  ['a ConfigMap', { ...KSM, namespace: 'shop', configmap: 'app' }, { kind: 'ConfigMap', namespace: 'shop', name: 'app' },
    { namespace: 'shop', configmap: 'app' }],
  ['a ConfigMap on a relabelled collector', { ...KSM, namespace: 'shop', configmap: 'app', node: 'collectors-node' }, { kind: 'ConfigMap', namespace: 'shop', name: 'app' },
    { namespace: 'shop', configmap: 'app' }],
  ['a Service', { ...KSM, namespace: 'shop', service: 'cart', type: 'ClusterIP' }, { kind: 'Service', namespace: 'shop', name: 'cart' },
    { namespace: 'shop', service: 'cart' }],
  ['a Service on a relabelled collector', { ...KSM, namespace: 'shop', service: 'cart', node: 'collectors-node' }, { kind: 'Service', namespace: 'shop', name: 'cart' },
    { namespace: 'shop', service: 'cart' }],
  ['a Namespace', { ...KSM, namespace: 'shop', phase: 'Terminating' }, null, ksmAt],
  ['a Namespace on a relabelled collector', { ...KSM, namespace: 'shop', phase: 'Terminating', node: 'collectors-node' }, null,
    { ...ksmAt, node: 'collectors-node' }],
  ['a Secret on a relabelled collector', { ...KSM, namespace: 'shop', secret: 'tls', node: 'collectors-node' }, null,
    { ...ksmAt, node: 'collectors-node' }],
  ['a node-exporter series without a node label', { ...EXPORTER, namespace: 'monitoring', device: '/dev/nvme0n1p1' }, null,
    { namespace: 'monitoring', pod: EXPORTER.pod }],
  ['the collector Pod an aggregated rule names beside its Node', { namespace: 'monitoring', pod: KSM.pod, node: 'n1' },
    { kind: 'Pod', namespace: 'monitoring', name: KSM.pod }, { namespace: 'monitoring', pod: KSM.pod }],
  ['the collector Pod an aggregated rule names beside its workload', { namespace: 'monitoring', pod: KSM.pod, workload: 'kps-kube-state-metrics' },
    { kind: 'Pod', namespace: 'monitoring', name: KSM.pod }, { namespace: 'monitoring', pod: KSM.pod, workload: 'kps-kube-state-metrics' }],
]

describe('whose labels name the object', () => {
  it.each(CASES)('%s', (_, labels, target, conditions) => {
    const all = { alertname: 'A', ...labels }
    expect(alertResource(all)).toEqual(target)
    const start = silenceStart(all)
    expect(start).toEqual({ alertname: 'A', ...conditions })
    // Alertmanager matches the labels the alert carries
    for (const [k, v] of Object.entries(start)) expect((all as Record<string, string>)[k]).toBe(v)
  })
})
