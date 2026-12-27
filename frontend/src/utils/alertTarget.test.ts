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
  ['a Service, as kube-state-metrics writes it', { ...KSM, namespace: 'shop', service: 'cart', uid: '9a1b', type: 'LoadBalancer' }, { kind: 'Service', namespace: 'shop', name: 'cart' },
    { ...ksmAt, service: 'cart' }],
  ['a Service on a relabelled collector', { ...KSM, namespace: 'shop', service: 'cart', uid: '9a1b', node: 'collectors-node' }, { kind: 'Service', namespace: 'shop', name: 'cart' },
    { ...ksmAt, service: 'cart' }],
  ['a Node where the collector\'s Service goes by another name', { ...KSM, service: 'ksm-metrics', namespace: 'monitoring', node: 'n1', condition: 'Ready' }, { kind: 'Node', name: 'n1' },
    { namespace: 'monitoring', pod: KSM.pod, node: 'n1' }],
  ['a Namespace where the collector\'s Service goes by another name', { ...KSM, service: 'ksm-metrics', namespace: 'shop', phase: 'Terminating' }, null, ksmAt],
  // kube-prometheus' CPU recording rule keeps `container` and `node`, and no label of the scrape
  ['the collector Pod a recording rule names with its container and Node', { namespace: 'monitoring', pod: KSM.pod, node: 'n1', container: 'kube-state-metrics' },
    { kind: 'Pod', namespace: 'monitoring', name: KSM.pod }, { namespace: 'monitoring', pod: KSM.pod, node: 'n1' }],
  // kube-prometheus' CPUThrottlingHigh leaves `job` and `node` out
  ['the node-exporter container throttled', { container: 'node-exporter', pod: EXPORTER.pod, namespace: 'monitoring', instance: '10.0.0.7:10250', service: 'kps-kubelet' },
    { kind: 'Pod', namespace: 'monitoring', name: EXPORTER.pod }, { namespace: 'monitoring', pod: EXPORTER.pod }],
  ['the kube-state-metrics container throttled, cAdvisor under another job', { job: 'integrations/kubernetes/cadvisor', container: 'kube-state-metrics', pod: KSM.pod, namespace: 'monitoring', instance: '10.0.0.7:10250' },
    { kind: 'Pod', namespace: 'monitoring', name: KSM.pod }, { namespace: 'monitoring', pod: KSM.pod }],
  // the scrape moved the object's labels and a `node` relabel names the collector's Node
  ['moved: cert-manager on a relabelled target', { job: 'cert-manager', instance: '10.0.1.7:9402', namespace: 'cert-manager', exported_namespace: 'shop', pod: 'cert-manager-7d9f8b6c5-xk2lp', service: 'cert-manager', container: 'cert-manager-controller', node: 'collectors-node', name: 'web-tls' }, null,
    { namespace: 'cert-manager', exported_namespace: 'shop', pod: 'cert-manager-7d9f8b6c5-xk2lp' }],
  ['moved: a Namespace on a relabelled collector', { ...MOVED, node: 'collectors-node', phase: 'Terminating' }, null,
    { namespace: 'monitoring', exported_namespace: 'shop', pod: KSM.pod }],
  ['moved: a Pod of the kubelet, whose target adds no pod', { job: 'kubelet', instance: '10.0.0.7:10250', namespace: 'kube-system', exported_namespace: 'shop', pod: 'cart-1', node: 'n1' }, { kind: 'Pod', namespace: 'shop', name: 'cart-1' },
    { namespace: 'kube-system', exported_namespace: 'shop', pod: 'cart-1' }],
  ['moved: a Service', { ...MOVED, exported_service: 'cart', uid: '9a1b' }, { kind: 'Service', namespace: 'shop', name: 'cart' },
    { namespace: 'monitoring', exported_namespace: 'shop', exported_service: 'cart' }],
  ['a Namespace', { ...KSM, namespace: 'shop', phase: 'Terminating' }, null, ksmAt],
  ['a Namespace on a relabelled collector', { ...KSM, namespace: 'shop', phase: 'Terminating', node: 'collectors-node' }, null,
    { ...ksmAt, node: 'collectors-node' }],
  ['a Secret on a relabelled collector', { ...KSM, namespace: 'shop', secret: 'tls', node: 'collectors-node' }, null,
    { ...ksmAt, node: 'collectors-node' }],
  ['the same labels as the scrape writes them', { ...KSM, namespace: 'monitoring', node: 'n1' }, { kind: 'Node', name: 'n1' },
    { namespace: 'monitoring', pod: KSM.pod, node: 'n1' }],
  ['a node-exporter series without a node label', { ...EXPORTER, namespace: 'monitoring', device: '/dev/nvme0n1p1' }, null,
    { namespace: 'monitoring', pod: EXPORTER.pod }],
  ['the collector Pod an aggregated rule names beside its Node', { namespace: 'monitoring', pod: KSM.pod, node: 'n1' },
    { kind: 'Pod', namespace: 'monitoring', name: KSM.pod }, { namespace: 'monitoring', pod: KSM.pod, node: 'n1' }],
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
