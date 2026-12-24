import { CheckCircle2, Database } from '@/components/ui/icons'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import FilePicker from '@/components/ui/FilePicker'
import { SelectBox, SelectBoxGroup } from '@/components/ui/SelectBox'
import { Textarea } from '@/components/ui/TextField'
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
        <Badge icon={<span className="h-2 w-2 rounded-full bg-bg-brand-solid-muted" />}>
          {tr('setup.badge', 'Initial cluster setup')}
        </Badge>
        <h1 className="text-screen-title">
          {tr('setup.title', 'Connect a Kubernetes cluster')}
        </h1>
        <p className="text-sm text-fg-neutral-muted">
          {tr('setup.subtitle', 'Choose the cluster to manage.')}
        </p>
      </div>

      {/* mode selector */}
      <SelectBoxGroup className="md:grid-cols-2">
        <SelectBox
          testId="setup-option-in-cluster"
          selected={mode === 'in_cluster'}
          onSelect={() => !inClusterOff && setMode('in_cluster')}
          disabled={inClusterOff}
          media={<CheckCircle2 className="h-4 w-4 shrink-0 text-fg-brand" />}
          title={tr('setup.option.incluster.title', 'Use this cluster')}
          description={inClusterOff
            ? tr('cluster.register.selfDockerDisabled', 'Not available in docker mode.')
            : tr('setup.option.incluster.desc', 'Manage the cluster where this solution is installed.')}
        />
        <SelectBox
          selected={mode === 'external'}
          onSelect={() => setMode('external')}
          media={<Database className="h-4 w-4 shrink-0 text-fg-neutral-muted" />}
          title={tr('setup.option.external.title', 'Connect external cluster')}
          description={tr('setup.option.external.desc', 'Provide a kubeconfig to connect another cluster.')}
        />
      </SelectBoxGroup>

      {/* kubeconfig input */}
      {mode === 'external' && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm font-semibold">
              {tr('setup.external.title', 'Kubeconfig')}
            </div>
            <FilePicker
              kind="kubeconfig"
              variant="button"
              accept=".yaml,.yml,.conf,.txt"
              label={tr('setup.external.upload', 'Upload file')}
              onFile={handleFileUpload}
            />
          </div>
          <Textarea
            className="mt-3 h-48 w-full"
            placeholder={tr('setup.external.placeholder', 'Paste kubeconfig content here…')}
            value={kubeconfigText}
            onChange={(e) => setKubeconfigText(e.target.value)}
          />
        </Card>
      )}

      {/* error */}
      {error && (
        <Callout tone="critical" className="text-xs">
          {error}
        </Callout>
      )}

      {/* submit */}
      <div className="flex justify-end">
        <ActionButton
          variant="brandSolid"
          size="large"
          onClick={onSubmit}
          progressWords loading={isBusy}
          disabled={!canSubmit || isBusy || isLoadingStatus}
        >
          {isBusy
            ? tr('setup.submitLoading', 'Applying…')
            : tr('setup.submit', 'Continue')}
        </ActionButton>
      </div>
    </div>
  )
}
