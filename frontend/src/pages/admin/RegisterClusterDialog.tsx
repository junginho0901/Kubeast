import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { CheckCircle, XCircle } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Dialog } from '@/components/ui/Dialog'
import { Field } from '@/components/ui/Field'
import FilePicker from '@/components/ui/FilePicker'
import { LinkButton } from '@/components/ui/LinkButton'
import { Tabs } from '@/components/ui/Tabs'
import { Textarea, TextField } from '@/components/ui/TextField'
import { clearCreated } from '@/services/createdNoticeStore'
import { SaveFailure } from '@/components/SaveFailure'
import { UrlFieldProblem } from '@/components/UrlFieldProblem'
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

  const onPickFile = (file: File) => {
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


  return (
    <Dialog
      size="md"
      body="scroll"
      title={tr('cluster.register.title', 'Register cluster')}
      onClose={onClose}
      busy={submitting}
      testId="register-cluster-dialog"
      footerStart={error ? <SaveFailure text={error} /> : undefined}
      footer={
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={submitting}>
            {tr('common.cancel', 'Cancel')}
          </ActionButton>
          {activeTab !== 'cli' && (
            <ActionButton size="small" variant="brandSolid" data-testid="register-submit" onClick={register} disabled={!canRegister || submitting} loading={submitting}>
              {tr('cluster.register.submit', 'Register')}
            </ActionButton>
          )}
        </>
      }
    >
        <Tabs<Tab>
          activation="manual"
          aria-label={tr('cluster.register.title', 'Register cluster')}
          semantics="pressed"
          value={activeTab}
          onValueChange={setTab}
          tabs={[
            { value: 'external', testId: 'register-tab-external', label: tr('cluster.register.external', 'External'), disabled: nameLocked },
            {
              value: 'self',
              testId: 'register-tab-self',
              label: tr('cluster.register.self', 'This cluster (self)'),
              disabled: selfDisabled || nameLocked,
              title: selfDisabled ? tr('cluster.register.selfDockerDisabled', 'Not available in docker mode.') : '',
            },
            ...(codesOn ? [{ value: 'cli' as const, testId: 'register-tab-cli', label: tr('cluster.register.cli.tab', 'CLI') }] : []),
          ]}
        />

        <div className="py-4 space-y-4">
          <Field label={tr('cluster.register.displayName', 'Display name')}>
            {(ids) => (
              <TextField
                {...ids}
                data-testid="register-name"
                value={displayName}
                maxLength={NAME_MAX}
                onChange={(e) => setDisplayName(e.target.value)}
                disabled={nameLocked}
                placeholder="prod-seoul"
                className="w-full"
              />
            )}
          </Field>

          {activeTab === 'cli' ? (
            <RegisterCodeTab displayName={displayName} onLocked={setNameLocked} onRegistered={onRegistered} />
          ) : activeTab === 'external' ? (
            <>
              <Field
                className="relative"
                label="kubeconfig"
                hint={tr(
                  'cluster.register.execHint',
                  'EKS: register an exec kubeconfig (aws-iam-authenticator) with no static credentials; only allow-listed plugins run.',
                )}
              >
                {(ids) => <>
                  <div className="absolute -top-2.5 right-0">
                    <FilePicker kind="kubeconfig" variant="button" label={tr('cluster.register.upload', 'Upload')} onFile={onPickFile} />
                  </div>
                  <Textarea
                    {...ids}
                    mono
                    value={kubeconfig}
                    onChange={(e) => {
                      setKubeconfig(e.target.value)
                      setTest(null)
                    }}
                    rows={8}
                    placeholder="apiVersion: v1&#10;kind: Config&#10;..."
                    className="w-full"
                  />
                </>}
              </Field>
              <Field label={tr('cluster.register.apiServerOptional', 'API server URL (optional)')}>
                {(ids) => <>
                  <TextField
                    {...ids}
                    data-testid="register-api-server"
                    value={apiServerURL}
                    onChange={(e) => setApiServerURL(e.target.value)}
                    placeholder={tr('cluster.register.apiServerPlaceholder', 'Empty = the server in the kubeconfig')}
                    className="w-full"
                  />
                  <UrlFieldProblem problem={apiServerProblem} testId="register-api-server-problem" />
                </>}
              </Field>
              <div className="flex flex-wrap items-center gap-3">
                <ActionButton
                  size="xsmall"
                  onClick={runTest}
                  disabled={kubeconfig.trim() === '' || testing}
                  loading={testing}
                >
                  {tr('cluster.register.test', 'Test connection')}
                </ActionButton>
                {test && (
                  <span role="status" data-testid="register-test-result" className={`flex items-center gap-1 text-sm min-w-0 break-all ${test.healthy ? 'text-fg-positive' : 'text-fg-critical'}`}>
                    {test.healthy ? <CheckCircle className="w-4 h-4 shrink-0" /> : <XCircle className="w-4 h-4 shrink-0" />}
                    <span className="break-words">{test.healthy ? test.server_version || 'OK' : test.message || tr('cluster.register.testFailed', 'Failed')}</span>
                  </span>
                )}
              </div>
              <div>
                <LinkButton size="xs" data-testid="register-prepare-toggle" aria-expanded={showPrepare} onClick={() => setShowPrepare((v) => !v)} className="min-h-6">
                  {tr('cluster.register.prepare.title', 'Prepare the cluster')}
                </LinkButton>
                {showPrepare && (
                  <div className="mt-2">
                    <PrepareClusterPanel eks={test} idPrefix="register-prepare" />
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <Callout tone="warning">
                {tr(
                  'cluster.register.selfWarning',
                  'Registers the in-cluster ServiceAccount as a managed cluster: this may be a production cluster. Confirm the ServiceAccount permissions.',
                )}
              </Callout>
              <p className="text-t1 text-fg-neutral-subtle" data-testid="register-self-rbac-note">
                {tr('cluster.register.prepare.selfNote', 'The chart applies the RBAC to the cluster Kubeast runs in; there is nothing to prepare here.')}
              </p>
            </>
          )}

        </div>
    </Dialog>
  )
}
