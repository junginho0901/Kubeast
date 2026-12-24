import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { isForbiddenError } from '@/services/api'
import { useAIContext } from '@/hooks/useAIContext'
import { failureFields } from '@/utils/aiContext/readFailure'
import './strings'
import { dashboardsApi } from './api'
import { errorText } from './variableState'
import { Field } from './edit/fields'
import { inputClass } from './edit/formText'
import { gnetId, importByNumberBody, runImportByNumber, type ImportFields, type ImportOutcome } from './writes'

/**
 * The import by a dashboard's number on grafana.com, beside the JSON import. It draws nothing while the service does not
 * have it on (its status route is 404), so a console whose chart switch is off has no input for it. The service reads
 * grafana.com once, when the button is pressed; nothing is read while the number is typed.
 */
export default function GrafanaComImport({ fields, onOutcome, disabled, onBusy }: {
  fields: ImportFields
  onOutcome: (outcome: ImportOutcome) => void
  disabled: boolean
  onBusy: (busy: boolean) => void
}) {
  const { t } = useTranslation()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const status = useQuery({ queryKey: ['dashboards', 'import', 'grafana-com'], queryFn: () => dashboardsApi.grafanaComStatus(), staleTime: Infinity, retry: false })
  // a status read that failed or was refused is no "off" (that is a 404, which answers null): the screen says it and tells the chat
  const refused = status.isError && isForbiddenError(status.error)
  const note = status.isError ? t(refused ? 'dashboards.import.byNumberRefused' : 'dashboards.import.byNumberFailed', { reason: errorText(status.error) }) : null
  useAIContext(status.isError && note
    ? { source: 'GrafanaComImport', part: true, summary: `import by number: ${note}`, data: { part: 'import_by_number', ...failureFields('', status.error) } }
    : null, [note, status.isError])
  if (note) return <p role="status" className="text-sm text-notice-text-failed md:col-span-2" data-testid={refused ? 'import-gnet-refused' : 'import-gnet-failed'}>{note}</p>
  if (!status.data) return null
  const id = gnetId(text)
  const run = async () => {
    if (id === null) return
    setBusy(true)
    onBusy(true)
    const outcome = await runImportByNumber(dashboardsApi, importByNumberBody(id, fields))
    setBusy(false)
    onBusy(false)
    onOutcome(outcome)
  }
  return (
    <div className="flex flex-col gap-2 md:col-span-2" data-testid="import-grafana-com">
      <Field label={t('dashboards.import.byNumber')} hint={t('dashboards.import.byNumberHint', { host: status.data.host })}>
        {(ids) => <input {...ids} type="text" inputMode="numeric" value={text} maxLength={8} onChange={(e) => setText(e.target.value)} className={`${inputClass} font-mono`} data-testid="import-gnet-id" />}
      </Field>
      {text.trim() !== '' && id === null && <p role="alert" className="text-xs text-notice-text-failed" data-testid="import-gnet-invalid">{t('dashboards.import.byNumberInvalid')}</p>}
      <div>
        <button type="button" className="btn-row" onClick={() => void run()} disabled={disabled || busy || id === null} data-testid="import-gnet-run">
          {busy ? t('dashboards.import.importing') : t('dashboards.import.byNumberRun')}
        </button>
      </div>
    </div>
  )
}
