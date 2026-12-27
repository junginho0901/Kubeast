import { useState, useId } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Activity, Pencil, Plus, Trash2 } from '@/components/ui/icons'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Checkbox } from '@/components/ui/Checkbox'
import { Dialog } from '@/components/ui/Dialog'
import { EditorFrame } from '@/components/ui/EditorFrame'
import { Field } from '@/components/ui/Field'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import Select from '@/components/ui/Select'
import { TextField } from '@/components/ui/TextField'
import { UrlFieldProblem } from '@/components/UrlFieldProblem'
import { api, type ClusterFeatures } from '@/services/api'
import type { LogSearchStatus } from '@/services/api/types'
import { clusterStoresApi, type ClusterStore } from '@/services/api/clusterStores'
import type { ClusterMeta } from '@/services/api/clusters'
import { usePermission } from '@/hooks/usePermission'
import { useObsSources } from '@/hooks/useObsSources'
import { failureText } from '@/utils/failureText'
import { urlProblem } from '@/utils/urlField'
import { authWouldMove } from '@/utils/storeAddress'
import { addressChanged } from './addressChanged'
import StoreFinder from './StoreFinder'
import { FINDER_SIGNALS } from './storeCandidates'
import { createBody, emptyStoreForm, formOfStore, kindsOf, signalsOf, storeProblem, storesOf, updateBody, type StoreAuthType, type StoreFormValue, type StoreProblem, canEditStores, installStoreOf, noStoreText } from './clusterStoresService'

