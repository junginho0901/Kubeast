import type { TFunction } from 'i18next'
import type { NodeShellStatus } from '@/utils/nodeShellStatus'

// The terminal lines for the status frames of a debug container's socket (k8s-service pod_debug.go). The reason and
// message are Kubernetes' own words and stay as they are.
export function podDebugStatusLines(s: NodeShellStatus, t: TFunction): string[] {
  const detail = [s.reason, s.message].filter(Boolean).join(' — ')
  const k = (key: string, fallback: string, opts: Record<string, unknown> = {}) =>
    t(`podDebug.status.${key}`, { defaultValue: fallback, ...opts }) as string
  const stays = k('stays', 'The container stays in the pod: Kubernetes cannot remove it.')
  switch (s.status) {
    case 'waiting': {
      if (!detail) return [k('waiting', 'Adding the debug container...')]
      const lines = [k('waitingReason', 'Waiting: {{detail}}', { detail })]
      if (/ImagePull|ErrImage/i.test(s.reason ?? '')) lines.push(stays)
      return lines
    }
    case 'starting':
      return [k('starting', 'The debug container is running. Attaching...')]
    case 'timeout': {
      const lines = [k('timeout', 'The debug container did not start within {{seconds}} s.', { seconds: s.seconds ?? 0 })]
      if (detail) lines.push(k('lastState', 'Last state: {{detail}}', { detail }))
      lines.push(stays)
      return lines
    }
    case 'exited':
      return [k('exited', 'The debug container ended before the shell opened: {{detail}}', { detail }), stays]
    case 'failed':
      return [k('failed', 'Could not add the debug container: {{detail}}', { detail })]
    case 'refused':
      return [t('podDebug.refused', { defaultValue: "The namespace's policy refused the container. Nothing was added." }) as string, detail]
    case 'image-rejected':
      return [k('imageRejected', 'Image not allowed: {{detail}}', { detail })]
    case 'audit-unavailable':
      return s.reason === 'added'
        ? [k('auditUnavailableAdded', 'The audit log is unavailable, so the shell was not opened. The container is already in the pod.'), stays]
        : [k('auditUnavailable', 'The audit log is unavailable, so the debug container was not opened.')]
    default:
      return [[s.status, detail].filter(Boolean).join(': ')]
  }
}

/** Whether the Pod drawer draws anything of debug containers: only where the chart turned podDebug on. */
export function debugDrawn(features: { podDebug?: { enabled?: boolean } } | undefined): boolean {
  return features?.podDebug?.enabled === true
}

/** The user the pod names for a container (its own, else the pod's), as the describe answer gives it; null when it names none. */
export function debugRunsAs(containers: Array<{ name: string; run_as_user?: number }> | undefined, target: string): number | null {
  const user = containers?.find((c) => c.name === target)?.run_as_user
  return typeof user === 'number' && user > 0 ? user : null
}

/** Whether the Debug button shows: the permission and the cluster's answer for this pod, a running pod, a container to target, an image to use. */
export function debugButtonShown(a: { canDebug: boolean; phase?: string; containers: number; images: number }): boolean {
  return a.canDebug && a.phase === 'Running' && a.containers > 0 && a.images > 0
}

/** Whether the section says why there is no button: the person could debug this pod, and the server allows no image (an empty podDebug.images). */
export function debugNoImageNoteShown(a: { canDebug: boolean; phase?: string; containers: number; images: number }): boolean {
  return a.images === 0 && debugButtonShown({ ...a, images: 1 })
}
