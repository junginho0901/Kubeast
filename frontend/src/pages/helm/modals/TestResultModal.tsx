import { useEffect, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { CheckCircle, Loader2, XCircle } from 'lucide-react'
import { ModalOverlay } from '@/components/ModalOverlay'
import { useAIContext } from '@/hooks/useAIContext'
import { api, type HelmTestResponse } from '@/services/api'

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
      setError(err?.response?.data?.detail ?? err?.message ?? t('helmReleaseDetail.test.runFailed', 'test failed'))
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
    <ModalOverlay onClose={onClose}>
      <div
        className="bg-slate-800 border border-hairline rounded-xl shadow-2xl p-5 w-full max-w-2xl max-h-[calc(100vh-2rem)] overflow-y-auto mx-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-lg font-semibold text-ink mb-1 break-words">
          {t('helmReleaseDetail.test.title', { name })}
        </h3>
        <p className="text-sm text-slate-400 mb-4">
          {t('helmReleaseDetail.test.subtitle')}
        </p>

        {running ? (
          <div className="flex items-center gap-2 py-8 justify-center text-slate-400">
            <Loader2 className="w-5 h-5 animate-spin" />
            <span className="text-sm">{t('helmReleaseDetail.test.running')}</span>
          </div>
        ) : result?.success && result.hooks.length === 0 ? (
          <div className="rounded-lg border border-hairline bg-slate-900/40 px-3 py-4 text-sm text-slate-300">
            {t('helmReleaseDetail.test.noHooks')}
          </div>
        ) : result ? (
          <div className="space-y-2">
            <div
              className={`rounded-lg px-3 py-2 text-sm ${
                result.success
                  ? 'bg-emerald-500/15 text-emerald-200 border border-emerald-500/30'
                  : 'bg-red-500/15 text-red-200 border border-red-500/30'
              }`}
            >
              {result.success
                ? t('helmReleaseDetail.test.passed')
                : t('helmReleaseDetail.test.failed')}
              {result.error && <div data-testid="helm-test-error" className="mt-1 text-xs break-words">{result.error}</div>}
            </div>
            {result.hooks.length > 0 && (
              <ul className="divide-y divide-hairline text-sm">
                {result.hooks.map((h) => (
                  <li key={h.name} className="flex items-center gap-3 px-3 py-2">
                    {h.failed ? (
                      <XCircle className="w-4 h-4 text-red-400 shrink-0" />
                    ) : (
                      <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0" />
                    )}
                    <span className="text-ink min-w-0 break-all">{h.name}</span>
                    <span className="text-xs text-slate-400 ml-auto shrink-0">{h.phase}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : error ? (
          <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200 break-words">
            {error}
          </div>
        ) : null}

        <div className="flex justify-end mt-4">
          <button
            type="button"
            onClick={onClose}
            disabled={running}
            className="btn btn-secondary h-9 text-sm disabled:opacity-50"
          >
            {t('helmReleaseDetail.test.close')}
          </button>
        </div>
      </div>
    </ModalOverlay>
  )
}
