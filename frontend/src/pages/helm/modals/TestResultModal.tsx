import { useEffect, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { CheckCircle, XCircle } from '@/components/ui/icons'
import { Box } from '@/components/ui/Box'
import { Callout } from '@/components/ui/Callout'
import { Dialog } from '@/components/ui/Dialog'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { useAIContext } from '@/hooks/useAIContext'
import { api, type HelmTestResponse } from '@/services/api'
import { helmWriteFailure } from './writeFailure'

// Runs helm test on the release on mount, then renders a per-hook
// status list. Kept lean — this is a diagnostic surface, not a
// long-running pipeline view, so we don't stream hook logs.
export default function TestResultModal({
  namespace,
  name,
  onClose,
}: {
  namespace: string
  name: string
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [result, setResult] = useState<(HelmTestResponse & { hooks: NonNullable<HelmTestResponse['hooks']> }) | null>(null)
  const [error, setError] = useState<string | null>(null)

  const runMutation = useMutation({
    mutationFn: () => api.helm.test(namespace, name),
    // Go marshals an empty slice as JSON null, so coerce hooks to [] here
    // to keep the render paths from tripping over `null.length`.
    onSuccess: (data) => setResult({ ...data, hooks: data.hooks ?? [] }),
    // A hook that failed comes as a result (success false, with Helm's error); this is a test that never ran.
    onError: (err: any) => {
      setError(helmWriteFailure(err, 'test', t)?.text ?? err?.response?.data?.detail ?? err?.message ?? t('helmReleaseDetail.test.runFailed', 'Could not run the test. Try again.'))
    },
  })

  // Trigger on mount. Running helm test is itself a side-effect (spawns
  // test pods in the cluster), so we do it only when the user opens
  // the modal — never on background refetch. react-query's `mutate` is
  // referentially stable, so this runs once per mount.
  const { mutate: runTest } = runMutation
  useEffect(() => {
    runTest()
  }, [runTest])

  const running = runMutation.isPending

  useAIContext({
    source: 'HelmTestResult',
    summary: `Helm release ${namespace}/${name} test — ${running ? 'running' : result ? (result.success ? 'succeeded' : 'failed') : error ? 'failed' : 'waiting'}`,
    data: {
      release: name, namespace, running, success: result?.success, error: error ?? result?.error ?? undefined,
      hooks: result?.hooks.map((h) => ({ name: h.name, phase: h.phase, failed: h.failed, logs: h.logs?.slice(-1500) })),
    },
  }, [namespace, name, running, result, error])

  return (
    <Dialog
      size="mdl"
      title={t('helmReleaseDetail.test.title', { name })}
      subtitle={t('helmReleaseDetail.test.subtitle')}
      onClose={onClose}
      body="scroll"
      footer={null}
    >
      {running ? (
        <LoadingSection size={24} label={t('helmReleaseDetail.test.running')} />
      ) : result?.success && result.hooks.length === 0 ? (
        <Box padding="none" className="px-3 py-4 text-sm text-fg-neutral-muted">
          {t('helmReleaseDetail.test.noHooks')}
        </Box>
      ) : result ? (
        <div className="space-y-2">
          <Callout tone={result.success ? 'positive' : 'critical'}>
            {result.success
              ? t('helmReleaseDetail.test.passed')
              : t('helmReleaseDetail.test.failed')}
            {result.error && <div data-testid="helm-test-error" className="mt-1 text-xs break-words">{result.error}</div>}
          </Callout>
          {result.hooks.length > 0 && (
            <ul className="divide-y divide-stroke-neutral-muted text-sm">
              {result.hooks.map((h) => (
                <li key={h.name} className="flex items-center gap-3 px-3 py-2">
                  {h.failed ? (
                    <XCircle className="w-4 h-4 text-fg-critical shrink-0" />
                  ) : (
                    <CheckCircle className="w-4 h-4 text-fg-positive shrink-0" />
                  )}
                  <span className="text-fg-neutral min-w-0 break-all">{h.name}</span>
                  <span className="text-xs text-fg-neutral-muted ml-auto shrink-0">{h.phase}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : error ? (
        <Callout tone="critical">{error}</Callout>
      ) : null}
    </Dialog>
  )
}
