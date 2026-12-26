import { useState } from 'react'
import { EditorFrame } from '@/components/ui/EditorFrame'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { SelectBox } from '@/components/ui/SelectBox'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { Dialog } from '@/components/ui/Dialog'
import { ActionButton } from '@/components/ui/ActionButton'
import { saveBlob } from '@/hooks/useDownload'
import { dashboardsApi } from './api'
import { configMapOf } from './provisioned'
import { EXPORT_FORMATS, type ExportFormat } from './model'
import { errorText } from './variableState'
import { exportFileName, exportText } from './writes'
import { SnackbarNotice } from '@/components/ui/SnackbarNotice'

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
  const [told, tell] = useState<{ message: string; testId: string } | null>(null)
  const [format, setFormat] = useState<ExportFormat>('classic')
  const [copied, setCopied] = useState<'' | 'failed'>('')
  const answer = useQuery({ queryKey: ['dashboards', 'export', id, format], queryFn: () => dashboardsApi.export(id, format), retry: false, staleTime: 30_000 })
  const text = answer.data ? exportText(answer.data.grafana) : ''
  const lines = text.split('\n')
  const status = (answer.error as { response?: { status?: number } } | null)?.response?.status

  const [mapFailed, setMapFailed] = useState('')
  // the dashboard's own file, to be kept from files: one read of the document, and a download
  const asConfigMap = async () => {
    setMapFailed('')
    try {
      const map = configMapOf((await dashboardsApi.get(id)).dashboard)
      saveBlob(new Blob([map.yaml], { type: 'application/yaml' }), map.file)
    } catch (err) {
      setMapFailed(t('dashboards.export.failed', { reason: errorText(err) }))
    }
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied('')
      tell({ message: t('dashboards.export.copied'), testId: 'export-copied' })
    } catch {
      setCopied('failed')
    }
  }

  return (
    <Dialog
      size="lg"
      body="scroll"
      title={t('dashboards.export.title')}
      onClose={onClose}
      testId="export-dialog"
      footerStart={(
        <span className="flex flex-wrap items-center gap-2">
          <ActionButton size="small" onClick={() => void asConfigMap()} data-testid="export-configmap">{t('dashboards.provisioning.configMap')}</ActionButton>
          <span className="text-xs text-fg-neutral-muted" data-testid="export-configmap-note">{t('dashboards.provisioning.configMapNote')}</span>
          {(mapFailed || copied === 'failed') && <span role="alert" className="text-fg-critical">{mapFailed || t('dashboards.export.copyFailed')}</span>}
        </span>
      )}
      footer={(
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose}>{t('common.close', { defaultValue: 'Close' })}</ActionButton>
          <ActionButton size="small" className="hit-area-40" onClick={() => void copy()} disabled={!answer.data} data-testid="export-copy">{t('dashboards.export.copy')}</ActionButton>
          <ActionButton variant="brandSolid" size="small" onClick={() => saveBlob(new Blob([text], { type: 'application/json' }), exportFileName(name, format))} disabled={!answer.data} data-testid="export-download">{t('dashboards.export.download')}</ActionButton>
        </>
      )}
    >
      {told && <SnackbarNotice message={told.message} tone="positive" testId={told.testId} onShown={() => tell(null)} />}
      <div className="flex flex-col gap-3 pb-2">
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-fg-neutral">{t('dashboards.export.format')}</legend>
          {EXPORT_FORMATS.map((f) => {
            const x = formatText(t, f)
            return <SelectBox key={f} selected={format === f} onSelect={() => { setFormat(f); setCopied('') }} title={x.name} description={x.hint} testId={`export-format-${f}`} />
          })}
        </fieldset>

        {answer.isPending && <LoadingSection size={24} className="py-2" label={t('dashboards.export.loading')} />}
        {answer.isError && (
          <p role="alert" className="text-xs text-fg-critical" data-testid="export-failed">
            {status === 409 ? t('dashboards.export.cannot', { reason: errorText(answer.error) }) : t('dashboards.export.failed', { reason: errorText(answer.error) })}
          </p>
        )}
        {answer.data && (
          <>
            <div className="flex flex-col gap-1 text-xs" data-testid="export-report">
              <p className="text-fg-neutral-muted">{answer.data.report.inputs.length > 0 ? t('dashboards.export.inputs', { inputs: answer.data.report.inputs.join(', ') }) : t('dashboards.export.noInputs')}</p>
              {answer.data.report.adjusted.length > 0 && (
                <ul className="list-disc pl-5 text-fg-neutral-muted">
                  {answer.data.report.adjusted.map((f, i) => <li key={`${f.path}-${i}`} className="[overflow-wrap:anywhere]"><code className="font-mono">{f.path}</code> {f.reason}</li>)}
                </ul>
              )}
            </div>
            <EditorFrame>
              <pre tabIndex={0} aria-label={t('dashboards.export.preview')} className="max-h-80 overflow-auto bg-bg-layer-basement p-3 font-mono text-xs text-fg-neutral" data-testid="export-text">
                {lines.slice(0, PREVIEW_LINES).join('\n')}
              </pre>
            </EditorFrame>
            {lines.length > PREVIEW_LINES && <p className="text-xs text-fg-neutral-muted">{t('dashboards.export.more', { count: lines.length - PREVIEW_LINES })}</p>}
          </>
        )}
      </div>
    </Dialog>
  )
}
