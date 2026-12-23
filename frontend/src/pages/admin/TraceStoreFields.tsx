import { useTranslation } from 'react-i18next'
import CustomDropdown from '@/components/CustomDropdown'
import { UrlFieldProblem } from '@/components/UrlFieldProblem'
import { urlProblem } from '@/utils/urlField'
import type { TraceStoreForm, TraceStoreKind } from './traceStoreService'

const inputClass = 'mt-1 w-full rounded-lg border border-control bg-slate-900 px-3 py-2 text-sm text-ink focus:border-primary-500 focus:outline-hidden focus:ring-2 focus:ring-primary-500'
const labelClass = 'block text-xs font-semibold text-slate-400'

// Edit cluster's "Trace store": the kind of store this cluster's traces live in, its address or Service, credentials,
// tenant and the value of the cluster attribute its spans carry. All empty = the deployment's store (features.traceStore).
export default function TraceStoreFields({ form }: { form: TraceStoreForm }) {
  const { t } = useTranslation()
  const tr = (k: string, d: string, opts?: Record<string, unknown>) => t(k, { defaultValue: d, ...opts })
  const urlWrong = urlProblem(form.url, { noQuery: true })
  const kind: TraceStoreKind = form.kind
  const urlPlaceholder = kind === 'jaeger' ? 'http://jaeger-query:16686' : kind === 'victoriatraces' ? 'http://victoria-traces:10428' : 'http://tempo:3200'
  const servicePlaceholder = kind === 'jaeger' ? 'tracing/jaeger-query:16686' : kind === 'victoriatraces' ? 'victoria-traces/victoria-traces:10428' : 'tracing/tempo:3200'
  const tenantHint =
    kind === 'jaeger'
      ? tr('cluster.edit.traceStore.tenantHintJaeger', 'Jaeger takes no tenant: leave it empty.')
      : kind === 'victoriatraces'
        ? tr('cluster.edit.traceStore.tenantHintVt', 'For VictoriaTraces: AccountID, or AccountID:ProjectID (numbers). Empty = 0:0.')
        : tr('cluster.edit.traceStore.tenantHintTempo', 'For a multi-tenant Tempo (X-Scope-OrgID). Leave empty otherwise.')
  const problemText: Record<string, string> = {
    kind: tr('cluster.edit.traceStore.problemKind', 'Pick the kind of trace store.'),
    serviceInvalid: tr('cluster.edit.traceStore.serviceInvalid', 'Use namespace/[https:]service:port[/path], for example tracing/tempo:3200.'),
    withUrl: tr('cluster.edit.traceStore.serviceWithUrl', 'Name the store by its URL or by its Service, not both: clear one of them.'),
    withAuth: tr('cluster.edit.traceStore.serviceWithAuth', "A Service is read through the cluster's API server, which sends no credentials on: set Authentication to none."),
    tenantJaeger: tr('cluster.edit.traceStore.tenantHintJaeger', 'Jaeger takes no tenant: leave it empty.'),
    tenantVt: tr('cluster.edit.traceStore.tenantHintVt', 'For VictoriaTraces: AccountID, or AccountID:ProjectID (numbers). Empty = 0:0.'),
    value: tr('cluster.edit.traceStore.valueRequired', 'Enter the cluster attribute value: every read of this cluster is limited to it.'),
  }
  return (
    <div className="mt-5 border-t border-slate-700 pt-4" data-testid="edit-tracestore">
      <p className="text-sm font-semibold text-ink">{tr('cluster.edit.traceStore.title', 'Trace store')}</p>
      <p className="mt-1 text-[11px] text-slate-500">
        {tr('cluster.edit.traceStore.hint', "Leave everything empty to read the deployment's trace store (features.traceStore). Pick a kind and enter an address when this cluster's traces live in another Tempo, Jaeger or VictoriaTraces — it is used for this cluster only.")}
      </p>
      <label className={`${labelClass} mt-3`}>{tr('cluster.edit.traceStore.kind', 'Trace store kind')}</label>
      <CustomDropdown
        className="mt-1"
        wrap
        placement="auto"
        testId="edit-tracestore-kind"
        ariaLabel={tr('cluster.edit.traceStore.kind', 'Trace store kind')}
        value={form.kind}
        onChange={(v) => form.setKind(v as TraceStoreKind)}
        options={[
          { value: '', label: tr('cluster.edit.traceStore.kindNone', "Deployment's store") },
          { value: 'tempo', label: tr('cluster.edit.traceStore.kindTempo', 'Tempo') },
          { value: 'jaeger', label: tr('cluster.edit.traceStore.kindJaeger', 'Jaeger') },
          { value: 'victoriatraces', label: tr('cluster.edit.traceStore.kindVt', 'VictoriaTraces') },
        ]}
      />
      <label className={`${labelClass} mt-3`}>{tr('cluster.edit.traceStore.url', 'URL')}</label>
      <input data-testid="edit-tracestore-url" value={form.url} onChange={(e) => form.setUrl(e.target.value)} placeholder={urlPlaceholder} className={inputClass} />
      <UrlFieldProblem problem={urlWrong} testId="edit-tracestore-url-problem" />
      <label className={`${labelClass} mt-3`}>{tr('cluster.edit.traceStore.service', 'Or a Service in the cluster')}</label>
      <input data-testid="edit-tracestore-service" value={form.service} onChange={(e) => form.setService(e.target.value)} placeholder={servicePlaceholder} className={inputClass} />
      {form.problem && form.problem !== 'value' && form.problem !== 'tenantJaeger' && form.problem !== 'tenantVt' ? (
        <p data-testid="edit-tracestore-problem" className="mt-1 text-[11px] text-amber-300">{problemText[form.problem]}</p>
      ) : (
        <p className="mt-1 text-[11px] text-slate-500">
          {tr('cluster.edit.traceStore.serviceHint', "namespace/service:port, https: before the name for TLS, read through the cluster's API server as the person reading, who needs get on that Service's services/proxy.")}
        </p>
      )}
      <label className={`${labelClass} mt-3`}>{tr('cluster.edit.traceStore.tenant', 'Tenant')}</label>
      <input data-testid="edit-tracestore-tenant" value={form.tenant} onChange={(e) => form.setTenant(e.target.value)} className={inputClass} />
      <p className={`mt-1 text-[11px] ${form.problem === 'tenantJaeger' || form.problem === 'tenantVt' ? 'text-amber-300' : 'text-slate-500'}`}>{tenantHint}</p>
      <label className={`${labelClass} mt-3`}>{tr('cluster.edit.traceStore.value', 'Cluster attribute value')}</label>
      <input data-testid="edit-tracestore-value" value={form.value} onChange={(e) => form.setValue(e.target.value)} className={inputClass} />
      <p className={`mt-1 text-[11px] ${form.problem === 'value' ? 'text-amber-300' : 'text-slate-500'}`}>
        {form.problem === 'value' ? problemText.value : tr('cluster.edit.traceStore.valueHint', 'The value of the cluster attribute (k8s.cluster.name) this cluster\'s spans carry in that store — every read is limited to it.')}
      </p>
      <label className={`${labelClass} mt-3`}>{tr('cluster.edit.traceStore.auth', 'Authentication')}</label>
      <CustomDropdown
        className="mt-1"
        wrap
        placement="auto"
        testId="edit-tracestore-auth"
        ariaLabel={tr('cluster.edit.traceStore.auth', 'Authentication')}
        value={form.authType}
        onChange={(v) => form.setAuthType(v as TraceStoreForm['authType'])}
        options={[
          ...(form.stored.auth ? [{ value: 'keep', label: tr('cluster.edit.prometheus.authKeep', 'Set — kept unless changed') }] : []),
          { value: 'none', label: form.stored.auth ? tr('cluster.edit.prometheus.authClear', 'Remove the stored credentials') : tr('cluster.edit.prometheus.authNone', 'None') },
          { value: 'bearer', label: tr('cluster.edit.prometheus.authBearer', 'Bearer token') },
          { value: 'basic', label: tr('cluster.edit.prometheus.authBasic', 'Basic (username / password)') },
        ]}
      />
      {form.authType === 'bearer' && (
        <>
          <label className={`${labelClass} mt-3`}>{tr('cluster.edit.prometheus.token', 'Token')}</label>
          <input data-testid="edit-tracestore-token" type="password" autoComplete="off" value={form.token} onChange={(e) => form.setToken(e.target.value)} className={inputClass} />
        </>
      )}
      {form.authType === 'basic' && (
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={`${labelClass} mt-3`}>{tr('cluster.edit.prometheus.username', 'Username')}</label>
            <input data-testid="edit-tracestore-username" autoComplete="off" value={form.username} onChange={(e) => form.setUsername(e.target.value)} className={inputClass} />
          </div>
          <div>
            <label className={`${labelClass} mt-3`}>{tr('cluster.edit.prometheus.password', 'Password')}</label>
            <input data-testid="edit-tracestore-password" type="password" autoComplete="new-password" value={form.password} onChange={(e) => form.setPassword(e.target.value)} className={inputClass} />
          </div>
        </div>
      )}
    </div>
  )
}
