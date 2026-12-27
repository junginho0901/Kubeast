import { useState } from 'react'
import type { ClusterMeta, ClusterPatch } from '@/services/api/clusters'
import { urlProblem } from '@/utils/urlField'
import { authWouldMove } from '@/utils/storeAddress'
import { LOG_STORE_SERVICE_RE } from './logStoreService'

export type TraceStoreKind = '' | 'tempo' | 'jaeger' | 'victoriatraces'
export type TraceStoreAuthType = 'keep' | 'none' | 'bearer' | 'basic'

// A stored trace_store_url or trace_store_service always begins with the exact lowercase prefix "tempo+", "jaeger+" or
// "victoriatraces+" (services/pkg/cluster SplitTraceStoreKind); the dialog shows the rest and a kind select, and puts the
// prefix back on save.
export function splitTraceStoreKind(v: string): { kind: TraceStoreKind; rest: string } {
  for (const kind of ['tempo', 'jaeger', 'victoriatraces'] as const) {
    if (v.startsWith(kind + '+')) return { kind, rest: v.slice(kind.length + 1) }
  }
  return { kind: '', rest: v }
}

export function joinTraceStoreKind(kind: TraceStoreKind, rest: string): string {
  return kind === '' || rest === '' ? rest : `${kind}+${rest}`
}

// What the fields start as: the kind of the stored URL (else of the stored Service) and both without it.
export function initialTraceStore(url: string, service: string): { kind: TraceStoreKind; url: string; service: string } {
  const u = splitTraceStoreKind(url)
  const s = splitTraceStoreKind(service)
  return { kind: u.kind || s.kind, url: u.rest, service: s.rest }
}

// The fields the PATCH carries: each stored value that the form's kind and text no longer give back.
export function traceStorePatch(
  stored: { url: string; service: string },
  form: { kind: TraceStoreKind; url: string; service: string },
): { trace_store_url?: string; trace_store_service?: string } {
  const url = joinTraceStoreKind(form.kind, form.url.trim())
  const service = joinTraceStoreKind(form.kind, form.service.trim())
  const out: { trace_store_url?: string; trace_store_service?: string } = {}
  if (url !== stored.url) out.trace_store_url = url
  if (service !== stored.service) out.trace_store_service = service
  return out
}

export type TraceStoreProblem = 'kind' | 'serviceInvalid' | 'withUrl' | 'withAuth' | 'tenantJaeger' | 'tenantVt' | 'value' | null

const VT_TENANT_RE = /^[0-9]{1,10}(:[0-9]{1,10})?$/
const UINT32_MAX = 4294967295

// What keeps the cluster's own trace store from being saved; null when it can be (or when none is named).
export function traceStoreProblem(f: {
  kind: TraceStoreKind
  url: string
  service: string
  authType: string
  tenant: string
  value: string
}): TraceStoreProblem {
  const url = f.url.trim()
  const service = f.service.trim()
  if (url === '' && service === '') return null
  if (f.kind === '') return 'kind'
  if (service !== '' && !LOG_STORE_SERVICE_RE.test(service)) return 'serviceInvalid'
  if (service !== '' && url !== '') return 'withUrl'
  if (service !== '' && (f.authType === 'bearer' || f.authType === 'basic')) return 'withAuth'
  const tenant = f.tenant.trim()
  if (tenant !== '' && f.kind === 'jaeger') return 'tenantJaeger'
  if (tenant !== '' && f.kind === 'victoriatraces') {
    if (!VT_TENANT_RE.test(tenant) || tenant.split(':').some((p) => Number(p) > UINT32_MAX)) return 'tenantVt'
  }
  if (f.value.trim() === '') return 'value'
  return null
}

// The state of the "Trace store" fields of Edit cluster, and what it adds to the PATCH (nothing while untouched).
export function useTraceStoreForm(cluster: ClusterMeta) {
  const initial = initialTraceStore(cluster.trace_store_url ?? '', cluster.trace_store_service ?? '')
  const [kind, setKind] = useState<TraceStoreKind>(initial.kind)
  const [url, setUrl] = useState(initial.url)
  const [service, setService] = useState(initial.service)
  const [tenant, setTenant] = useState(cluster.trace_store_tenant ?? '')
  const [value, setValue] = useState(cluster.trace_store_cluster_value ?? '')
  const [authType, setAuthType] = useState<TraceStoreAuthType>(cluster.trace_store_auth ? 'keep' : 'none')
  const [token, setToken] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')

  const patch: ClusterPatch = traceStorePatch(
    { url: cluster.trace_store_url ?? '', service: cluster.trace_store_service ?? '' },
    { kind, url, service },
  )
  if (tenant.trim() !== (cluster.trace_store_tenant ?? '')) patch.trace_store_tenant = tenant.trim()
  if (value.trim() !== (cluster.trace_store_cluster_value ?? '')) patch.trace_store_cluster_value = value.trim()
  if (authType === 'none' && cluster.trace_store_auth) patch.trace_store_auth = { type: 'none' }
  if (authType === 'bearer') patch.trace_store_auth = { type: 'bearer', token: token.trim() }
  if (authType === 'basic') patch.trace_store_auth = { type: 'basic', username, password }
  if (authType === 'bearer' || authType === 'basic') patch.trace_store_url_seen = cluster.trace_store_url ?? ''

  const authComplete = authType === 'bearer' ? token.trim() !== '' : authType === 'basic' ? username !== '' && password !== '' : true
  const problem = traceStoreProblem({ kind, url, service, authType, tenant, value })
  const dirty = Object.keys(patch).length > 0
  const authMoved = authType === 'keep' && authWouldMove(cluster.trace_store_url ?? '', url, !!cluster.trace_store_auth)
  return {
    kind, setKind, url, setUrl, service, setService, tenant, setTenant, value, setValue,
    authType, setAuthType, token, setToken, username, setUsername, password, setPassword,
    stored: { auth: cluster.trace_store_auth === true }, authMoved,
    problem, patch, dirty, valid: problem === null && authComplete && !authMoved && !urlProblem(url, { noQuery: true }),
  }
}

export type TraceStoreForm = ReturnType<typeof useTraceStoreForm>
