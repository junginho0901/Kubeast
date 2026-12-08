// A cluster's log store Service as Edit cluster takes it: namespace/[https:]service:port[/path], the form the server
// checks (services/pkg/cluster ParseLogSearchService). It is read through the cluster's API server, which sends no
// Authorization header on, and a URL comes before it, so the dialog asks for one of the two and no credentials with it.
export const LOG_STORE_SERVICE_RE = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?\/(https:)?[a-z0-9]([-a-z0-9]*[a-z0-9])?:[0-9]{1,5}(\/[A-Za-z0-9._~-]+)*$/

export type LogStoreKind = '' | 'loki' | 'victorialogs'

// A stored log_search_url or log_search_service may begin with the exact lowercase prefix "loki+" or "victorialogs+"
// (services/pkg/cluster SplitLogStoreKind); the dialog shows the rest and a kind select, and puts the prefix back on save.
export function splitLogStoreKind(v: string): { kind: LogStoreKind; rest: string } {
  for (const kind of ['loki', 'victorialogs'] as const) {
    if (v.startsWith(kind + '+')) return { kind, rest: v.slice(kind.length + 1) }
  }
  return { kind: '', rest: v }
}

export function joinLogStoreKind(kind: LogStoreKind, rest: string): string {
  return kind === '' || rest === '' ? rest : `${kind}+${rest}`
}

// What the dialog's fields start as: the kind of the stored URL (else of the stored Service) and both without it.
export function initialLogStore(url: string, service: string): { kind: LogStoreKind; url: string; service: string } {
  const u = splitLogStoreKind(url)
  const s = splitLogStoreKind(service)
  return { kind: u.kind || s.kind, url: u.rest, service: s.rest }
}

// The fields the PATCH carries: each stored value that the form's kind and text no longer give back.
export function logStorePatch(
  stored: { url: string; service: string },
  form: { kind: LogStoreKind; url: string; service: string },
): { log_search_url?: string; log_search_service?: string } {
  const initial = initialLogStore(stored.url, stored.service)
  const su = splitLogStoreKind(stored.url)
  const ss = splitLogStoreKind(stored.service)
  const kindTouched = form.kind !== initial.kind
  // A field whose text and kind the person left alone stays as stored, whatever kind its own prefix has.
  const kindFor = (own: LogStoreKind) => (kindTouched || own === '' ? form.kind : own)
  const out: { log_search_url?: string; log_search_service?: string } = {}
  const urlText = form.url.trim()
  const serviceText = form.service.trim()
  if (kindTouched || urlText !== su.rest) {
    const url = joinLogStoreKind(kindFor(su.kind), urlText)
    if (url !== stored.url) out.log_search_url = url
  }
  if (kindTouched || serviceText !== ss.rest) {
    const service = joinLogStoreKind(kindFor(ss.kind), serviceText)
    if (service !== stored.service) out.log_search_service = service
  }
  return out
}

// The kind the cluster's log store will be: the one picked, else the deployment's (features.logSearch.defaultBackend).
export function effectiveLogStoreKind(kind: LogStoreKind, defaultBackend?: 'victorialogs'): 'loki' | 'victorialogs' {
  return kind || defaultBackend || 'loki'
}

export type LogStoreServiceProblem = 'invalid' | 'withUrl' | 'withAuth' | null

export function logStoreServiceProblem(service: string, url: string, authType: string): LogStoreServiceProblem {
  const s = service.trim()
  if (s === '') return null
  if (!LOG_STORE_SERVICE_RE.test(s)) return 'invalid'
  if (url.trim() !== '') return 'withUrl'
  if (authType === 'bearer' || authType === 'basic') return 'withAuth'
  return null
}
