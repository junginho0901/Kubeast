import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Upload, CheckCircle, XCircle, Loader2 } from 'lucide-react'

import { ModalFrame } from '@/components/ModalFrame'
import { clearCreated } from '@/services/createdNoticeStore'
import { SaveFailure } from '@/components/SaveFailure'
import { UrlFieldProblem } from '@/components/UrlFieldProblem'
import { modalButton } from '@/components/modalStyles'
import { clustersApi, type ConnectionResult } from '@/services/api/clusters'
import { failureText } from '@/utils/failureText'
import { urlProblem } from '@/utils/urlField'
import { NAME_MAX } from '@/utils/nameLimits'
import PrepareClusterPanel from './PrepareClusterPanel'
import RegisterCodeTab from './RegisterCodeTab'

interface Props {
  onClose: () => void
  // clusterId is given for a cluster registered from the CLI tab, so the page can open its Check
  onRegistered: (name: string, clusterId?: string) => void
}

type Tab = 'external' | 'self' | 'cli'

// Register a cluster (step 11). external = paste/upload a kubeconfig, test the
// connection, then register. self = register the in-cluster ServiceAccount
// (k8s deployment mode only). Registration is rollout-free — usable at once.
export default function RegisterClusterDialog({ onClose, onRegistered }: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string) => t(key, { defaultValue: fallback })

  const [tab, setTab] = useState<Tab>('external')
  const [displayName, setDisplayName] = useState('')
  const [kubeconfig, setKubeconfig] = useState('')
  const [apiServerURL, setApiServerURL] = useState('')
  const [test, setTest] = useState<ConnectionResult | null>(null)
  const [testing, setTesting] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const { data: deployment } = useQuery({
    queryKey: ['deployment-mode'],
    queryFn: () => clustersApi.getDeploymentMode(),
    staleTime: 5 * 60_000,
  })
  const selfDisabled = deployment?.mode === 'docker'
  // the CLI tab exists only where the server says the registration codes are on; off (or not yet known) the window is what it was
  const codesOn = deployment?.clusterRegisterCodes === true
  const [showPrepare, setShowPrepare] = useState(false)
  const [nameLocked, setNameLocked] = useState(false)
  const activeTab: Tab = tab === 'cli' && !codesOn ? 'external' : tab

  const onPickFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    file.text().then((txt) => {
      setKubeconfig(txt)
      setTest(null)
    })
  }

  const runTest = async () => {
    setTesting(true)
    setError(null)
    try {
      setTest(await clustersApi.validateCluster(kubeconfig))
    } catch (e) {
      setTest({ healthy: false, message: failureText(e) })
    } finally {
      setTesting(false)
    }
  }

  const apiServerProblem = urlProblem(apiServerURL, { hostPort: true })
  const canRegister =
    displayName.trim() !== '' &&
    (tab === 'self' ? !selfDisabled : kubeconfig.trim() !== '' && test?.healthy === true && !apiServerProblem)

  const register = async () => {
    setSubmitting(true)
    setError(null)
    clearCreated()
    try {
      const made = await clustersApi.registerCluster(
        tab === 'self'
          ? { mode: 'self', display_name: displayName.trim() }
          : {
              mode: 'external',
              display_name: displayName.trim(),
              kubeconfig,
              api_server_url: apiServerURL.trim() || undefined,
            },
      )
      onRegistered(made?.display_name || displayName.trim())
    } catch (e) {
      setError(failureText(e))
    } finally {
      setSubmitting(false)
    }
  }

  const tabClass = (active: boolean) =>
    `px-4 py-2 text-sm font-medium border-b-2 ${
      active ? 'border-primary-500 text-ink' : 'border-transparent text-slate-400 hover:text-slate-200'
    }`

  return (
    <ModalFrame
      size="md"
      body="scroll"
      title={tr('cluster.register.title', 'Register cluster')}
      onClose={onClose}
      busy={submitting}
      testId="register-cluster-dialog"
      footerStart={error ? <SaveFailure text={error} /> : undefined}
      footer={
        <>
          <button type="button" onClick={onClose} className={modalButton.cancel} disabled={submitting}>
            {tr('common.cancel', 'Cancel')}
          </button>
          {activeTab !== 'cli' && (
            <button type="button" data-testid="register-submit" onClick={register} disabled={!canRegister || submitting} className={modalButton.primary}>
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              {tr('cluster.register.submit', 'Register')}
            </button>
          )}
        </>
      }
    >
        <div className="flex gap-2 border-b border-slate-700">
          <button type="button" data-testid="register-tab-external" className={tabClass(activeTab === 'external')} onClick={() => setTab('external')} disabled={nameLocked}>
            {tr('cluster.register.external', 'External')}
          </button>
          <button
            type="button"
            data-testid="register-tab-self"
            className={tabClass(tab === 'self')}
            onClick={() => !selfDisabled && setTab('self')}
            disabled={selfDisabled || nameLocked}
            title={selfDisabled ? tr('cluster.register.selfDockerDisabled', 'Not available in docker mode') : ''}
          >
            {tr('cluster.register.self', 'This cluster (self)')}
          </button>
          {codesOn && (
            <button type="button" data-testid="register-tab-cli" className={tabClass(activeTab === 'cli')} onClick={() => setTab('cli')}>
              {tr('cluster.register.cli.tab', 'CLI')}
            </button>
          )}
        </div>

        <div className="py-4 space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-400 mb-1">
              {tr('cluster.register.displayName', 'Display name')}
            </label>
            <input
              data-testid="register-name"
              value={displayName}
              maxLength={NAME_MAX}
              onChange={(e) => setDisplayName(e.target.value)}
              disabled={nameLocked}
              placeholder="prod-seoul"
              className="w-full rounded-lg bg-slate-900 border border-control px-3 py-2 text-sm text-ink focus:outline-hidden focus:ring-2 focus:ring-primary-500"
            />
          </div>

          {activeTab === 'cli' ? (
            <RegisterCodeTab displayName={displayName} onLocked={setNameLocked} onRegistered={onRegistered} />
          ) : activeTab === 'external' ? (
            <>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-semibold text-slate-400">kubeconfig</label>
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    className="flex items-center gap-1 text-xs text-primary-400 hover:text-primary-300"
                  >
                    <Upload className="w-3 h-3" />
                    {tr('cluster.register.upload', 'Upload')}
                  </button>
                  <input ref={fileRef} type="file" accept=".yaml,.yml,.conf" className="hidden" onChange={onPickFile} />
                </div>
                <textarea
                  value={kubeconfig}
                  onChange={(e) => {
                    setKubeconfig(e.target.value)
                    setTest(null)
                  }}
                  rows={8}
                  placeholder="apiVersion: v1&#10;kind: Config&#10;..."
                  className="w-full rounded-lg bg-slate-900 border border-control px-3 py-2 text-xs font-mono text-ink focus:outline-hidden focus:ring-2 focus:ring-primary-500"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  {tr(
                    'cluster.register.execHint',
                    'EKS: register an exec kubeconfig (aws-iam-authenticator) with no static credentials; only allow-listed plugins run.',
                  )}
                </p>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1">
                  {tr('cluster.register.apiServerOptional', 'API server URL (optional)')}
                </label>
                <input
                  data-testid="register-api-server"
                  value={apiServerURL}
                  onChange={(e) => setApiServerURL(e.target.value)}
                  placeholder={tr('cluster.register.apiServerPlaceholder', 'Empty = the server in the kubeconfig')}
                  className="w-full rounded-lg bg-slate-900 border border-control px-3 py-2 text-sm text-ink focus:outline-hidden focus:ring-2 focus:ring-primary-500"
                />
                <UrlFieldProblem problem={apiServerProblem} testId="register-api-server-problem" />
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={runTest}
                  disabled={kubeconfig.trim() === '' || testing}
                  className="flex items-center gap-2 rounded-lg border border-slate-600 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-700/40 disabled:opacity-50"
                >
                  {testing && <Loader2 className="w-4 h-4 animate-spin" />}
                  {tr('cluster.register.test', 'Test connection')}
                </button>
                {test && (
                  <span role="status" data-testid="register-test-result" className={`flex items-center gap-1 text-sm min-w-0 break-all ${test.healthy ? 'text-green-400' : 'text-red-400'}`}>
                    {test.healthy ? <CheckCircle className="w-4 h-4 shrink-0" /> : <XCircle className="w-4 h-4 shrink-0" />}
                    <span className="break-words">{test.healthy ? test.server_version || 'OK' : test.message || tr('cluster.register.testFailed', 'Failed')}</span>
                  </span>
                )}
              </div>
              <div>
                <button type="button" data-testid="register-prepare-toggle" aria-expanded={showPrepare} onClick={() => setShowPrepare((v) => !v)} className="text-xs text-primary-400 hover:text-primary-300">
                  {tr('cluster.register.prepare.title', 'Prepare the cluster')}
                </button>
                {showPrepare && (
                  <div className="mt-2">
                    <PrepareClusterPanel eks={test} idPrefix="register-prepare" />
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <p className="text-sm text-yellow-300/90 bg-yellow-900/20 border border-yellow-800/40 rounded-lg px-3 py-2">
                {tr(
                  'cluster.register.selfWarning',
                  'Registers the in-cluster ServiceAccount as a managed cluster — this may be a production cluster. Confirm the ServiceAccount permissions.',
                )}
              </p>
              <p className="text-[11px] text-slate-500" data-testid="register-self-rbac-note">
                {tr('cluster.register.prepare.selfNote', 'The chart applies the RBAC to the cluster Kubeast runs in; there is nothing to prepare here.')}
              </p>
            </>
          )}

        </div>
    </ModalFrame>
  )
}
