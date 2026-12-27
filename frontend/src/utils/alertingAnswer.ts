// What the alerting screens (rules and receivers) share: labels as text, and what a refused write says.

export const labelText = (labels: Record<string, string>): string => Object.keys(labels).sort().map((k) => `${k}=${labels[k]}`).join('\n')

export function labelMap(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const at = line.indexOf('=')
    out[(at < 0 ? line : line.slice(0, at)).trim()] = at < 0 ? '' : line.slice(at + 1).trim()
  }
  return out
}

export interface Refused {
  // 'unknown': no answer says whether the write was made
  kind: 'stale' | 'exists' | 'duplicate' | 'blocked' | 'unknown' | 'invalid' | 'other'
  reason: string
  detail: string
  problems: { field: string; code: string; detail: string }[]
}

const BLOCKED = ['unsupported_fields', 'not_managed', 'gitops_managed', 'write_target', 'no_prometheusrule_crd']

/** What a refused check, save or delete says. A 409 with no reason is the Argo CD guard's. */
export function refusal(error: unknown): Refused {
  const e = error as { response?: { status?: number; data?: { detail?: unknown; reason?: unknown; problems?: unknown } }; message?: string }
  const status = e.response?.status
  const data = e.response?.data
  const reason = typeof data?.reason === 'string' ? data.reason : ''
  const detail = (typeof data?.detail === 'string' ? data.detail : e.message ?? '').slice(0, 300)
  const problems = Array.isArray(data?.problems) ? (data.problems as Refused['problems']) : []
  // a 5xx with no sentence of the server's is a proxy's: the write may have been made
  const kind: Refused['kind'] = !status || status === 504 || (status >= 500 && typeof data?.detail !== 'string') ? 'unknown'
    : reason === 'conflict' ? 'stale'
    : reason === 'exists' ? 'exists'
    : reason === 'duplicate_alertname' ? 'duplicate'
    : BLOCKED.includes(reason) || (status === 409 && !reason) ? 'blocked'
    : problems.length ? 'invalid'
    : 'other'
  return { kind, reason, detail, problems }
}
