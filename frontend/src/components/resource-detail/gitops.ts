import type { ClusterFeatures } from '@/services/api'

// The Argo CD Application that manages an object, read from the marks Argo CD
// leaves on it — the same rule k8s-service applies before a write: the
// tracking annotation ("app:group/Kind:namespace/name") counts only when it
// names this very object; the instance label only when the chart names one.
export interface ArgoManaged {
  app: string
  method: 'annotation' | 'label'
}

export type ArgoConfig = NonNullable<ClusterFeatures['gitops']>['argocd']

export function detectArgoApp(rawJson: Record<string, unknown> | null | undefined, kind: string, cfg: ArgoConfig | undefined): ArgoManaged | null {
  if (!cfg?.enabled || !rawJson) return null
  const meta = (rawJson.metadata ?? {}) as Record<string, unknown>
  const annotations = (meta.annotations ?? {}) as Record<string, string>
  const labels = (meta.labels ?? {}) as Record<string, string>
  const apiVersion = String(rawJson.apiVersion ?? '')
  const group = apiVersion.includes('/') ? apiVersion.split('/')[0] : ''
  const name = String(meta.name ?? '')
  const namespace = String(meta.namespace ?? '')

  const id = annotations[cfg.trackingAnnotation]
  if (id) {
    // cut at the first two ":" and the first "/" after them (an object's name may hold ":")
    const m = /^([^:]+):([^:]*):([^/]*)\/(.+)$/.exec(id)
    if (m && m[2] === `${group}/${kind}` && (!namespace || m[3] === namespace) && m[4] === name) {
      return { app: m[1], method: 'annotation' }
    }
  }
  if (cfg.instanceLabel && labels[cfg.instanceLabel]) {
    return { app: labels[cfg.instanceLabel], method: 'label' }
  }
  return null
}

export function argoAppUrl(cfg: ArgoConfig | undefined, app: string): string | null {
  return cfg?.url ? `${cfg.url}/applications/${encodeURIComponent(app)}` : null
}
