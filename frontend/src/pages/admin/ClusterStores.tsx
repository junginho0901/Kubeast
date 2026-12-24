import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Activity, Loader2, Pencil, Plus, Trash2 } from 'lucide-react'
import CustomDropdown from '@/components/CustomDropdown'
import { ModalFrame } from '@/components/ModalFrame'
import { UrlFieldProblem } from '@/components/UrlFieldProblem'
import { modalButton } from '@/components/modalStyles'
import { api, type ClusterFeatures } from '@/services/api'
import type { LogSearchStatus } from '@/services/api/types'
import { clusterStoresApi, type ClusterStore } from '@/services/api/clusterStores'
import type { ClusterMeta } from '@/services/api/clusters'
import { usePermission } from '@/hooks/usePermission'
import { useObsSources } from '@/hooks/useObsSources'
import { failureText } from '@/utils/failureText'
import { urlProblem } from '@/utils/urlField'
import StoreFinder from './StoreFinder'
import { FINDER_SIGNALS } from './storeCandidates'
import { createBody, emptyStoreForm, formOfStore, kindsOf, signalsOf, storeProblem, storesOf, updateBody, type StoreAuthType, type StoreFormValue, type StoreProblem, canEditStores, installStoreOf, noStoreText } from './clusterStoresService'

const inputClass = 'mt-1 w-full rounded-lg border border-control bg-slate-900 px-3 py-2 text-sm text-ink focus:border-primary-500 focus:outline-hidden focus:ring-2 focus:ring-primary-500'
const labelClass = 'block text-xs font-semibold text-slate-400'

