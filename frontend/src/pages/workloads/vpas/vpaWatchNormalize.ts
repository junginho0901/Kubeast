// VPA watch event 정규화 + 적용 helper
//
// frontend/src/pages/workloads/VPAs.tsx 의 normalizeWatchVPAObject +
// applyVPAWatchEvent 추출. raw k8s VPA object 를 API list 형태 (VPAInfo) 로
// 정규화하고, watch event (ADDED/MODIFIED/DELETED) 를 cache 배열에 머지.

import type { VPAInfo } from '@/services/api'

export function normalizeWatchVPAObject(obj: any): VPAInfo {
  if (typeof obj?.name === 'string' && typeof obj?.namespace === 'string' && 'update_mode' in obj) {
    return obj as VPAInfo
  }
  const metadata = obj?.metadata ?? {}
  const spec = obj?.spec ?? {}
  const status = obj?.status ?? {}
  const targetRef = spec?.targetRef ?? {}
  const updatePolicy = spec?.updatePolicy ?? {}

  let cpuTarget = ''
  let memoryTarget = ''
  let provided = ''

  // the RecommendationProvided condition, as the CRD's printer column reads it (not the first condition)
  const recommendationProvided = Array.isArray(status?.conditions)
    ? status.conditions.find((c: any) => c?.type === 'RecommendationProvided')
    : undefined
  if (recommendationProvided?.status) provided = String(recommendationProvided.status)
  const recs = status?.recommendation?.containerRecommendations
  if (Array.isArray(recs) && recs.length > 0) {
    // as the server's row: one container's target bare, several each named
    const targets = (resource: 'cpu' | 'memory') => recs
      .filter((r: any) => r?.target?.[resource])
      .map((r: any) => (recs.length > 1 ? `${r.containerName} ${r.target[resource]}` : String(r.target[resource])))
      .join(', ')
    cpuTarget = targets('cpu')
    memoryTarget = targets('memory')
  }

  return {
    name: metadata?.name ?? obj?.name ?? '',
    namespace: metadata?.namespace ?? obj?.namespace ?? '',
    target_ref: `${targetRef?.kind ?? ''}/${targetRef?.name ?? ''}`,
    target_ref_kind: targetRef?.kind ?? '',
    target_ref_name: targetRef?.name ?? '',
    update_mode: updatePolicy?.updateMode ?? '',
    cpu_target: cpuTarget,
    memory_target: memoryTarget,
    provided,
    labels: metadata?.labels ?? obj?.labels,
    created_at: metadata?.creationTimestamp ?? obj?.created_at ?? '',
    min_replicas: updatePolicy?.minReplicas ?? null,
    evict_after_oom_seconds: updatePolicy?.evictAfterOOMSeconds ?? null,
    startup_boost: spec?.startupBoost ?? null,
  }
}

export function applyVPAWatchEvent(
  prev: VPAInfo[] | undefined,
  event: { type?: string; object?: any },
): VPAInfo[] {
  const items = Array.isArray(prev) ? [...prev] : []
  const obj = event?.object
  if (!obj) return items

  const normalized = normalizeWatchVPAObject(obj)
  const name = normalized?.name
  const namespace = normalized?.namespace
  if (!name || !namespace) return items

  const key = `${namespace}/${name}`
  const index = items.findIndex((item) => `${item.namespace}/${item.name}` === key)

  if (event.type === 'DELETED') {
    if (index >= 0) items.splice(index, 1)
    return items
  }

  // the server sends the whole row (internal/vpa), so it replaces: a value that went empty shows empty
  if (index >= 0) items[index] = normalized
  else items.push(normalized)

  return items
}
