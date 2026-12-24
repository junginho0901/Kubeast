// VolumeAttachments 페이지의 helper 함수 및 type
//
// frontend/src/pages/storage/VolumeAttachments.tsx 의 parseAgeSeconds /
// formatAge / statusLabel / statusBadgeTone / errorText / toRawJson +
// SortKey + SummaryCard tuple 타입 추출. cluster-scoped 라 namespace 없음.
// statusLabel: attach/detach error 있으면 Error → attached=true Attached →
// attached=false Detached → null Unknown.

import type { VolumeAttachmentInfo } from '@/services/api'
import type { Tone } from '@/components/ui/badgeTone'

export type SortKey = null | 'name' | 'attacher' | 'pv' | 'node' | 'attached' | 'error' | 'age'
export type SummaryCard = [label: string, value: number | string, boxClass: string, labelClass: string]

export { ageSeconds as parseAgeSeconds, formatAge } from '@/utils/time'

// An error the API server holds with no message is not shown as one: the card, the badge and the floating chat agree.
export function hasAttachmentError(va: VolumeAttachmentInfo): boolean {
  return !!(va.attach_error?.message || va.detach_error?.message)
}

export function statusLabel(va: VolumeAttachmentInfo): 'Attached' | 'Detached' | 'Error' | 'Unknown' {
  if (hasAttachmentError(va)) return 'Error'
  if (va.attached === true) return 'Attached'
  if (va.attached === false) return 'Detached'
  return 'Unknown'
}

export function statusBadgeTone(status: string): Tone {
  const lower = status.toLowerCase()
  if (lower === 'attached') return 'positive'
  if (lower === 'detached') return 'warning'
  if (lower === 'error') return 'critical'
  return 'informative'
}

export function errorText(va: VolumeAttachmentInfo): string {
  const attachMessage = va.attach_error?.message || ''
  const detachMessage = va.detach_error?.message || ''
  if (attachMessage && detachMessage) return `${attachMessage} | ${detachMessage}`
  return attachMessage || detachMessage || '-'
}

export function volumeAttachmentToRawJson(va: VolumeAttachmentInfo): Record<string, unknown> {
  return {
    apiVersion: 'storage.k8s.io/v1',
    kind: 'VolumeAttachment',
    metadata: {
      name: va.name,
      creationTimestamp: va.created_at,
    },
    spec: {
      attacher: va.attacher,
      nodeName: va.node_name,
      source: {
        persistentVolumeName: va.persistent_volume_name,
      },
    },
    status: {
      attached: va.attached,
      attachError: va.attach_error
        ? {
            message: va.attach_error.message,
            time: va.attach_error.time,
          }
        : undefined,
      detachError: va.detach_error
        ? {
            message: va.detach_error.message,
            time: va.detach_error.time,
          }
        : undefined,
    },
  }
}
