import { CheckCircle2, Database, UploadCloud } from 'lucide-react'
import type { SetupMode } from './types'

interface SetupClusterPageProps {
  mode: SetupMode
  setMode: (mode: SetupMode) => void
  kubeconfigText: string
  setKubeconfigText: (text: string) => void
  error: string | null
  isApplying: boolean
  isBusy: boolean
  isLoadingStatus: boolean
  inClusterOff: boolean
  canSubmit: boolean
  onSubmit: () => void
  tr: (key: string, fallback: string) => string
}

export default function SetupClusterPage({
  mode,
  setMode,
  kubeconfigText,
  setKubeconfigText,
  error,
  isApplying,
  isBusy,
  isLoadingStatus,
  inClusterOff,
  canSubmit,
  onSubmit,
  tr,
}: SetupClusterPageProps) {
  const handleFileUpload = (file?: File | null) => {
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => setKubeconfigText(String(reader.result || ''))
    reader.readAsText(file)
  }

  return (
    <div
      className={`mx-auto w-full max-w-3xl space-y-8 transition-opacity duration-300 ${
        isApplying ? 'pointer-events-none opacity-40' : ''
      }`}
    >
      {/* header */}
      <div className="space-y-2">
        <div className="badge badge-neutral gap-2">
          <div className="h-2 w-2 rounded-full bg-primary-500" />
          {tr('setup.badge', 'Initial cluster setup')}
        </div>
        <h1 className="text-3xl font-semibold">
          {tr('setup.title', 'Connect a Kubernetes cluster')}
        </h1>
        <p className="text-sm text-slate-400">
          {tr('setup.subtitle', 'Choose the cluster to manage before signing in.')}
        </p>
      </div>

      {/* mode selector */}
      <div className="grid gap-4 md:grid-cols-2">
        <button
          type="button"
          data-testid="setup-option-in-cluster"
          onClick={() => !inClusterOff && setMode('in_cluster')}
          disabled={inClusterOff}
          data-chosen={mode === 'in_cluster'}
          className="choice-card p-4 text-left disabled:cursor-not-allowed disabled:opacity-50"
        >
          <div className="flex items-center gap-2 text-sm font-semibold">
            <CheckCircle2 className="h-4 w-4 text-primary-400" />
            {tr('setup.option.incluster.title', 'Use this cluster')}
          </div>
          <p className="mt-2 text-xs text-slate-200">
            {inClusterOff
              ? tr('cluster.register.selfDockerDisabled', 'Not available in docker mode')
              : tr('setup.option.incluster.desc', 'Manage the cluster where this solution is installed.')}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setMode('external')}
          data-chosen={mode === 'external'}
          className="choice-card p-4 text-left"
        >
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Database className="h-4 w-4 text-slate-400" />
            {tr('setup.option.external.title', 'Connect external cluster')}
          </div>
          <p className="mt-2 text-xs text-slate-200">
            {tr('setup.option.external.desc', 'Provide a kubeconfig to connect another cluster.')}
          </p>
        </button>
      </div>

      {/* kubeconfig input */}
      {mode === 'external' && (
        <div className="card">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm font-semibold">
              {tr('setup.external.title', 'Kubeconfig')}
            </div>
            <label className="btn-row cursor-pointer">
              <UploadCloud className="h-4 w-4" />
              {tr('setup.external.upload', 'Upload file')}
              <input
                type="file"
                accept=".yaml,.yml,.conf,.txt"
                className="hidden"
                onChange={(e) => handleFileUpload(e.target.files?.[0])}
              />
            </label>
          </div>
          <textarea
            className="field mt-3 h-48 w-full text-xs"
            placeholder={tr('setup.external.placeholder', 'Paste kubeconfig content here...')}
            value={kubeconfigText}
            onChange={(e) => setKubeconfigText(e.target.value)}
          />
        </div>
      )}

      {/* error */}
      {error && (
        <div className="callout callout-critical text-xs block">
          {error}
        </div>
      )}

      {/* submit */}
      <div className="flex justify-end">
        <button
          type="button"
          onClick={onSubmit}
          disabled={!canSubmit || isBusy || isLoadingStatus}
          className="btn btn-primary"
        >
          {isBusy
            ? tr('setup.submitLoading', 'Applying...')
            : tr('setup.submit', 'Continue')}
        </button>
      </div>
    </div>
  )
}
