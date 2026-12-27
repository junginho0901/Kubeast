import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Accordion } from '@/components/ui/Accordion'
import { Activity } from '@/components/ui/icons'
import { useQuery } from '@tanstack/react-query'
import { useCluster } from '@/contexts/ClusterContext'

import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { Field } from '@/components/ui/Field'
import FilePicker from '@/components/ui/FilePicker'
import Select from '@/components/ui/Select'
import { Textarea, TextField } from '@/components/ui/TextField'
import { UrlFieldProblem } from '@/components/UrlFieldProblem'
import { clustersApi, type ClusterMarkColor, type ClusterMeta, type ClusterPatch } from '@/services/api/clusters'
import ClusterMarkFields from '@/components/ClusterMarkFields'
import { markOf, markPatch, markProblem } from '@/components/clusterMarkStyle'
import { api } from '@/services/api'
import { useConnectionCheck } from './useConnectionCheck'
import type { ClusterFeatures, LogSearchStatus, PrometheusStatus } from '@/services/api/types'
import { failureText } from '@/utils/failureText'
import { useConfirm } from '@/services/confirm'
import { notComparedOf } from './kubeconfigNotCompared'
import { urlProblem } from '@/utils/urlField'
import { authWouldMove } from '@/utils/storeAddress'
import { addressChanged } from './addressChanged'
import { NAME_MAX } from '@/utils/nameLimits'
import { clearCreated } from '@/services/createdNoticeStore'
import { SaveFailure } from '@/components/SaveFailure'
import { savedGroups, type SavedGroup } from './savedGroups'
import TraceStoreFields from './TraceStoreFields'
import LabelNamesFields from './LabelNamesFields'
import { formOf, labelNamesPatch, labelProblems, type LabelNamesForm, type LabelSignal } from './labelNamesForm'
import PrepareClusterPanel from './PrepareClusterPanel'
import { useTraceStoreForm } from './traceStoreService'
import { editBlock, EDIT_BLOCK_TEXT } from './editBlocked'
import { effectiveLogStoreKind,initialLogStore, logStorePatch, logStoreServiceProblem, type LogStoreKind } from './logStoreService'
import { Divider } from '@/components/ui/Divider'

// Edit a registered cluster: rename, (external only) rotate its kubeconfig
// when credentials change, and name an external Prometheus source and the
// cluster's own log store. The
// cluster id and all per-cluster RBAC grants are kept — the backend rejects a
// kubeconfig that points at a different physical cluster (kube-system UID
// mismatch). The Prometheus auth value is write-only: the dialog only knows
// whether one is stored.
interface Props {
  cluster: ClusterMeta
  onClose: () => void
  onSaved: (name: string, groups: SavedGroup[]) => void
  // closes the window and reads the clusters again, after the server refused a changed address
  onReread?: () => void
}

type AuthType = 'keep' | 'none' | 'bearer' | 'basic'

// namespace/service:port[/path] — the server checks the same (services/pkg/cluster ParsePrometheusService).
const PROM_SERVICE_RE = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?\/[a-z0-9]([-a-z0-9]*[a-z0-9])?:[0-9]{1,5}(\/[A-Za-z0-9._~-]+)*$/

