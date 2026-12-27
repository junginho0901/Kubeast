import { useTranslation } from 'react-i18next'
import { Field } from '@/components/ui/Field'
import Select from '@/components/ui/Select'
import { TextField } from '@/components/ui/TextField'
import { UrlFieldProblem } from '@/components/UrlFieldProblem'
import { urlProblem } from '@/utils/urlField'
import type { TraceStoreForm, TraceStoreKind } from './traceStoreService'
import { Divider } from '@/components/ui/Divider'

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
    <div className="mt-5" data-testid="edit-tracestore">
      <Divider className="mb-4" />
      <p className="text-sm font-semibold text-fg-neutral">{tr('cluster.edit.traceStore.title', 'Trace store')}</p>
      <p className="mt-1 text-t1 text-fg-neutral-subtle">
        {tr('cluster.edit.traceStore.hint', "Leave everything empty to read the deployment's trace store (features.traceStore). When this cluster's traces live in another Tempo, Jaeger or VictoriaTraces, pick a kind and enter an address. It is used for this cluster only.")}
      </p>
      <Field className="mt-3" label={tr('cluster.edit.traceStore.kind', 'Trace store kind')}>
        {(ids) => (
          <Select
            id={ids.id}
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
        )}
      </Field>
      <Field className="mt-3" label={tr('cluster.edit.traceStore.url', 'URL')}>
        {(ids) => <>
          <TextField {...ids} data-testid="edit-tracestore-url" value={form.url} onChange={(e) => form.setUrl(e.target.value)} placeholder={urlPlaceholder} className="w-full" />
          <UrlFieldProblem problem={urlWrong} testId="edit-tracestore-url-problem" />
        </>}
      </Field>
      <Field className="mt-3" label={tr('cluster.edit.traceStore.service', 'Or a Service in the cluster')}>
        {(ids) => <>
          <TextField {...ids} data-testid="edit-tracestore-service" value={form.service} onChange={(e) => form.setService(e.target.value)} placeholder={servicePlaceholder} className="w-full" />
          {form.problem && form.problem !== 'value' && form.problem !== 'tenantJaeger' && form.problem !== 'tenantVt' ? (
            <p data-testid="edit-tracestore-problem" className="mt-1 text-t1 text-fg-warning-contrast">{problemText[form.problem]}</p>
          ) : (
            <p className="mt-1 text-t1 text-fg-neutral-subtle">
              {tr('cluster.edit.traceStore.serviceHint', "namespace/service:port, https: before the name for TLS. It is read through the cluster's API server as the person reading. That person needs get on the Service's services/proxy.")}
            </p>
          )}
        </>}
      </Field>
      <Field className="mt-3" label={tr('cluster.edit.traceStore.tenant', 'Tenant')}>
        {(ids) => <>
          <TextField {...ids} data-testid="edit-tracestore-tenant" value={form.tenant} onChange={(e) => form.setTenant(e.target.value)} className="w-full" />
          <p className={`mt-1 text-t1 ${form.problem === 'tenantJaeger' || form.problem === 'tenantVt' ? 'text-fg-warning-contrast' : 'text-fg-neutral-subtle'}`}>{tenantHint}</p>
        </>}
      </Field>
      <Field className="mt-3" label={tr('cluster.edit.traceStore.value', 'Cluster attribute value')}>
        {(ids) => <>
          <TextField {...ids} data-testid="edit-tracestore-value" value={form.value} onChange={(e) => form.setValue(e.target.value)} className="w-full" />
          <p className={`mt-1 text-t1 ${form.problem === 'value' ? 'text-fg-warning-contrast' : 'text-fg-neutral-subtle'}`}>
            {form.problem === 'value' ? problemText.value : tr('cluster.edit.traceStore.valueHint', 'The value of the cluster attribute (k8s.cluster.name) this cluster\'s spans carry in that store: every read is limited to it.')}
          </p>
        </>}
      </Field>
      <Field className="mt-3" label={tr('cluster.edit.traceStore.auth', 'Authentication')}>
        {(ids) => (
          <Select
            id={ids.id}
            wrap
            placement="auto"
            testId="edit-tracestore-auth"
            ariaLabel={tr('cluster.edit.traceStore.auth', 'Authentication')}
            value={form.authType}
            onChange={(v) => form.setAuthType(v as TraceStoreForm['authType'])}
            options={[
              ...(form.stored.auth ? [{ value: 'keep', label: tr('cluster.edit.prometheus.authKeep', 'Set: kept unless changed'), disabled: form.authMoved }] : []),
              { value: 'none', label: form.stored.auth ? tr('cluster.edit.prometheus.authClear', 'Remove the stored credentials') : tr('cluster.edit.prometheus.authNone', 'None') },
              { value: 'bearer', label: tr('cluster.edit.prometheus.authBearer', 'Bearer token') },
              { value: 'basic', label: tr('cluster.edit.prometheus.authBasic', 'Basic (username / password)') },
            ]}
          />
        )}
      </Field>
      {form.authMoved && <p data-testid="edit-tracestore-auth-moved" className="mt-1 text-t1 text-fg-warning-contrast">{tr('cluster.edit.authMoved', 'The address is at another scheme, host or port, where the stored credentials are not sent: enter them again or remove them.')}</p>}
      {form.authType === 'bearer' && (
        <>
          <Field className="mt-3" label={tr('cluster.edit.prometheus.token', 'Token')}>
            {(ids) => (
              <TextField {...ids} data-testid="edit-tracestore-token" type="password" autoComplete="off" value={form.token} onChange={(e) => form.setToken(e.target.value)} className="w-full" />
            )}
          </Field>
        </>
      )}
      {form.authType === 'basic' && (
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Field className="mt-3" label={tr('cluster.edit.prometheus.username', 'Username')}>
              {(ids) => (
                <TextField {...ids} data-testid="edit-tracestore-username" autoComplete="off" value={form.username} onChange={(e) => form.setUsername(e.target.value)} className="w-full" />
              )}
            </Field>
          </div>
          <div>
            <Field className="mt-3" label={tr('cluster.edit.prometheus.password', 'Password')}>
              {(ids) => (
                <TextField {...ids} data-testid="edit-tracestore-password" type="password" autoComplete="new-password" value={form.password} onChange={(e) => form.setPassword(e.target.value)} className="w-full" />
              )}
            </Field>
          </div>
        </div>
      )}
    </div>
  )
}
