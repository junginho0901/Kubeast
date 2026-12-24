// PersistentVolumes 페이지의 helper 함수 및 type
//
// frontend/src/pages/storage/PersistentVolumes.tsx 의 parseAgeSeconds /
// formatAge / parseQuantityToBytes / claimToText / statusBadgeTone /
// pvToRawJson + SortKey 타입 추출. PV 는 cluster-scoped. parseQuantityToBytes
// 는 PVCs 와 동일 (Ki/Mi/Gi/Ti/Pi/Ei + K/M/G/T/P/E 단위 환산).

import type { PVInfo } from '@/services/api'
import type { Tone } from '@/components/ui/badgeTone'

export type SortKey =
  | null
  | 'name'
  | 'status'
  | 'storageClass'
  | 'capacity'
  | 'accessModes'
  | 'reclaimPolicy'
  | 'claim'
  | 'volumeMode'
  | 'source'
  | 'reason'
  | 'age'

export { ageSeconds as parseAgeSeconds, formatAge } from '@/utils/time'

export function parseQuantityToBytes(value?: string | null): number | null {
  if (!value) return null
  const s = String(value).trim()
  if (!s) return null
  const m = s.match(/^([0-9]+(?:\.[0-9]+)?)([a-zA-Z]+)?$/)
  if (!m) return null

  const num = Number(m[1])
  if (Number.isNaN(num)) return null
  const unit = (m[2] || '').trim()

  const bin: Record<string, number> = {
    Ki: 1024 ** 1,
    Mi: 1024 ** 2,
    Gi: 1024 ** 3,
    Ti: 1024 ** 4,
    Pi: 1024 ** 5,
    Ei: 1024 ** 6,
  }
  const dec: Record<string, number> = {
    K: 1000 ** 1,
    M: 1000 ** 2,
    G: 1000 ** 3,
    T: 1000 ** 4,
    P: 1000 ** 5,
    E: 1000 ** 6,
  }

  if (!unit) return num
  if (bin[unit] !== undefined) return num * bin[unit]
  if (dec[unit] !== undefined) return num * dec[unit]
  return null
}

export function claimToText(claimRef?: { namespace?: string; name?: string } | null): string {
  if (!claimRef?.name) return '-'
  return claimRef.namespace ? `${claimRef.namespace}/${claimRef.name}` : claimRef.name
}

export function statusBadgeTone(status?: string | null): Tone {
  const lower = String(status || '').toLowerCase()
  if (lower === 'bound' || lower === 'available') return 'positive'
  if (lower === 'released' || lower === 'pending') return 'warning'
  if (lower === 'failed') return 'critical'
  return 'informative'
}

export function pvToRawJson(pv: PVInfo): Record<string, unknown> {
  const claimRef = pv.claim_ref?.name
    ? {
        namespace: pv.claim_ref.namespace,
        name: pv.claim_ref.name,
      }
    : undefined

  return {
    apiVersion: 'v1',
    kind: 'PersistentVolume',
    metadata: {
      name: pv.name,
      creationTimestamp: pv.created_at,
    },
    spec: {
      capacity: { storage: pv.capacity },
      accessModes: pv.access_modes || [],
      storageClassName: pv.storage_class,
      persistentVolumeReclaimPolicy: pv.reclaim_policy,
      volumeMode: pv.volume_mode,
      claimRef,
      csi: pv.driver
        ? {
            driver: pv.driver,
            volumeHandle: pv.volume_handle,
          }
        : undefined,
    },
    status: {
      phase: pv.status,
      ...(pv.reason ? { reason: pv.reason } : {}),
      ...(pv.message ? { message: pv.message } : {}),
    },
  }
}
