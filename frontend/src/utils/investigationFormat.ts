import { formatTime } from './time'
import type { Tone } from '@/components/ui/badgeTone'

// Shared by Admin → Investigations, the report window and the Alerts inbox.

export const investigationTone: Record<string, Tone> = {
  queued: 'neutral',
  running: 'informative',
  done: 'positive',
  failed: 'critical',
  skipped: 'warning',
}

export const severityClass: Record<string, string> = {
  critical: 'text-fg-critical-contrast',
  warning: 'text-fg-warning-contrast',
}

export function duration(ms: number | null): string {
  if (ms === null || ms === undefined) return '-'
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
}

type Tr = (key: string, fallback: string, opts?: Record<string, unknown>) => string

export interface SkipReason {
  skip_reason?: string
  skip_reason_key?: string
  skip_reason_args?: Record<string, string | number>
}

// Why an investigation was skipped, in the reader's language: the label ("Skipped by the investigation limit") and
// the sentence with the server's numbers. A reason without a catalog key (written another way) shows as the server
// wrote it, under the old "Skipped: …" label.
export function skipReason(r: SkipReason, tr: Tr): { label: string; why: string; text: string } {
  const raw = r.skip_reason ?? ''
  if (!r.skip_reason_key) {
    const text = tr('investigations.skipReason', 'Skipped: {{reason}}', { reason: raw })
    return { label: text, why: '', text }
  }
  const args: Record<string, unknown> = { ...(r.skip_reason_args ?? {}) }
  for (const k of ['at', 'until']) if (typeof args[k] === 'string') args[k] = formatTime(args[k] as string)
  const label = tr(`investigations.skip.${r.skip_reason_key}`, tr('investigations.status.skipped', 'Skipped'))
  const why = tr(`investigations.skipWhy.${r.skip_reason_key}`, raw, args)
  return { label, why, text: `${label} — ${why}` }
}
