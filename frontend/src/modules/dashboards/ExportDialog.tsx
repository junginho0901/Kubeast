import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import { saveBlob } from '@/hooks/useDownload'
import { dashboardsApi } from './api'
import { EXPORT_FORMATS, type ExportFormat } from './model'
import { errorText } from './variableState'
import { exportFileName, exportText } from './writes'

// The lines of the export shown in the window: the whole file goes to Download and Copy.
const PREVIEW_LINES = 200

function formatText(t: TFunction, f: ExportFormat): { name: string; hint: string } {
  switch (f) {
    case 'classic': return { name: t('dashboards.export.classic'), hint: t('dashboards.export.classicHint') }
    case 'classic-shared': return { name: t('dashboards.export.classicShared'), hint: t('dashboards.export.classicSharedHint') }
    case 'v2': return { name: t('dashboards.export.v2'), hint: t('dashboards.export.v2Hint') }
    case 'v2-shared': return { name: t('dashboards.export.v2Shared'), hint: t('dashboards.export.v2SharedHint') }
  }
}

// A dashboard written as Grafana takes it, in one of four forms (as it is, or for another Grafana with the values of
// this one taken out, in the classic model or as a schema v2 resource), with what the writing did beyond copying; it
// is saved as a file or copied. A form the dashboard cannot be written in says why.
export default function ExportDialog({ id, name, onClose }: { id: string; name: string; onClose: () => void }) {
  const { t } = useTranslation()
  const [format, setFormat] = useState<ExportFormat>('classic')
  const [copied, setCopied] = useState<'' | 'done' | 'failed'>('')
  const answer = useQuery({ queryKey: ['dashboards', 'export', id, format], queryFn: () => dashboardsApi.export(id, format), retry: false, staleTime: 30_000 })
  const text = answer.data ? exportText(answer.data.grafana) : ''
  const lines = text.split('\n')
  const status = (answer.error as { response?: { status?: number } } | null)?.response?.status

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied('done')
    } catch {
      setCopied('failed')
    }
  }

  return (
    <ModalFrame
      size="lg"
      body="scroll"
      title={t('dashboards.export.title')}
      onClose={onClose}
      testId="export-dialog"
      footerStart={copied === 'done' ? <span role="status">{t('dashboards.export.copied')}</span> : copied === 'failed' ? <span role="alert" className="text-notice-text-failed">{t('dashboards.export.copyFailed')}</span> : undefined}
      footer={(
        <>
          <button type="button" className={modalButton.cancel} onClick={onClose}>{t('common.close', { defaultValue: 'Close' })}</button>
          <button type="button" className={modalButton.cancel} onClick={() => void copy()} disabled={!answer.data} data-testid="export-copy">{t('dashboards.export.copy')}</button>
          <button type="button" className={modalButton.primary} onClick={() => saveBlob(new Blob([text], { type: 'application/json' }), exportFileName(name, format))} disabled={!answer.data} data-testid="export-download">{t('dashboards.export.download')}</button>
        </>
      )}
    >
      <div className="flex flex-col gap-3 pb-2">
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-ink">{t('dashboards.export.format')}</legend>
          {EXPORT_FORMATS.map((f) => {
            const x = formatText(t, f)
            return (
              <button
                key={f}
                type="button"
                aria-pressed={format === f}
                onClick={() => { setFormat(f); setCopied('') }}
                className="flex min-h-8 flex-col items-start rounded-lg border border-hairline bg-slate-800 px-3 py-1.5 text-left text-xs hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-primary-400"
                data-testid={`export-format-${f}`}
              >
                <span className="font-medium text-ink">{x.name}</span>
                <span className="text-slate-400">{x.hint}</span>
              </button>
            )
          })}
        </fieldset>

        {answer.isPending && <p className="text-xs text-notice-text-waiting">{t('dashboards.export.loading')}</p>}
        {answer.isError && (
          <p role="alert" className="text-xs text-notice-text-failed" data-testid="export-failed">
            {status === 409 ? t('dashboards.export.cannot', { reason: errorText(answer.error) }) : t('dashboards.export.failed', { reason: errorText(answer.error) })}
          </p>
        )}
        {answer.data && (
          <>
            <div className="flex flex-col gap-1 text-xs" data-testid="export-report">
              <p className="text-slate-400">{answer.data.report.inputs.length > 0 ? t('dashboards.export.inputs', { inputs: answer.data.report.inputs.join(', ') }) : t('dashboards.export.noInputs')}</p>
              {answer.data.report.adjusted.length > 0 && (
                <ul className="list-disc pl-5 text-slate-400">
                  {answer.data.report.adjusted.map((f, i) => <li key={`${f.path}-${i}`} className="[overflow-wrap:anywhere]"><code className="font-mono">{f.path}</code> {f.reason}</li>)}
                </ul>
              )}
            </div>
            <pre tabIndex={0} aria-label={t('dashboards.export.preview')} className="max-h-80 overflow-auto rounded-lg border border-hairline bg-slate-900 p-3 font-mono text-xs text-slate-100" data-testid="export-text">
              {lines.slice(0, PREVIEW_LINES).join('\n')}
            </pre>
            {lines.length > PREVIEW_LINES && <p className="text-xs text-slate-400">{t('dashboards.export.more', { count: lines.length - PREVIEW_LINES })}</p>}
          </>
        )}
      </div>
    </ModalFrame>
  )
}
