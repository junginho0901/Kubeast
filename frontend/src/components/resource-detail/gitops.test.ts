import { describe, expect, it } from 'vitest'

import { argoAppUrl, detectArgoApp, type ArgoConfig } from './gitops'

const cfg: ArgoConfig = { enabled: true, mode: 'warn', url: 'https://argocd.example.com', trackingAnnotation: 'argocd.argoproj.io/tracking-id', instanceLabel: '' }
const web = { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'web', namespace: 'service-alpha', annotations: { 'argocd.argoproj.io/tracking-id': 'alpha-shop:apps/Deployment:service-alpha/web' } } }

describe('detectArgoApp', () => {
  it('reads a self-referencing tracking annotation', () => {
    expect(detectArgoApp(web, 'Deployment', cfg)).toEqual({ app: 'alpha-shop', method: 'annotation' })
    const cm = { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'cm', namespace: 'default', annotations: { 'argocd.argoproj.io/tracking-id': 'app:/ConfigMap:default/cm' } } }
    expect(detectArgoApp(cm, 'ConfigMap', cfg)).toEqual({ app: 'app', method: 'annotation' })
  })
  it('ignores an annotation that names another object', () => {
    const pod = { apiVersion: 'v1', kind: 'Pod', metadata: { name: 'web-abc', namespace: 'service-alpha', annotations: web.metadata.annotations } }
    expect(detectArgoApp(pod, 'Pod', cfg)).toBeNull()
  })
  const approve = 'cert-manager-controller-approve:cert-manager-io'
  it.each([
    ['cluster-scoped, marked with the destination namespace', 'storage.k8s.io/v1', 'StorageClass', '', 'gp3', 'infra:storage.k8s.io/StorageClass:argocd/gp3', true],
    ['cluster-scoped, a colon in the name', 'rbac.authorization.k8s.io/v1', 'ClusterRole', '', approve, `infra:rbac.authorization.k8s.io/ClusterRole:cert-manager/${approve}`, true],
    ['namespaced, a colon in the name', 'rbac.authorization.k8s.io/v1', 'Role', 'kube-system', 'cert-manager:leaderelection', 'infra:rbac.authorization.k8s.io/Role:kube-system/cert-manager:leaderelection', true],
    ['cluster-scoped, no destination namespace', 'rbac.authorization.k8s.io/v1', 'ClusterRole', '', 'viewer', 'infra:rbac.authorization.k8s.io/ClusterRole:/viewer', true],
    ['namespaced, another namespace', 'v1', 'ConfigMap', 'b', 'cm', 'x:/ConfigMap:a/cm', false],
    ['namespaced, no namespace in the mark', 'v1', 'ConfigMap', 'b', 'cm', 'x:/ConfigMap:/cm', false],
    ['namespaced, more after the name', 'v1', 'ConfigMap', 'b', 'cm', 'x:/ConfigMap:b/cm:more', false],
    ['cluster-scoped, another name', 'storage.k8s.io/v1', 'StorageClass', '', 'gp2', 'infra:storage.k8s.io/StorageClass:argocd/gp3', false],
    ['cluster-scoped, another kind', 'rbac.authorization.k8s.io/v1', 'ClusterRole', '', 'gp3', 'infra:storage.k8s.io/StorageClass:argocd/gp3', false],
  ])('reads the tracking id: %s', (_, apiVersion, kind, namespace, name, id, managed) => {
    const metadata = { name, namespace: namespace || undefined, annotations: { 'argocd.argoproj.io/tracking-id': id } }
    expect(detectArgoApp({ apiVersion, kind, metadata }, kind, cfg)).toEqual(managed ? { app: id.split(':')[0], method: 'annotation' } : null)
  })
  it('uses the instance label only when configured', () => {
    const labelled = { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'n', namespace: 'ns', labels: { 'app.kubernetes.io/instance': 'my-app' } } }
    expect(detectArgoApp(labelled, 'Deployment', cfg)).toBeNull()
    expect(detectArgoApp(labelled, 'Deployment', { ...cfg, instanceLabel: 'app.kubernetes.io/instance' })).toEqual({ app: 'my-app', method: 'label' })
  })
  it('is off when the feature is off or the object is missing', () => {
    expect(detectArgoApp(web, 'Deployment', { ...cfg, enabled: false })).toBeNull()
    expect(detectArgoApp(web, 'Deployment', undefined)).toBeNull()
    expect(detectArgoApp(null, 'Deployment', cfg)).toBeNull()
  })
  it('links to the application page when the UI url is set', () => {
    expect(argoAppUrl(cfg, 'alpha-shop')).toBe('https://argocd.example.com/applications/alpha-shop')
    expect(argoAppUrl({ ...cfg, url: '' }, 'x')).toBeNull()
  })
})