// Admin → Clusters → Stores: the stores one cluster reads its metrics, logs, traces and profiles from — add, change,
// delete, make one the default, and (for a log store) check that it answers. The signals and what each may hold come
// from the answer of GET /clusters/{id}/stores; nothing here reads a store until a button is pressed.
export default function ClusterStores({ cluster, onClose }: { cluster: ClusterMeta; onClose: () => void }) {
  const { t } = useTranslation()
  const tr = (k: string, d: string, opts?: Record<string, unknown>) => t(k, { defaultValue: d, ...opts })
  const queryClient = useQueryClient()
  const canEdit = canEditStores(usePermission().has)
  const obs = useObsSources(cluster.id, { metrics: false })
  // the features answer useObsSources reads (same key, not fetched by this line), for the install-wide switch of a signal
  const features = useQuery<ClusterFeatures>({ queryKey: ['cluster-features', cluster.id], queryFn: () => api.getClusterFeatures(cluster.id), enabled: false })
  const key = ['cluster-stores', cluster.id]
  const list = useQuery({ queryKey: key, queryFn: () => clusterStoresApi.list(cluster.id), staleTime: 0 })
  const items = list.data?.items ?? []
  const max = list.data?.maxPerSignal ?? 0
  const [editing, setEditing] = useState<{ signal: string; store: ClusterStore | null } | null>(null)
  const [deleting, setDeleting] = useState<ClusterStore | null>(null)
  const questionId = useId()
  const [error, setError] = useState<string | null>(null)
  const [checks, setChecks] = useState<Record<string, LogSearchStatus | 'busy' | 'failed'>>({})
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: key })
    // the features (which signals are on, store names, log label names) are read again: this window and the menu use them
    void queryClient.invalidateQueries({ queryKey: ['cluster-features', cluster.id] })
    void queryClient.invalidateQueries({ queryKey: ['clusters-all'] })
  }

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
      <Dialog
        title={tr('cluster.stores.title', 'Stores of {{name}}', { name: cluster.display_name })}
        subtitle={tr('cluster.stores.subtitle', 'Log, trace and profile stores only this cluster reads, in place of the install-wide store; a store added here is not read by other clusters. The default of a signal is read when a screen names no store. Metrics are listed once this cluster has a store for them; its Prometheus (Admin > Clusters > Edit) is its metrics store.')}
        size="lg"
        body="scroll"
        onClose={onClose}
        busy={remove.isPending || makeDefault.isPending}
        testId="cluster-stores"
        footer={<ActionButton size="small" className="hit-area-40" onClick={onClose}>{tr('common.close', 'Close')}</ActionButton>}
      >
        {list.isLoading && <LoadingSection size={24} label={tr('cluster.stores.loading', 'Loading...')} />}
        {list.isError && <ResultSection size="small" tone="critical" data-testid="cluster-stores-error" title={failureText(list.error)} />}
        {error && <p data-testid="cluster-stores-action-error" className="mb-3 text-sm text-fg-critical">{error}</p>}
        {list.data && signalsOf(items).map((signal) => {
          const rows = storesOf(items, signal)
          const full = max > 0 && rows.length >= max
          return (
            <section key={signal} className="mb-5" data-testid={`cluster-stores-${signal}`}>
              <div className="flex items-center justify-between">
                <h3 className="text-subsection-title text-fg-neutral">{tr(`cluster.stores.signal.${signal}`, signal)}</h3>
                {canEdit && <ActionButton
                  size="xsmall"
                  data-testid={`cluster-stores-add-${signal}`}
                  disabled={full}
                  title={full ? tr('cluster.stores.full', 'This signal has the most stores a cluster may have ({{max}}).', { max }) : undefined}
                  onClick={() => { setError(null); setEditing({ signal, store: null }) }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  {tr('cluster.stores.add', 'Add a store for this cluster')}
                </ActionButton>}
              </div>
              {rows.length === 0 ? (
                <p data-testid={`cluster-stores-none-${signal}`} className="mt-2 text-xs text-fg-neutral-subtle">{noStoreText(tr, installStoreOf(signal, obs, features.data))}</p>
              ) : (
                <EditorFrame className="mt-2"><ul className="divide-y divide-stroke-neutral-subtle">
                  {rows.map((s) => {
                    const id = `${s.signal}/${s.name}`
                    const result = checks[id]
                    return (
                      <li key={id} className="flex flex-wrap items-center gap-2 px-3 py-2" data-testid={`cluster-store-${id}`}>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm text-fg-neutral">
                            {s.display_name || s.name}
                            {s.is_default && <Badge tone="informative" className="ml-2">{tr('cluster.stores.default', 'Default')}</Badge>}
                          </p>
                          <p className="truncate text-t1 text-fg-neutral-subtle">{[s.name, s.kind, address(s), s.auth ? tr('cluster.stores.hasAuth', 'credentials set') : ''].filter(Boolean).join(' · ')}</p>
                          {result && result !== 'busy' && (
                            <p data-testid={`cluster-store-status-${id}`} className={`text-t1 ${result !== 'failed' && result.available ? 'text-fg-positive-contrast' : 'text-fg-warning-contrast'}`}>
                              {result === 'failed' ? tr('cluster.stores.checkFailed', 'The check could not be made.') : result.available ? tr('cluster.stores.checkOk', 'Answers.') : result.message || tr('cluster.stores.checkNo', 'Does not answer.')}
                            </p>
                          )}
                        </div>
                        {s.signal === 'logs' && (
                          <ActionButton size="xsmall" data-testid={`cluster-store-check-${id}`} onClick={() => check(s)} disabled={result === 'busy'} loading={result === 'busy'}>
                            <Activity className="h-3.5 w-3.5" />
                            {tr('cluster.stores.check', 'Check connection')}
                          </ActionButton>
                        )}
                        {canEdit && !s.is_default && (
                          <ActionButton size="xsmall" data-testid={`cluster-store-default-${id}`} onClick={() => makeDefault.mutate(s)} disabled={makeDefault.isPending}>
                            {tr('cluster.stores.makeDefault', 'Make default')}
                          </ActionButton>
                        )}
                        {canEdit && <ActionButton size="xsmall" data-testid={`cluster-store-edit-${id}`} onClick={() => { setError(null); setEditing({ signal, store: s }) }}>
                          <Pencil className="h-3.5 w-3.5" />
                          {tr('cluster.stores.edit', 'Edit')}
                        </ActionButton>}
                        {canEdit && <ActionButton size="xsmall" variant="criticalWeak" data-testid={`cluster-store-delete-${id}`} onClick={() => { remove.reset(); setError(null); setDeleting(s) }}>
                          <Trash2 className="h-3.5 w-3.5" />
                          {tr('cluster.stores.delete', 'Delete')}
                        </ActionButton>}
                      </li>
                    )
                  })}
                </ul></EditorFrame>
              )}
            </section>
          )
        })}
      </Dialog>

      {editing && (
        <StoreForm
          cluster={cluster}
          signal={editing.signal}
          store={editing.store}
          items={items}
          max={max}
          onClose={() => setEditing(null)}
          onReread={() => { setEditing(null); setError(null); refresh() }}
          onSaved={() => { setEditing(null); setError(null); refresh() }}
        />
      )}

      {deleting && (
        <Dialog
          alert
          title={tr('cluster.stores.deleteTitle', 'Delete store')}
          size="sm"
          busy={remove.isPending}
          onClose={() => setDeleting(null)}
          testId="cluster-store-delete-confirm"
          describedBy={questionId}
          footer={
            <>
              <ActionButton size="small" className="hit-area-40" onClick={() => setDeleting(null)} disabled={remove.isPending} data-initial-focus="">{tr('common.cancel', 'Cancel')}</ActionButton>
              <ActionButton size="small" variant="criticalSolid" data-testid="cluster-store-delete-go" onClick={() => remove.mutate(deleting)} disabled={remove.isPending} loading={remove.isPending}>{tr('cluster.stores.delete', 'Delete')}</ActionButton>
            </>
          }
        >
          <p id={questionId} className="text-sm text-fg-neutral">
            {tr('cluster.stores.deleteBody', 'Delete {{name}}? Its stored credentials go with it. Dashboards that name it show a notice until a store is picked.', { name: deleting.display_name || deleting.name })}
          </p>
          {deleting.is_default && <p className="mt-2 text-xs text-fg-warning-contrast">{tr('cluster.stores.deleteDefault', "It is the default: the signal reads the install's store afterwards.")}</p>}
          {error && <p className="mt-2 text-sm text-fg-critical">{error}</p>}
        </Dialog>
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
  authMoved: ['authMoved', 'The address is at another scheme, host or port, where the stored credentials are not sent: enter them again or remove them.'],
  tenantKind: ['tenantKind', 'This kind takes no tenant: leave it empty.'],
  tenantVt: ['tenantVt', 'AccountID, or AccountID:ProjectID (numbers).'],
  value: ['value', 'Letters, digits, _ . : / - only (max 128).'],
  valueRequired: ['valueRequired', 'A trace or profile store needs the value of its cluster attribute.'],
  addressUrl: ['addressUrl', 'Give a URL.'],
  serviceValue: ['serviceValue', 'A metrics Service takes no tenant and no cluster value: clear them, or name the store by its URL.'],
  scrapeInterval: ['scrapeInterval', 'Whole seconds, minutes or hours up to 1h, for example 30s or 1m.'],
  full: ['full', 'This signal has the most stores a cluster may have.'],
}

function StoreForm({ cluster, signal, store, items, max, onClose, onSaved, onReread }: {
  cluster: ClusterMeta
  signal: string
  store: ClusterStore | null
  items: ClusterStore[]
  max: number
  onClose: () => void
  onSaved: () => void
  onReread: () => void
}) {
  const { t } = useTranslation()
  const tr = (k: string, d: string, opts?: Record<string, unknown>) => t(k, { defaultValue: d, ...opts })
  const kinds = kindsOf(signal, items)
  const rows = storesOf(items, signal)
  const [f, setF] = useState<StoreFormValue>(() => (store ? formOfStore(store) : { ...emptyStoreForm(kinds.length === 1 ? kinds[0] : ''), isDefault: rows.length === 0 }))
  const [error, setError] = useState<string | null>(null)
  const [moved, setMoved] = useState(false)
  const set = <K extends keyof StoreFormValue>(k: K, v: StoreFormValue[K]) => setF((p) => ({ ...p, [k]: v }))
  const problem = storeProblem(signal, f, { creating: !store, taken: rows.map((r) => r.name), kinds, count: rows.length, max, before: store ?? undefined })
  const authMoved = authWouldMove(store?.url ?? '', f.url, !!store?.auth)
  const body = store ? updateBody(store, f) : null
  const dirty = !store || Object.keys(body ?? {}).length > 0
  const save = useMutation({
    mutationFn: () => (store ? clusterStoresApi.update(cluster.id, signal, store.name, body ?? {}) : clusterStoresApi.create(cluster.id, createBody(signal, f))),
    onSuccess: onSaved,
    onError: (e) => {
      const changed = addressChanged(e)
      setMoved(changed)
      setError(changed ? tr('cluster.edit.addressChanged', 'The address changed meanwhile and nothing was saved. Read the cluster again, then check the address before entering the credentials.') : failureText(e))
    },
  })
  const urlWrong = urlProblem(f.url, { noQuery: true })
  return (
    <Dialog
      title={store ? tr('cluster.stores.editTitle', 'Edit store {{name}}', { name: store.name }) : tr('cluster.stores.addTitle', 'Add a {{signal}} store', { signal: tr(`cluster.stores.signal.${signal}`, signal) })}
      size="md"
      body="scroll"
      busy={save.isPending}
      onClose={onClose}
      testId="cluster-store-form"
      footer={
        <>
          {moved && <ActionButton size="small" data-testid="cluster-store-reread" onClick={onReread}>{tr('cluster.edit.readAgain', 'Read again')}</ActionButton>}
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={save.isPending}>{tr('common.cancel', 'Cancel')}</ActionButton>
          <ActionButton size="small" variant="brandSolid" data-testid="cluster-store-save" onClick={() => { setError(null); save.mutate() }} disabled={problem !== null || !dirty || save.isPending || moved} loading={save.isPending}>{tr('common.save', 'Save')}</ActionButton>
        </>
      }
    >
      <Field label={tr('cluster.stores.name', 'Name')}>
        {(ids) => <TextField {...ids} data-testid="cluster-store-name" value={f.name} disabled={!!store} onChange={(e) => set('name', e.target.value)} className="w-full" />}
      </Field>
      <Field className="mt-3" label={tr('cluster.stores.displayName', 'Display name')}>
        {(ids) => <TextField {...ids} data-testid="cluster-store-display" value={f.displayName} onChange={(e) => set('displayName', e.target.value)} className="w-full" />}
      </Field>
      <Field className="mt-3" label={tr('cluster.stores.kind', 'Kind')}>
        {(ids) => (
          <Select
            id={ids.id}
            placement="auto"
            testId="cluster-store-kind"
            ariaLabel={tr('cluster.stores.kind', 'Kind')}
            value={kinds.includes(f.kind) ? f.kind : ''}
            onChange={(v) => set('kind', v)}
            options={[...(kinds.includes(f.kind) ? [] : [{ value: '', label: tr('cluster.stores.kindPick', 'Pick a kind') }]), ...kinds.map((k) => ({ value: k, label: k }))]}
          />
        )}
      </Field>
      {signal === 'profiles' && f.kind === 'parca' && (
        <p className="mt-2 text-t1 text-fg-warning-contrast" data-testid="cluster-store-parca-note">
          {tr('cluster.stores.parcaNote', "A Parca store's cluster label is not an access boundary: give each cluster a Parca server of its own.")}
        </p>
      )}
      <Field className="mt-3" label={tr('cluster.stores.url', 'URL')}>
        {(ids) => <>
          <TextField {...ids} data-testid="cluster-store-url" value={f.url} onChange={(e) => set('url', e.target.value)} className="w-full" />
          <UrlFieldProblem problem={urlWrong} testId="cluster-store-url-problem" />
        </>}
      </Field>
      {signal !== 'profiles' && (
        <Field className="mt-3" label={tr('cluster.stores.service', 'Or a Service in the cluster')}>
          {(ids) => <TextField {...ids} data-testid="cluster-store-service" value={f.service} onChange={(e) => set('service', e.target.value)} placeholder="namespace/service:port" className="w-full" />}
        </Field>
      )}
      {!store && FINDER_SIGNALS.includes(signal) && (
        <StoreFinder
          cluster={cluster.id}
          signal={signal}
          registered={items.map((s) => s.service ?? '').filter(Boolean)}
          picked={f.service}
          onPick={(c) => setF((p) => ({ ...p, kind: c.kind, service: c.service, url: '', authType: 'none', token: '', username: '', password: '' }))}
        />
      )}
      <Field className="mt-3" label={tr('cluster.stores.tenant', 'Tenant')}>
        {(ids) => <TextField {...ids} data-testid="cluster-store-tenant" value={f.tenant} onChange={(e) => set('tenant', e.target.value)} className="w-full" />}
      </Field>
      <Field className="mt-3" label={tr('cluster.stores.clusterValue', 'Cluster value')}>
        {(ids) => <TextField {...ids} data-testid="cluster-store-value" value={f.clusterValue} onChange={(e) => set('clusterValue', e.target.value)} className="w-full" />}
      </Field>
      {signal === 'metrics' && (
        <Field className="mt-3" label={tr('cluster.stores.scrapeInterval', 'Scrape interval')} hint={tr('cluster.stores.scrapeIntervalHelp', 'How often this store is scraped, such as 1m: $__rate_interval and the smallest step of dashboards use it. Empty reads as 15s.')}>
          {(ids) => <TextField {...ids} data-testid="cluster-store-scrape" value={f.scrapeInterval} onChange={(e) => set('scrapeInterval', e.target.value)} placeholder="15s" className="w-full" />}
        </Field>
      )}
      <Field className="mt-3" label={tr('cluster.stores.auth', 'Authentication')}>
        {(ids) => (
          <Select
            id={ids.id}
            wrap
            placement="auto"
            testId="cluster-store-auth"
            ariaLabel={tr('cluster.stores.auth', 'Authentication')}
            value={f.authType}
            onChange={(v) => set('authType', v as StoreAuthType)}
            options={[
              ...(store?.auth ? [{ value: 'keep', label: tr('cluster.edit.prometheus.authKeep', 'Set: kept unless changed'), disabled: authMoved }] : []),
              { value: 'none', label: store?.auth ? tr('cluster.edit.prometheus.authClear', 'Remove the stored credentials') : tr('cluster.edit.prometheus.authNone', 'None') },
              { value: 'bearer', label: tr('cluster.edit.prometheus.authBearer', 'Bearer token') },
              { value: 'basic', label: tr('cluster.edit.prometheus.authBasic', 'Basic (username / password)') },
            ]}
          />
        )}
      </Field>
      {f.authType === 'bearer' && <TextField data-testid="cluster-store-token" type="password" autoComplete="off" value={f.token} onChange={(e) => set('token', e.target.value)} className="mt-1 w-full" />}
      {f.authType === 'basic' && (
        <div className="grid grid-cols-2 gap-3">
          <TextField data-testid="cluster-store-username" autoComplete="off" value={f.username} onChange={(e) => set('username', e.target.value)} className="mt-1 w-full" />
          <TextField data-testid="cluster-store-password" type="password" autoComplete="new-password" value={f.password} onChange={(e) => set('password', e.target.value)} className="mt-1 w-full" />
        </div>
      )}
      <Checkbox
        className="mt-3"
        data-testid="cluster-store-isdefault"
        checked={f.isDefault}
        onCheckedChange={(on) => set('isDefault', on)}
        label={tr('cluster.stores.isDefault', 'Default for this signal')}
      />
      {problem && <p data-testid="cluster-store-problem" className="mt-3 text-t1 text-fg-warning-contrast">{tr(`cluster.stores.problem.${PROBLEM_TEXT[problem][0]}`, PROBLEM_TEXT[problem][1])}</p>}
      {error && <p data-testid="cluster-store-error" className="mt-3 text-sm text-fg-critical">{error}</p>}
    </Dialog>
  )
}