export default function EditClusterDialog({ cluster, onClose, onSaved, onReread }: Props) {
  const { t } = useTranslation()
  const tr = (k: string, d: string, opts?: Record<string, unknown>) => t(k, { defaultValue: d, ...opts })
  const isSelf = cluster.is_self_cluster || cluster.mode === 'in_cluster'
  // Reads the features the app already holds (Layout asks for them); enabled: false, so the dialog sends no request of its own.
  const { currentCluster } = useCluster()
  const { data: features } = useQuery<ClusterFeatures>({ queryKey: ['cluster-features', currentCluster], queryFn: () => api.getClusterFeatures(), enabled: false })
  const initialLs = initialLogStore(cluster.log_search_url ?? '', cluster.log_search_service ?? '')
  const [lsKind, setLsKind] = useState<LogStoreKind>(initialLs.kind)
  const trace = useTraceStoreForm(cluster)
  const defaultKind = features?.logSearch?.defaultBackend ?? 'loki'
  const vl = effectiveLogStoreKind(lsKind, features?.logSearch?.defaultBackend) === 'victorialogs'

  const [names, setNames] = useState<LabelNamesForm>(() => formOf(cluster.label_names))
  // the log names are those of the kind of store this cluster's logs are read from: the one picked in Log search, else the deployment's
  const namesKind = effectiveLogStoreKind(lsKind, features?.logSearch?.defaultBackend)
  const nameProblems = labelProblems(names, namesKind)
  const namesPatch = labelNamesPatch(cluster.label_names, names, namesKind)
  const namesShown: Record<LabelSignal, boolean> = {
    logs: !!features?.logSearch?.enabled || !!cluster.label_names?.logs || initialLs.url !== '' || initialLs.service !== '',
    traces: !!features?.traceStore?.enabled || !!cluster.label_names?.traces,
    profiles: !!features?.profileStore?.enabled || !!cluster.label_names?.profiles,
    metrics: !!features?.prometheus?.enabled || !!cluster.label_names?.metrics,
  }

  const [showRbac, setShowRbac] = useState(false)
  const [displayName, setDisplayName] = useState(cluster.display_name)
  const [markColor, setMarkColor] = useState<ClusterMarkColor | ''>(markOf(cluster.display_mark)?.color ?? '')
  const [markLabel, setMarkLabel] = useState(markOf(cluster.display_mark)?.label ?? '')
  const [kubeconfig, setKubeconfig] = useState('')
  const [promService, setPromService] = useState(cluster.prometheus_service ?? '')
  const [promUrl, setPromUrl] = useState(cluster.prometheus_url ?? '')
  const [promLabel, setPromLabel] = useState(cluster.prometheus_cluster_label ?? '')
  const [promTenant, setPromTenant] = useState(cluster.prometheus_tenant ?? '')
  const [authType, setAuthType] = useState<AuthType>(cluster.prometheus_auth ? 'keep' : 'none')
  const [token, setToken] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [saving, setSaving] = useState(false)
  // the label name the store's last check named, for the hints
  const [promLabelName, setPromLabelName] = useState<string>()
  const [lsLabelName, setLsLabelName] = useState<string>()
  const [lsUrl, setLsUrl] = useState(initialLs.url)
  const [lsService, setLsService] = useState(initialLs.service)
  const [lsTenant, setLsTenant] = useState(cluster.log_search_tenant ?? '')
  const [lsLabel, setLsLabel] = useState(cluster.log_search_cluster_label ?? '')
  const [lsAuthType, setLsAuthType] = useState<AuthType>(cluster.log_search_auth ? 'keep' : 'none')
  const [lsToken, setLsToken] = useState('')
  const [lsUsername, setLsUsername] = useState('')
  const [lsPassword, setLsPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  // the server holds another address than this window shows: nothing more is saved from it
  const [moved, setMoved] = useState(false)
  const confirm = useConfirm()

  const onFile = async (f: File) => setKubeconfig(await f.text())

  const markChange = markPatch(cluster.display_mark, markColor, markLabel)
  const authChanged = authType !== (cluster.prometheus_auth ? 'keep' : 'none')
  const authComplete = authType === 'bearer' ? token.trim() !== '' : authType === 'basic' ? username !== '' && password !== '' : true
  const serviceValid = promService.trim() === '' || PROM_SERVICE_RE.test(promService.trim())
  const promUrlProblem = urlProblem(promUrl, { noQuery: true })
  const lsUrlProblem = urlProblem(lsUrl, { noQuery: true })
  const lsAuthChanged = lsAuthType !== (cluster.log_search_auth ? 'keep' : 'none')
  const lsAuthComplete = lsAuthType === 'bearer' ? lsToken.trim() !== '' : lsAuthType === 'basic' ? lsUsername !== '' && lsPassword !== '' : true
  const promAuthMoved = authType === 'keep' && authWouldMove(cluster.prometheus_url ?? '', promUrl, !!cluster.prometheus_auth)
  const lsAuthMoved = lsAuthType === 'keep' && authWouldMove(cluster.log_search_url ?? '', lsUrl, !!cluster.log_search_auth)
  const lsServiceProblem = logStoreServiceProblem(lsService, lsUrl, lsAuthType)
  const lsStorePatch = logStorePatch(
    { url: cluster.log_search_url ?? '', service: cluster.log_search_service ?? '' },
    { kind: lsKind, url: lsUrl, service: lsService },
  )
  const dirty =
    displayName.trim() !== cluster.display_name ||
    kubeconfig.trim() !== '' ||
    promService.trim() !== (cluster.prometheus_service ?? '') ||
    promUrl.trim() !== (cluster.prometheus_url ?? '') ||
    promLabel.trim() !== (cluster.prometheus_cluster_label ?? '') ||
    promTenant.trim() !== (cluster.prometheus_tenant ?? '') ||
    authChanged ||
    Object.keys(lsStorePatch).length > 0 ||
    lsTenant.trim() !== (cluster.log_search_tenant ?? '') ||
    lsLabel.trim() !== (cluster.log_search_cluster_label ?? '') ||
    lsAuthChanged ||
    trace.dirty ||
    namesPatch !== undefined ||
    markChange.display_mark !== undefined
  const canSave =
    displayName.trim() !== '' && dirty && !markProblem(markColor, markLabel) && authComplete && lsAuthComplete && serviceValid && !promUrlProblem && !lsUrlProblem && !lsServiceProblem && !promAuthMoved && !lsAuthMoved && trace.valid && nameProblems.length === 0 && !saving

  const block = editBlock({ nameFilled: displayName.trim() !== '', authComplete, serviceValid, promUrlProblem, lsAuthComplete, lsUrlProblem, lsServiceProblem, traceValid: trace.valid, labelNamesValid: nameProblems.length === 0, promAuthMoved, lsAuthMoved })

  const save = async () => {
    setSaving(true)
    setError(null)
    clearCreated()
    try {
      const patch: ClusterPatch = {}
      if (displayName.trim() !== cluster.display_name) patch.display_name = displayName.trim()
      if (kubeconfig.trim() !== '') patch.kubeconfig = kubeconfig
      if (promService.trim() !== (cluster.prometheus_service ?? '')) patch.prometheus_service = promService.trim()
      if (promUrl.trim() !== (cluster.prometheus_url ?? '')) patch.prometheus_url = promUrl.trim()
      if (promLabel.trim() !== (cluster.prometheus_cluster_label ?? '')) patch.prometheus_cluster_label = promLabel.trim()
      if (promTenant.trim() !== (cluster.prometheus_tenant ?? '')) patch.prometheus_tenant = promTenant.trim()
      if (authType === 'none' && cluster.prometheus_auth) patch.prometheus_auth = { type: 'none' }
      if (authType === 'bearer') patch.prometheus_auth = { type: 'bearer', token: token.trim() }
      if (authType === 'basic') patch.prometheus_auth = { type: 'basic', username, password }
      if (authType === 'bearer' || authType === 'basic') patch.prometheus_url_seen = cluster.prometheus_url ?? ''
      Object.assign(patch, lsStorePatch, trace.patch)
      if (namesPatch) patch.label_names = namesPatch
      Object.assign(patch, markChange)
      if (lsTenant.trim() !== (cluster.log_search_tenant ?? '')) patch.log_search_tenant = lsTenant.trim()
      if (lsLabel.trim() !== (cluster.log_search_cluster_label ?? '')) patch.log_search_cluster_label = lsLabel.trim()
      if (lsAuthType === 'none' && cluster.log_search_auth) patch.log_search_auth = { type: 'none' }
      if (lsAuthType === 'bearer') patch.log_search_auth = { type: 'bearer', token: lsToken.trim() }
      if (lsAuthType === 'basic') patch.log_search_auth = { type: 'basic', username: lsUsername, password: lsPassword }
      if (lsAuthType === 'bearer' || lsAuthType === 'basic') patch.log_search_url_seen = cluster.log_search_url ?? ''
      try {
        await clustersApi.updateCluster(cluster.id, patch)
      } catch (e: unknown) {
        const unsure = notComparedOf(e)
        if (!unsure) throw e
        const id = cluster.id
        const yes = await confirm({
          title: t('cluster.edit.notCompared.title'),
          message: [
            t('cluster.edit.notCompared.message', { id }),
            ...unsure.unread.map((which) => t(`cluster.edit.notCompared.${which}`)),
            t('cluster.edit.notCompared.servers', { registered: unsure.registeredServer || '—', next: unsure.newServer || '—' }),
            ...(unsure.registeredAs ? [t('cluster.edit.notCompared.registeredAs', { other: unsure.registeredAs })] : []),
          ].join(' '),
          warning: t('cluster.edit.notCompared.warning', { id }),
          confirmLabel: t('cluster.edit.notCompared.confirm'),
          danger: true,
        })
        if (!yes) {
          setError(t('cluster.edit.notCompared.cancelled'))
          return
        }
        await clustersApi.updateCluster(cluster.id, { ...patch, accept_uncompared_kubeconfig: true })
      }
      onSaved(patch.display_name ?? cluster.display_name, savedGroups(patch))
    } catch (e: unknown) {
      const changed = addressChanged(e)
      setMoved(changed)
      const replaced = changed && (e as { response?: { data?: { kubeconfig_replaced?: string } } }).response?.data?.kubeconfig_replaced === 'true'
      setError(replaced ? tr('cluster.edit.addressChangedKubeconfigSaved', 'The new kubeconfig was saved, but the address changed meanwhile and the rest was not. Read the cluster again, then check the address before entering the credentials.')
        : changed ? tr('cluster.edit.addressChanged', 'The address changed meanwhile and nothing was saved. Read the cluster again, then check the address before entering the credentials.') : failureText(e))
    } finally {
      setSaving(false)
    }
  }

  const promCheck = useConnectionCheck<PrometheusStatus>(
    JSON.stringify([promService, promUrl, promLabel, promTenant, authType, token, username, password]),
    promService.trim() !== (cluster.prometheus_service ?? '') ||
      promUrl.trim() !== (cluster.prometheus_url ?? '') ||
      promLabel.trim() !== (cluster.prometheus_cluster_label ?? '') ||
      promTenant.trim() !== (cluster.prometheus_tenant ?? '') ||
      authChanged,
    async () => {
      const s = await api.getPrometheusStatus(cluster.id)
      setPromLabelName(s.label_name)
      return s
    },
    (e) => ({ available: false, source: 'none', message: failureText(e) }),
  )
  const lsCheck = useConnectionCheck<LogSearchStatus>(
    JSON.stringify([lsKind, lsUrl, lsService, lsTenant, lsLabel, lsAuthType, lsToken, lsUsername, lsPassword]),
    Object.keys(lsStorePatch).length > 0 ||
      lsTenant.trim() !== (cluster.log_search_tenant ?? '') ||
      lsLabel.trim() !== (cluster.log_search_cluster_label ?? '') ||
      lsAuthChanged,
    async () => {
      const s = await api.getLogSearchStatus(cluster.id)
      setLsLabelName(s.label_name)
      return s
    },
    (e) => ({ available: false, source: 'none', message: failureText(e) }),
  )
  const unsavedText = tr('cluster.edit.prometheus.checkUnsaved', 'These fields have values that are not saved. Save first, then check.')

  const lsStatusText = (s: LogSearchStatus) => {
    const state = s.available ? tr('cluster.edit.prometheus.ok', 'OK') : tr('cluster.edit.prometheus.fail', 'failed: {{message}}', { message: s.message ?? '' })
    if (s.via === 'service') return tr('cluster.edit.logSearch.resultService', "Service {{endpoint}} through the cluster's API server: {{state}}", { endpoint: s.endpoint, state })
    if (s.source === 'cluster') return tr('cluster.edit.logSearch.resultCluster', "This cluster's store {{endpoint}}: {{state}}", { endpoint: s.endpoint, state })
    if (s.source === 'global') return tr('cluster.edit.logSearch.resultGlobal', 'Deployment store {{endpoint}}: {{state}}', { endpoint: s.endpoint, state })
    return tr('cluster.edit.logSearch.resultNone', 'No log store: {{message}}', { message: s.message ?? '' })
  }

  const statusText = (s: PrometheusStatus) => {
    const text = statusBody(s)
    return s.flavor === 'victoriametrics' ? `${text} · VictoriaMetrics` : text
  }
  const statusBody = (s: PrometheusStatus) => {
    if (s.source === 'external') {
      return tr('cluster.edit.prometheus.resultExternal', 'External store {{endpoint}}: {{state}}', {
        endpoint: s.endpoint,
        state: s.available ? tr('cluster.edit.prometheus.ok', 'OK') : tr('cluster.edit.prometheus.fail', 'failed: {{message}}', { message: s.message ?? '' }),
      })
    }
    if (s.source === 'proxy' && s.unverified && s.available && !s.unanswered) return tr('cluster.edit.prometheus.resultProxyRefused', "{{endpoint}}: the API server refused Kubeast's health check, so whether it answers is not checked", { endpoint: s.endpoint })
    if (s.source === 'proxy' && s.configured) {
      return tr('cluster.edit.prometheus.resultConfigured', 'Service {{endpoint}}: {{state}}', {
        endpoint: s.endpoint,
        state: s.available ? tr('cluster.edit.prometheus.ok', 'OK') : tr('cluster.edit.prometheus.fail', 'failed: {{message}}', { message: s.message ?? '' }),
      })
    }
    if (s.source === 'proxy' && s.unanswered) return tr('cluster.edit.prometheus.resultProxyDown', '{{endpoint}} was found and does not answer', { endpoint: s.endpoint })
    if (s.source === 'proxy') {
      const found = tr('cluster.edit.prometheus.resultProxy', 'Found inside the cluster: {{endpoint}}', { endpoint: s.endpoint })
      return s.others ? `${found}. ${tr('cluster.edit.prometheus.resultOthers', 'Other Services that also look like a Prometheus: {{n}}. Name the Service above to read another.', { n: s.others })}` : found
    }
    const message = s.reason ? tr(`cluster.edit.prometheus.reason.${s.reason}`, s.message ?? '') : (s.message ?? '')
    return tr('cluster.edit.prometheus.resultNone', 'No Prometheus: {{message}}', { message })
  }

  return (
    <Dialog
      size="md"
      body="scroll"
      title={`${tr('cluster.edit.title', 'Edit cluster')} — ${cluster.id}`}
      onClose={onClose}
      busy={saving}
      testId="edit-cluster-dialog"
      footerStart={error ? <SaveFailure text={error} /> : block ? <span role="status" data-testid="edit-blocked" className="text-fg-warning-contrast break-words">{t(EDIT_BLOCK_TEXT[block].key, { defaultValue: EDIT_BLOCK_TEXT[block].defaultValue })}</span> : undefined}
      footer={
        <>
          {moved && <ActionButton size="small" data-testid="edit-reread" onClick={onReread}>{tr('cluster.edit.readAgain', 'Read again')}</ActionButton>}
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={saving}>
            {tr('common.cancel', 'Cancel')}
          </ActionButton>
          <ActionButton size="small" variant="brandSolid" data-testid="edit-submit" onClick={save} disabled={!canSave || moved} loading={saving}>
            {tr('common.save', 'Save')}
          </ActionButton>
        </>
      }
    >
        <Field label={tr('cluster.register.displayName', 'Display name')}>
          {(ids) => (
            <TextField
              {...ids}
              data-testid="edit-name"
              value={displayName}
              maxLength={NAME_MAX}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full"
            />
          )}
        </Field>
        <ClusterMarkFields color={markColor} label={markLabel} onColor={setMarkColor} onLabel={setMarkLabel} />

        {!isSelf && (
          <>
            <Field
              className="relative mt-4"
              label={tr('cluster.edit.kubeconfig', 'Replace kubeconfig (optional)')}
              hint={tr('cluster.edit.sameClusterNote', 'A new kubeconfig must point to the same cluster — RBAC grants and chat history are preserved.')}
            >
              {(ids) => <>
                {/* accept="": a kubeconfig file often has no ending */}
                <div className="absolute -top-2.5 right-0">
                  <FilePicker kind="kubeconfig" variant="button" accept="" label={tr('cluster.register.upload', 'Upload')} onFile={onFile} />
                </div>
                <Textarea
                  {...ids}
                  mono
                  data-testid="edit-kubeconfig"
                  value={kubeconfig}
                  onChange={(e) => setKubeconfig(e.target.value)}
                  placeholder={tr('cluster.edit.kubeconfigHint', 'Leave blank to keep the current kubeconfig. Paste a new one to rotate credentials.')}
                  rows={7}
                  className="w-full"
                />
              </>}
            </Field>
          </>
        )}

        <Accordion
          className="mt-5"
          data-testid="edit-rbac"
          summaryProps={{ 'data-testid': 'edit-rbac-toggle' }}
          title={tr('cluster.edit.rbac.title', 'RBAC for this cluster')}
          description={isSelf ? (
            <span data-testid="edit-rbac-self">
              {tr('cluster.register.prepare.selfNote', 'The chart applies the RBAC to the cluster Kubeast runs in; there is nothing to prepare here.')}
            </span>
          ) : undefined}
          open={showRbac}
          onOpenChange={setShowRbac}
        >
          {!isSelf && showRbac && <PrepareClusterPanel idPrefix="edit-rbac-panel" />}
        </Accordion>

        <div className="mt-5" data-testid="edit-prometheus">
          <Divider className="mb-4" />
          <p className="text-sm font-semibold text-fg-neutral">{tr('cluster.edit.prometheus.title', 'Prometheus')}</p>
          <p className="mt-1 text-t1 text-fg-neutral-subtle">
            {tr('cluster.edit.prometheus.hint', 'Leave everything empty to find Prometheus inside the cluster. Name its Service if discovery cannot; for a central store (Thanos, Mimir, VictoriaMetrics, …) enter its URL and the value of this cluster\'s label.')}
          </p>
          <Field className="mt-3" label={tr('cluster.edit.prometheus.service', 'Service in the cluster')}>
            {(ids) => <>
              <TextField
                {...ids}
                data-testid="edit-prometheus-service"
                value={promService}
                onChange={(e) => setPromService(e.target.value)}
                placeholder="monitoring/prometheus:9090"
                className="w-full"
              />
              <p className={`mt-1 text-t1 ${serviceValid ? 'text-fg-neutral-subtle' : 'text-fg-critical'}`} data-testid="edit-prometheus-service-hint">
                {serviceValid
                  ? tr('cluster.edit.prometheus.serviceHint', 'namespace/service:port, with the path the API sits under if it has one (a VictoriaMetrics cluster: monitoring/vmselect-main:8481/select/0/prometheus). It is read through the API server. Leave empty to find Prometheus (or a single-node VictoriaMetrics) by label, then by name. A URL below takes precedence.')
                  : tr('cluster.edit.prometheus.serviceInvalid', 'Use namespace/service:port[/path], for example monitoring/prometheus:9090.')}
              </p>
              {promService.trim() === '' && promUrl.trim() === '' && promTenant.trim() !== '' && (
                <p className="mt-1 text-t1 text-fg-warning-contrast" data-testid="edit-prometheus-tenant-unused">
                  {tr('cluster.edit.prometheus.tenantNeedsUrl', 'A tenant is sent only with the URL below: set the URL, or leave the tenant empty.')}
                </p>
              )}
              {promService.trim() !== '' && promUrl.trim() === '' && (promLabel.trim() !== '' || promTenant.trim() !== '') && (
                <p className="mt-1 text-t1 text-fg-warning-contrast" data-testid="edit-prometheus-service-value">
                  {tr('cluster.edit.prometheus.serviceValue', 'A Service takes no cluster value and no tenant: they are not applied. Clear them, or name the store by its URL.')}
                </p>
              )}
            </>}
          </Field>
          <Field className="mt-3" label={tr('cluster.edit.prometheus.url', 'URL')}>
            {(ids) => <>
              <TextField
                {...ids}
                data-testid="edit-prometheus-url"
                value={promUrl}
                onChange={(e) => setPromUrl(e.target.value)}
                placeholder={tr('cluster.edit.prometheus.urlPlaceholder', 'https://metrics.example.com/prometheus')}
                className="w-full"
              />
              <UrlFieldProblem problem={promUrlProblem} testId="edit-prometheus-url-problem" />
            </>}
          </Field>
          <Field className="mt-3" label={tr('cluster.edit.prometheus.label', 'Cluster label value')}>
            {(ids) => <>
              <TextField
                {...ids}
                data-testid="edit-prometheus-label"
                value={promLabel}
                onChange={(e) => setPromLabel(e.target.value)}
                className="w-full"
              />
              <p className="mt-1 text-t1 text-fg-neutral-subtle">
                {tr('cluster.edit.prometheus.labelHint', 'The {{name}} label the store puts on this cluster\'s series. With a URL, here or chart-wide, every query gets {{name}}="value". A Service is read as it is, without the label. Leave empty when the store holds only this cluster.', { name: promLabelName ?? 'cluster' })}
              </p>
            </>}
          </Field>
          <Field className="mt-3" label={tr('cluster.edit.prometheus.tenant', 'Tenant (X-Scope-OrgID)')}>
            {(ids) => <>
              <TextField {...ids} data-testid="edit-prometheus-tenant" value={promTenant} onChange={(e) => setPromTenant(e.target.value)} className="w-full" />
              <p className="mt-1 text-t1 text-fg-neutral-subtle">{tr('cluster.edit.prometheus.tenantHint', 'For a Grafana Mimir with multi-tenancy on, sent with the URL above; tenants joined by | are read together when its tenant federation is on. Leave empty otherwise.')}</p>
            </>}
          </Field>
          <Field className="mt-3" label={tr('cluster.edit.prometheus.auth', 'Authentication')}>
            {(ids) => (
              <Select
                id={ids.id}
                wrap
                placement="auto"
                testId="edit-prometheus-auth"
                ariaLabel={tr('cluster.edit.prometheus.auth', 'Authentication')}
                value={authType}
                onChange={(v) => setAuthType(v as AuthType)}
                options={[
                  ...(cluster.prometheus_auth ? [{ value: 'keep', label: tr('cluster.edit.prometheus.authKeep', 'Set: kept unless changed'), disabled: promAuthMoved }] : []),
                  { value: 'none', label: cluster.prometheus_auth ? tr('cluster.edit.prometheus.authClear', 'Remove the stored credentials') : tr('cluster.edit.prometheus.authNone', 'None') },
                  { value: 'bearer', label: tr('cluster.edit.prometheus.authBearer', 'Bearer token') },
                  { value: 'basic', label: tr('cluster.edit.prometheus.authBasic', 'Basic (username / password)') },
                ]}
              />
            )}
          </Field>
          {promAuthMoved && <p data-testid="edit-prometheus-auth-moved" className="mt-1 text-t1 text-fg-warning-contrast">{tr('cluster.edit.authMoved', 'The address is at another scheme, host or port, where the stored credentials are not sent: enter them again or remove them.')}</p>}
          {authType === 'bearer' && (
            <>
              <Field className="mt-3" label={tr('cluster.edit.prometheus.token', 'Token')}>
                {(ids) => (
                  <TextField {...ids} data-testid="edit-prometheus-token" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} className="w-full" />
                )}
              </Field>
            </>
          )}
          {authType === 'basic' && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Field className="mt-3" label={tr('cluster.edit.prometheus.username', 'Username')}>
                  {(ids) => (
                    <TextField {...ids} data-testid="edit-prometheus-username" autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} className="w-full" />
                  )}
                </Field>
              </div>
              <div>
                <Field className="mt-3" label={tr('cluster.edit.prometheus.password', 'Password')}>
                  {(ids) => (
                    <TextField {...ids} data-testid="edit-prometheus-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className="w-full" />
                  )}
                </Field>
              </div>
            </div>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <ActionButton
              size="xsmall"
              data-testid="edit-prometheus-check"
              onClick={promCheck.check}
              disabled={promCheck.checking}
              loading={promCheck.checking}
              className="shrink-0"
            >
              <Activity className="h-3.5 w-3.5" />
              {promCheck.checking ? tr('cluster.edit.prometheus.checking', 'Checking…') : tr('cluster.edit.prometheus.check', 'Check connection')}
            </ActionButton>
            <span className="text-t1 text-fg-neutral-subtle">{tr('cluster.edit.prometheus.checkNote', 'The check uses the saved settings. Save first, then check changed values.')}</span>
          </div>
          {promCheck.answer && (
            <p role="status" data-testid="edit-prometheus-status" className={`mt-2 text-xs break-all ${promCheck.answer !== 'unsaved' && promCheck.answer.available && !promCheck.answer.unanswered ? 'text-fg-positive-contrast' : 'text-fg-warning-contrast'}`}>
              {promCheck.answer === 'unsaved' ? unsavedText : statusText(promCheck.answer)}
            </p>
          )}
        </div>

        {/* The cluster's own log store, before the deployment-wide features.logSearch. */}
        <div className="mt-5" data-testid="edit-logsearch">
          <Divider className="mb-4" />
          <p className="text-sm font-semibold text-fg-neutral">{tr('cluster.edit.logSearch.title', 'Log search')}</p>
          <p className="mt-1 text-t1 text-fg-neutral-subtle">
            {vl
              ? tr('cluster.edit.logSearch.hintVl', "Leave everything empty to search the deployment's log store (features.logSearch). Enter a URL when this cluster's logs live in another VictoriaLogs: it is used for this cluster only.")
              : tr('cluster.edit.logSearch.hint', "Leave everything empty to search the deployment's log store (features.logSearch). Enter a URL when this cluster's logs live in another Loki: it is used for this cluster only.")}
          </p>
          <Field className="mt-3" label={tr('cluster.edit.logSearch.kind', 'Log store kind')}>
            {(ids) => (
              <Select
                id={ids.id}
                wrap
                placement="auto"
                testId="edit-logsearch-kind"
                ariaLabel={tr('cluster.edit.logSearch.kind', 'Log store kind')}
                value={lsKind}
                onChange={(v) => setLsKind(v as LogStoreKind)}
                disabled={lsUrl.trim() === '' && lsService.trim() === ''}
                options={[
                  { value: '', label: tr('cluster.edit.logSearch.kindDefault', 'Deployment default ({{kind}})', { kind: defaultKind === 'victorialogs' ? 'VictoriaLogs' : 'Loki' }) },
                  { value: 'loki', label: tr('cluster.edit.logSearch.kindLoki', 'Loki') },
                  { value: 'victorialogs', label: tr('cluster.edit.logSearch.kindVl', 'VictoriaLogs') },
                ]}
              />
            )}
          </Field>
          <Field className="mt-3" label={tr('cluster.edit.logSearch.url', 'URL')}>
            {(ids) => <>
              <TextField
                {...ids}
                data-testid="edit-logsearch-url"
                value={lsUrl}
                onChange={(e) => setLsUrl(e.target.value)}
                placeholder={vl ? tr('cluster.edit.logSearch.urlPlaceholderVl', 'https://victorialogs.example.com') : tr('cluster.edit.logSearch.urlPlaceholder', 'https://loki.example.com')}
                className="w-full"
              />
              <UrlFieldProblem problem={lsUrlProblem} testId="edit-logsearch-url-problem" />
            </>}
          </Field>
          <Field className="mt-3" label={tr('cluster.edit.logSearch.service', 'Or a Service in the cluster')}>
            {(ids) => <>
              <TextField
                {...ids}
                data-testid="edit-logsearch-service"
                value={lsService}
                onChange={(e) => setLsService(e.target.value)}
                placeholder={vl ? tr('cluster.edit.logSearch.servicePlaceholderVl', 'victorialogs/victorialogs:9428') : 'loki/loki:3100'}
                className="w-full"
              />
              <p className={`mt-1 text-t1 ${lsServiceProblem ? 'text-fg-critical' : 'text-fg-neutral-subtle'}`} data-testid="edit-logsearch-service-hint">
                {lsServiceProblem === 'invalid'
                  ? (vl
                    ? tr('cluster.edit.logSearch.serviceInvalidVl', 'Use namespace/[https:]service:port[/path], for example victorialogs/victorialogs:9428.')
                    : tr('cluster.edit.logSearch.serviceInvalid', 'Use namespace/[https:]service:port[/path], for example loki/loki:3100.'))
                  : lsServiceProblem === 'withUrl'
                    ? tr('cluster.edit.logSearch.serviceWithUrl', 'Name the store by its URL or by its Service, not both: clear one of them.')
                    : lsServiceProblem === 'withAuth'
                      ? tr('cluster.edit.logSearch.serviceWithAuth', "A Service is read through the cluster's API server, which sends no credentials on: set Authentication to none.")
                      : vl
                        ? tr('cluster.edit.logSearch.serviceHintVl', "namespace/service:port, https: before the name for TLS (victorialogs/https:victorialogs:9428). It is read through the cluster's API server as the person searching. That person needs get on the Service's services/proxy. Its VictoriaLogs holds this cluster's logs.")
                        : tr('cluster.edit.logSearch.serviceHint', "namespace/service:port, https: before the name for TLS (loki/https:loki-gateway:443). It is read through the cluster's API server as the person searching. That person needs get on the Service's services/proxy. Its Loki holds this cluster's logs.")}
              </p>
            </>}
          </Field>
          <Field className="mt-3" label={vl ? tr('cluster.edit.logSearch.tenantVl', 'Tenant (AccountID[:ProjectID])') : tr('cluster.edit.logSearch.tenant', 'Tenant (X-Scope-OrgID)')}>
            {(ids) => <>
              <TextField {...ids} data-testid="edit-logsearch-tenant" value={lsTenant} onChange={(e) => setLsTenant(e.target.value)} className="w-full" />
              <p className="mt-1 text-t1 text-fg-neutral-subtle">{vl ? tr('cluster.edit.logSearch.tenantHintVl', 'For VictoriaLogs with tenants: AccountID, or AccountID:ProjectID (numbers). Empty = 0:0.') : tr('cluster.edit.logSearch.tenantHint', 'For a multi-tenant Loki. Leave empty otherwise.')}</p>
            </>}
          </Field>
          <Field className="mt-3" label={tr('cluster.edit.logSearch.label', 'Cluster label value')}>
            {(ids) => <>
              <TextField {...ids} data-testid="edit-logsearch-label" value={lsLabel} onChange={(e) => setLsLabel(e.target.value)} className="w-full" />
              <p className="mt-1 text-t1 text-fg-neutral-subtle">
                {tr('cluster.edit.logSearch.labelHint', 'The {{name}} label this cluster\'s streams carry in that store. Every query gets {{name}}="value". Leave empty when the store holds only this cluster.', { name: lsLabelName || 'k8s_cluster_name' })}
              </p>
            </>}
          </Field>
          <Field className="mt-3" label={tr('cluster.edit.logSearch.auth', 'Authentication')}>
            {(ids) => (
              <Select
                id={ids.id}
                wrap
                placement="auto"
                testId="edit-logsearch-auth"
                ariaLabel={tr('cluster.edit.logSearch.auth', 'Authentication')}
                value={lsAuthType}
                onChange={(v) => setLsAuthType(v as AuthType)}
                options={[
                  ...(cluster.log_search_auth ? [{ value: 'keep', label: tr('cluster.edit.prometheus.authKeep', 'Set: kept unless changed'), disabled: lsAuthMoved }] : []),
                  { value: 'none', label: cluster.log_search_auth ? tr('cluster.edit.prometheus.authClear', 'Remove the stored credentials') : tr('cluster.edit.prometheus.authNone', 'None') },
                  { value: 'bearer', label: tr('cluster.edit.prometheus.authBearer', 'Bearer token') },
                  { value: 'basic', label: tr('cluster.edit.prometheus.authBasic', 'Basic (username / password)') },
                ]}
              />
            )}
          </Field>
          {lsAuthMoved && <p data-testid="edit-logsearch-auth-moved" className="mt-1 text-t1 text-fg-warning-contrast">{tr('cluster.edit.authMoved', 'The address is at another scheme, host or port, where the stored credentials are not sent: enter them again or remove them.')}</p>}
          {lsAuthType === 'bearer' && (
            <>
              <Field className="mt-3" label={tr('cluster.edit.prometheus.token', 'Token')}>
                {(ids) => (
                  <TextField {...ids} data-testid="edit-logsearch-token" type="password" autoComplete="off" value={lsToken} onChange={(e) => setLsToken(e.target.value)} className="w-full" />
                )}
              </Field>
            </>
          )}
          {lsAuthType === 'basic' && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Field className="mt-3" label={tr('cluster.edit.prometheus.username', 'Username')}>
                  {(ids) => (
                    <TextField {...ids} data-testid="edit-logsearch-username" autoComplete="off" value={lsUsername} onChange={(e) => setLsUsername(e.target.value)} className="w-full" />
                  )}
                </Field>
              </div>
              <div>
                <Field className="mt-3" label={tr('cluster.edit.prometheus.password', 'Password')}>
                  {(ids) => (
                    <TextField {...ids} data-testid="edit-logsearch-password" type="password" autoComplete="new-password" value={lsPassword} onChange={(e) => setLsPassword(e.target.value)} className="w-full" />
                  )}
                </Field>
              </div>
            </div>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <ActionButton
              size="xsmall"
              data-testid="edit-logsearch-check"
              onClick={lsCheck.check}
              disabled={lsCheck.checking}
              loading={lsCheck.checking}
              className="shrink-0"
            >
              <Activity className="h-3.5 w-3.5" />
              {lsCheck.checking ? tr('cluster.edit.prometheus.checking', 'Checking…') : tr('cluster.edit.logSearch.check', 'Check connection')}
            </ActionButton>
            <span className="text-t1 text-fg-neutral-subtle">{tr('cluster.edit.prometheus.checkNote', 'The check uses the saved settings. Save first, then check changed values.')}</span>
          </div>
          {lsCheck.answer && (
            <p role="status" data-testid="edit-logsearch-status" className={`mt-2 text-xs break-all ${lsCheck.answer !== 'unsaved' && lsCheck.answer.available ? 'text-fg-positive-contrast' : 'text-fg-warning-contrast'}`}>
              {lsCheck.answer === 'unsaved' ? unsavedText : lsStatusText(lsCheck.answer)}
            </p>
          )}
        </div>

        {features?.traceStore?.enabled && <TraceStoreFields form={trace} />}

        <LabelNamesFields form={names} setForm={setNames} shown={namesShown} problems={nameProblems} defaultKind={namesKind} startOpen={!!cluster.label_names} />
    </Dialog>
  )
}