// Admin → Clusters → Stores: the stores one cluster reads its metrics, logs, traces and profiles from — add, change,
// delete, make one the default, and (for a log store) check that it answers. The signals and what each may hold come
// from the answer of GET /clusters/{id}/stores; nothing here reads a store until a button is pressed.
export default function ClusterStores({ cluster, onClose }: { cluster: ClusterMeta; onClose: () => void }) {
  const { t } = useTranslation()
  const tr = (k: string, d: string, opts?: Record<string, unknown>) => t(k, { defaultValue: d, ...opts })
  const queryClient = useQueryClient()
  const canEdit = canEditStores(usePermission().has)
  const obs = useObsSources(cluster.id, { metrics: false })
  // the features answer useObsSources reads (same key, never fetched here), for the install-wide switch of a signal
  const features = useQuery<ClusterFeatures>({ queryKey: ['cluster-features', cluster.id], queryFn: skipToken, enabled: false })
  const key = ['cluster-stores', cluster.id]
  const list = useQuery({ queryKey: key, queryFn: () => clusterStoresApi.list(cluster.id), staleTime: 0 })
  const items = list.data?.items ?? []
  const max = list.data?.maxPerSignal ?? 0
  const [editing, setEditing] = useState<{ signal: string; store: ClusterStore | null } | null>(null)
  const [deleting, setDeleting] = useState<ClusterStore | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [checks, setChecks] = useState<Record<string, LogSearchStatus | 'busy' | 'failed'>>({})
  const refresh = () => queryClient.invalidateQueries({ queryKey: key })

  const remove = useMutation({
    mutationFn: (s: ClusterStore) => clusterStoresApi.remove(cluster.id, s.signal, s.name),
    onSuccess: () => { setDeleting(null); setError(null); refresh() },
    onError: (e) => setError(failureText(e)),
  })
  const makeDefault = useMutation({
    mutationFn: (s: ClusterStore) => clusterStoresApi.update(cluster.id, s.signal, s.name, { is_default: true }),
    onSuccess: () => { setError(null); refresh() },
    onError: (e) => setError(failureText(e)),
  })
  const check = async (s: ClusterStore) => {
    const id = `${s.signal}/${s.name}`
    setChecks((c) => ({ ...c, [id]: 'busy' }))
    try {
      const status = await api.getLogSearchStatus(cluster.id, s.name)
      setChecks((c) => ({ ...c, [id]: status }))
    } catch {
      setChecks((c) => ({ ...c, [id]: 'failed' }))
    }
  }

  const address = (s: ClusterStore) => s.url || s.service || ''
  return (
    <>
      <ModalFrame
        title={tr('cluster.stores.title', 'Stores of {{name}}', { name: cluster.display_name })}
        subtitle={tr('cluster.stores.subtitle', 'Log and trace stores only this cluster reads, in place of the install-wide store; a store added here is not read by other clusters. The default of a signal is read when a screen names no store. Metrics and profiles are listed once this cluster has a store for them; its Prometheus (Admin > Clusters > Edit) is its metrics store.')}
        size="lg"
        body="scroll"
        onClose={onClose}
        busy={remove.isPending || makeDefault.isPending}
        testId="cluster-stores"
        footer={<button type="button" onClick={onClose} className={modalButton.cancel}>{tr('common.close', 'Close')}</button>}
      >
        {list.isLoading && <p className="text-sm text-slate-400">{tr('cluster.stores.loading', 'Loading...')}</p>}
        {list.isError && <p data-testid="cluster-stores-error" className="text-sm text-red-400">{failureText(list.error)}</p>}
        {error && <p data-testid="cluster-stores-action-error" className="mb-3 text-sm text-red-400">{error}</p>}
        {list.data && signalsOf(items).map((signal) => {
          const rows = storesOf(items, signal)
          const full = max > 0 && rows.length >= max
          return (
            <section key={signal} className="mb-5" data-testid={`cluster-stores-${signal}`}>
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-ink">{tr(`cluster.stores.signal.${signal}`, signal)}</h3>
                {canEdit && <button
                  type="button"
                  data-testid={`cluster-stores-add-${signal}`}
                  disabled={full}
                  title={full ? tr('cluster.stores.full', 'This signal has the most stores a cluster may have ({{max}}).', { max }) : undefined}
                  onClick={() => { setError(null); setEditing({ signal, store: null }) }}
                  className="btn-row disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {tr('cluster.stores.add', 'Add a store for this cluster')}
                </button>}
              </div>
              {rows.length === 0 ? (
                <p data-testid={`cluster-stores-none-${signal}`} className="mt-2 text-xs text-slate-500">{noStoreText(tr, installStoreOf(signal, obs, features.data))}</p>
              ) : (
                <ul className="mt-2 divide-y divide-slate-700 rounded-lg border border-slate-700">
                  {rows.map((s) => {
                    const id = `${s.signal}/${s.name}`
                    const result = checks[id]
                    return (
                      <li key={id} className="flex flex-wrap items-center gap-2 px-3 py-2" data-testid={`cluster-store-${id}`}>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm text-ink">
                            {s.display_name || s.name}
                            {s.is_default && <span className="ml-2 rounded bg-primary-500/20 px-1.5 py-0.5 text-[10px] text-primary-300">{tr('cluster.stores.default', 'Default')}</span>}
                          </p>
                          <p className="truncate text-[11px] text-slate-500">{[s.name, s.kind, address(s), s.auth ? tr('cluster.stores.hasAuth', 'credentials set') : ''].filter(Boolean).join(' · ')}</p>
                          {result && result !== 'busy' && (
                            <p data-testid={`cluster-store-status-${id}`} className={`text-[11px] ${result !== 'failed' && result.available ? 'text-emerald-300' : 'text-amber-300'}`}>
                              {result === 'failed' ? tr('cluster.stores.checkFailed', 'The check could not be made.') : result.available ? tr('cluster.stores.checkOk', 'Answers.') : result.message || tr('cluster.stores.checkNo', 'Does not answer.')}
                            </p>
                          )}
                        </div>
                        {s.signal === 'logs' && (
                          <button type="button" data-testid={`cluster-store-check-${id}`} onClick={() => check(s)} disabled={result === 'busy'} className="btn-row disabled:opacity-50">
                            {result === 'busy' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Activity className="h-3.5 w-3.5" />}
                            {tr('cluster.stores.check', 'Check connection')}
                          </button>
                        )}
                        {canEdit && !s.is_default && (
                          <button type="button" data-testid={`cluster-store-default-${id}`} onClick={() => makeDefault.mutate(s)} disabled={makeDefault.isPending} className="btn-row disabled:opacity-50">
                            {tr('cluster.stores.makeDefault', 'Make default')}
                          </button>
                        )}
                        {canEdit && <button type="button" data-testid={`cluster-store-edit-${id}`} onClick={() => { setError(null); setEditing({ signal, store: s }) }} className="btn-row">
                          <Pencil className="h-3.5 w-3.5" />
                          {tr('cluster.stores.edit', 'Edit')}
                        </button>}
                        {canEdit && <button type="button" data-testid={`cluster-store-delete-${id}`} onClick={() => { remove.reset(); setError(null); setDeleting(s) }} className="btn-row-danger">
                          <Trash2 className="h-3.5 w-3.5" />
                          {tr('cluster.stores.delete', 'Delete')}
                        </button>}
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
          )
        })}
      </ModalFrame>

      {editing && (
        <StoreForm
          cluster={cluster}
          signal={editing.signal}
          store={editing.store}
          items={items}
          max={max}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); setError(null); refresh() }}
        />
      )}

      {deleting && (
        <ModalFrame
          title={tr('cluster.stores.deleteTitle', 'Delete store')}
          size="sm"
          busy={remove.isPending}
          onClose={() => setDeleting(null)}
          testId="cluster-store-delete-confirm"
          footer={
            <>
              <button type="button" onClick={() => setDeleting(null)} disabled={remove.isPending} className={modalButton.cancel}>{tr('common.cancel', 'Cancel')}</button>
              <button type="button" data-testid="cluster-store-delete-go" onClick={() => remove.mutate(deleting)} disabled={remove.isPending} className={modalButton.danger}>{tr('cluster.stores.delete', 'Delete')}</button>
            </>
          }
        >
          <p className="text-sm text-slate-300">
            {tr('cluster.stores.deleteBody', 'Delete {{name}}? Its stored credentials go with it. Dashboards that name it show a notice until a store is picked.', { name: deleting.display_name || deleting.name })}
          </p>
          {deleting.is_default && <p className="mt-2 text-xs text-amber-300">{tr('cluster.stores.deleteDefault', "It is the default: the signal reads the install's store afterwards.")}</p>}
          {error && <p className="mt-2 text-sm text-red-400">{error}</p>}
        </ModalFrame>
      )}
    </>
  )
}

const PROBLEM_TEXT: Record<Exclude<StoreProblem, null>, [string, string]> = {
  name: ['name', 'Name: 1 to 32 lowercase letters, digits and -, no -- and a letter or digit at both ends.'],
  nameTaken: ['nameTaken', 'This cluster already has a store of that name for this signal.'],
  kind: ['kind', 'Pick the kind of the store.'],
  address: ['address', 'Give a URL or a Service.'],
  both: ['both', 'Name the store by its URL or by its Service, not both.'],
  service: ['service', 'Use namespace/[https:]service:port[/path], for example loki/loki:3100.'],
  url: ['url', 'The URL is not valid (see below it).'],
  withAuth: ['withAuth', "A Service is read through the cluster's API server, which sends no credentials on: set Authentication to none."],
  authIncomplete: ['authIncomplete', 'Fill in the credentials.'],
  tenantKind: ['tenantKind', 'This kind takes no tenant: leave it empty.'],
  tenantVt: ['tenantVt', 'AccountID, or AccountID:ProjectID (numbers).'],
  value: ['value', 'Letters, digits, _ . : / - only (max 128).'],
  valueRequired: ['valueRequired', 'A trace store needs the value of its cluster attribute.'],
  serviceValue: ['serviceValue', 'A metrics Service takes no tenant and no cluster value: clear them, or name the store by its URL.'],
  full: ['full', 'This signal has the most stores a cluster may have.'],
}

function StoreForm({ cluster, signal, store, items, max, onClose, onSaved }: {
  cluster: ClusterMeta
  signal: string
  store: ClusterStore | null
  items: ClusterStore[]
  max: number
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const tr = (k: string, d: string, opts?: Record<string, unknown>) => t(k, { defaultValue: d, ...opts })
  const kinds = kindsOf(signal, items)
  const rows = storesOf(items, signal)
  const [f, setF] = useState<StoreFormValue>(() => (store ? formOfStore(store) : { ...emptyStoreForm(kinds.length === 1 ? kinds[0] : ''), isDefault: rows.length === 0 }))
  const [error, setError] = useState<string | null>(null)
  const set = <K extends keyof StoreFormValue>(k: K, v: StoreFormValue[K]) => setF((p) => ({ ...p, [k]: v }))
  const problem = storeProblem(signal, f, { creating: !store, taken: rows.map((r) => r.name), kinds, count: rows.length, max })
  const body = store ? updateBody(store, f) : null
  const dirty = !store || Object.keys(body ?? {}).length > 0
  const save = useMutation({
    mutationFn: () => (store ? clusterStoresApi.update(cluster.id, signal, store.name, body ?? {}) : clusterStoresApi.create(cluster.id, createBody(signal, f))),
    onSuccess: onSaved,
    onError: (e) => setError(failureText(e)),
  })
  const urlWrong = urlProblem(f.url, { noQuery: true })
  return (
    <ModalFrame
      title={store ? tr('cluster.stores.editTitle', 'Edit store {{name}}', { name: store.name }) : tr('cluster.stores.addTitle', 'Add a {{signal}} store', { signal: tr(`cluster.stores.signal.${signal}`, signal) })}
      size="md"
      body="scroll"
      busy={save.isPending}
      onClose={onClose}
      testId="cluster-store-form"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={save.isPending} className={modalButton.cancel}>{tr('common.cancel', 'Cancel')}</button>
          <button type="button" data-testid="cluster-store-save" onClick={() => { setError(null); save.mutate() }} disabled={problem !== null || !dirty || save.isPending} className={modalButton.primary}>{tr('common.save', 'Save')}</button>
        </>
      }
    >
      <label className={labelClass}>{tr('cluster.stores.name', 'Name')}</label>
      <input data-testid="cluster-store-name" value={f.name} disabled={!!store} onChange={(e) => set('name', e.target.value)} className={inputClass} />
      <label className={`${labelClass} mt-3`}>{tr('cluster.stores.displayName', 'Display name')}</label>
      <input data-testid="cluster-store-display" value={f.displayName} onChange={(e) => set('displayName', e.target.value)} className={inputClass} />
      <label className={`${labelClass} mt-3`}>{tr('cluster.stores.kind', 'Kind')}</label>
      <CustomDropdown
        className="mt-1"
        placement="auto"
        testId="cluster-store-kind"
        ariaLabel={tr('cluster.stores.kind', 'Kind')}
        value={kinds.includes(f.kind) ? f.kind : ''}
        onChange={(v) => set('kind', v)}
        options={[...(kinds.includes(f.kind) ? [] : [{ value: '', label: tr('cluster.stores.kindPick', 'Pick a kind') }]), ...kinds.map((k) => ({ value: k, label: k }))]}
      />
      <label className={`${labelClass} mt-3`}>{tr('cluster.stores.url', 'URL')}</label>
      <input data-testid="cluster-store-url" value={f.url} onChange={(e) => set('url', e.target.value)} className={inputClass} />
      <UrlFieldProblem problem={urlWrong} testId="cluster-store-url-problem" />
      <label className={`${labelClass} mt-3`}>{tr('cluster.stores.service', 'Or a Service in the cluster')}</label>
      <input data-testid="cluster-store-service" value={f.service} onChange={(e) => set('service', e.target.value)} placeholder="namespace/service:port" className={inputClass} />
      {!store && FINDER_SIGNALS.includes(signal) && (
        <StoreFinder
          cluster={cluster.id}
          signal={signal}
          registered={items.map((s) => s.service ?? '').filter(Boolean)}
          picked={f.service}
          onPick={(c) => setF((p) => ({ ...p, kind: c.kind, service: c.service, url: '', authType: 'none', token: '', username: '', password: '' }))}
        />
      )}
      <label className={`${labelClass} mt-3`}>{tr('cluster.stores.tenant', 'Tenant')}</label>
      <input data-testid="cluster-store-tenant" value={f.tenant} onChange={(e) => set('tenant', e.target.value)} className={inputClass} />
      <label className={`${labelClass} mt-3`}>{tr('cluster.stores.clusterValue', 'Cluster value')}</label>
      <input data-testid="cluster-store-value" value={f.clusterValue} onChange={(e) => set('clusterValue', e.target.value)} className={inputClass} />
      <label className={`${labelClass} mt-3`}>{tr('cluster.stores.auth', 'Authentication')}</label>
      <CustomDropdown
        className="mt-1"
        wrap
        placement="auto"
        testId="cluster-store-auth"
        ariaLabel={tr('cluster.stores.auth', 'Authentication')}
        value={f.authType}
        onChange={(v) => set('authType', v as StoreAuthType)}
        options={[
          ...(store?.auth ? [{ value: 'keep', label: tr('cluster.edit.prometheus.authKeep', 'Set — kept unless changed') }] : []),
          { value: 'none', label: store?.auth ? tr('cluster.edit.prometheus.authClear', 'Remove the stored credentials') : tr('cluster.edit.prometheus.authNone', 'None') },
          { value: 'bearer', label: tr('cluster.edit.prometheus.authBearer', 'Bearer token') },
          { value: 'basic', label: tr('cluster.edit.prometheus.authBasic', 'Basic (username / password)') },
        ]}
      />
      {f.authType === 'bearer' && <input data-testid="cluster-store-token" type="password" autoComplete="off" value={f.token} onChange={(e) => set('token', e.target.value)} className={inputClass} />}
      {f.authType === 'basic' && (
        <div className="grid grid-cols-2 gap-3">
          <input data-testid="cluster-store-username" autoComplete="off" value={f.username} onChange={(e) => set('username', e.target.value)} className={inputClass} />
          <input data-testid="cluster-store-password" type="password" autoComplete="new-password" value={f.password} onChange={(e) => set('password', e.target.value)} className={inputClass} />
        </div>
      )}
      <label className="mt-3 flex items-center gap-2 text-sm text-slate-300">
        <input data-testid="cluster-store-isdefault" type="checkbox" checked={f.isDefault} onChange={(e) => set('isDefault', e.target.checked)} />
        {tr('cluster.stores.isDefault', 'Default for this signal')}
      </label>
      {problem && <p data-testid="cluster-store-problem" className="mt-3 text-[11px] text-amber-300">{tr(`cluster.stores.problem.${PROBLEM_TEXT[problem][0]}`, PROBLEM_TEXT[problem][1])}</p>}
      {error && <p data-testid="cluster-store-error" className="mt-3 text-sm text-red-400">{error}</p>}
    </ModalFrame>
  )
}
