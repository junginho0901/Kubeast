import { useState } from 'react'
import { ActionButton, LinkActionButton } from '@/components/ui/ActionButton'
import { LinkButton } from '@/components/ui/LinkButton'
import { Card } from '@/components/ui/Card'
import { PageHead } from '@/components/ui/PageHead'
import { TextField, Textarea } from '@/components/ui/TextField'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { FileUp } from '@/components/ui/icons'

import { useCluster } from '@/contexts/ClusterContext'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import './strings'
import { dashboardsApi, queryApi } from './api'
import { missingOfImport } from './importMissing'
import type { Dashboard, ImportInput } from './model'
import { Field, ServiceProblems } from './edit/fields'
import { FieldSelect, Segmented } from './edit/controls'
import FilePicker from '@/components/ui/FilePicker'
import GrafanaComImport from './GrafanaComImport'
import ImportReportView from './ImportReportView'
import { importLayer } from './screenLayers'
import { useAIContext } from '@/hooks/useAIContext'
import { bodyBytes, importBody, importCluster, inputCounts, inputValue, MAX_IMPORT_BYTES, MAX_MESSAGE, previewImport, readGrafana, runImport, type ImportFields, type ImportOutcome, type PreviewOutcome } from './writes'

type Local = { problem: 'empty' | 'notJson' | 'notObject' | 'tooLarge'; detail?: string }

// /dashboards/import: a Grafana dashboard as Grafana exports it (the classic JSON, its HTTP API's envelope, a V1 or a
// schema v2 resource), chosen as a file or pasted, and where it goes. Check asks the service what the import would
// store and its report without storing anything; a service without that route says so and the report comes with the
// import. Import stores it as a new dashboard of the person's (version 1) and shows the report beside the links to it.
// It goes to the cluster chosen in the console until another is picked (importCluster).
export default function DashboardImportPage() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const clusters = useClusterList()
  const { currentCluster } = useCluster()
  const [text, setText] = useState('')
  const [fileName, setFileName] = useState('')
  // cluster '' until the person picks one: the console's cluster then
  const [picked, setFields] = useState<ImportFields>({ name: '', folder: '', cluster: '', visibility: 'private', message: '' })
  const [local, setLocal] = useState<Local | null>(null)
  const [check, setCheck] = useState<PreviewOutcome | null>(null)
  const [result, setResult] = useState<ImportOutcome | null>(null)
  const [busy, setBusy] = useState<'check' | 'import' | null>(null)
  const [missing, setMissing] = useState<MissingShown | null>(null)
  // the values the file asks for: the boxes come from the Check answer; edited holds the person's own values by name
  const [boxes, setBoxes] = useState<ImportInput[]>([])
  const [edited, setEdited] = useState<Record<string, string>>({})
  const [checkedWith, setCheckedWith] = useState('')
  const clusterRows = (clusters.data ?? []).map((c) => ({ id: c.id, name: c.display_name || c.id }))
  const fields: ImportFields = { ...picked, cluster: importCluster(picked.cluster, currentCluster, clusters.data) }
  // the console's cluster before the list has answered
  if (fields.cluster !== '*' && !clusterRows.some((c) => c.id === fields.cluster)) clusterRows.unshift({ id: fields.cluster, name: fields.cluster })

  const reset = () => {
    setBoxes([])
    setEdited({})
    setMissing(null)
    setCheck(null)
    setResult(null)
    setLocal(null)
  }
  const onFile = async (file: File | undefined) => {
    reset()
    if (!file) return
    if (file.size > MAX_IMPORT_BYTES) {
      setFileName(file.name)
      setText('')
      setLocal({ problem: 'tooLarge' })
      return
    }
    setFileName(file.name)
    setText(await file.text())
  }
  const set = (change: Partial<ImportFields>) => {
    setFields((f) => ({ ...f, ...change }))
    setMissing(null)
    setCheck(null)
    setResult(null)
  }

  // the body as it would go out, or why it cannot
  const body = () => {
    const read = readGrafana(text)
    if (!read.ok) {
      setLocal({ problem: read.problem, detail: read.detail })
      return null
    }
    const b = importBody(read.value, fields, edited)
    if (bodyBytes(b) > MAX_IMPORT_BYTES) {
      setLocal({ problem: 'tooLarge' })
      return null
    }
    setLocal(null)
    return b
  }
  const runCheck = async () => {
    setResult(null)
    const b = body()
    if (!b) return
    setBusy('check')
    setMissing(null)
    const outcome = await previewImport(dashboardsApi, b)
    setCheck(outcome)
    setCheckedWith(JSON.stringify(edited))
    if (outcome.kind === 'preview' && outcome.preview.report?.inputs) setBoxes(outcome.preview.report.inputs)
    const doc = outcome.kind === 'preview' && outcome.preview.valid ? outcome.preview.dashboard : null
    if (doc && currentCluster && hasQueries(doc)) {
      // one read of the cluster's metric names for this press, the answer the Templates tab holds too for five minutes
      try {
        const names = await queryClient.fetchQuery({ queryKey: ['dashboards', 'templates', 'names', currentCluster], queryFn: ({ signal }) => queryApi.labels(currentCluster, { label: '__name__' }, signal), retry: false, staleTime: 300_000 })
        setMissing({ ...missingOfImport(doc, names), cluster: clusterRows.find((c) => c.id === currentCluster)?.name ?? currentCluster })
      } catch {
        setMissing({ missing: [], panels: 0, unknown: true, cluster: currentCluster })
      }
    }
    setBusy(null)
  }
  const runIt = async () => {
    const b = body()
    if (!b) return
    setBusy('import')
    const outcome = await runImport(dashboardsApi, b)
    setBusy(null)
    setResult(outcome)
    if (outcome.kind === 'imported') await queryClient.invalidateQueries({ queryKey: ['dashboards', 'list'] })
  }

  const localText = local && (local.problem === 'empty' ? t('dashboards.import.empty') : local.problem === 'notJson' ? t('dashboards.import.notJson', { reason: local.detail ?? '' }) : local.problem === 'notObject' ? t('dashboards.import.notObject') : t('dashboards.import.tooLarge', { size: '1 MiB' }))
  const staleInputs = check !== null && boxes.length > 0 && JSON.stringify(edited) !== checkedWith
  const counts = inputCounts(boxes, edited)
  const imported = result?.kind === 'imported' ? result.answer : null
  const importedId = imported?.dashboard.metadata.id ?? ''
  // the floating chat is told what the screen says: the text, where it goes, what Check answered with its report's numbers, and the import's answer
  useAIContext(
    importLayer({
      fileName, bytes: new TextEncoder().encode(text).length, cluster: fields.cluster, visibility: fields.visibility, ...(localText ? { local: localText } : {}),
      ...(check ? { check: { kind: check.kind, ...(check.kind === 'preview' ? { valid: check.preview.valid, problems: check.preview.problems.length, report: check.preview.report } : check.kind === 'noPreview' ? {} : { reason: check.reason }) } } : {}),
      ...(boxes.length > 0 ? { inputs: counts } : {}),
      ...(result ? { result: result.kind === 'imported' ? { kind: 'imported', title: result.answer.dashboard.metadata.title, report: result.answer.report } : result.kind === 'invalid' ? { kind: 'invalid', problems: result.problems.length } : { kind: result.kind, reason: result.reason } } : {}),
    }),
    [fileName, text, fields.cluster, fields.visibility, localText, check, result, boxes, edited],
  )

  return (
    <div className="mx-auto flex max-w-[1400px] flex-col gap-4" data-testid="dashboard-import">
      <LinkButton to="/dashboards" size="xs" className="w-fit">{t('dashboards.view.back')}</LinkButton>
      <PageHead
        className="items-center"
        title={(
          <span className="flex items-center gap-3">
            <FileUp aria-hidden className="h-7 w-7 text-fg-neutral-muted" />
            {t('dashboards.import.title')}
          </span>
        )}
        description={t('dashboards.import.subtitle')}
      />

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Field label={t('dashboards.import.file')} hint={fileName ? t('dashboards.import.fileChosen', { name: fileName }) : t('dashboards.import.fileHint')}>
          {(ids) => <FilePicker ids={ids} accept="application/json,.json" onFile={(f) => void onFile(f)} name={fileName} testId="import-file" />}
        </Field>
        <Field label={t('dashboards.import.name')} hint={t('dashboards.import.nameHint')}>
          {(ids) => <TextField {...ids} value={fields.name} maxLength={63} onChange={(e) => set({ name: e.target.value })} mono className="w-full min-w-0" />}
        </Field>
        <Field label={t('dashboards.import.paste')} className="md:col-span-2">
          {(ids) => <Textarea {...ids} mono rows={10} value={text} onChange={(e) => { setText(e.target.value); setFileName(''); reset() }} className="w-full min-w-0" spellCheck={false} data-testid="import-text" />}
        </Field>
        <Field label={t('dashboards.edit.settings.folder')}>
          {(ids) => <TextField {...ids} value={fields.folder} maxLength={100} onChange={(e) => set({ folder: e.target.value })} className="w-full min-w-0" />}
        </Field>
        <Field label={t('dashboards.list.colCluster')} hint={t('dashboards.import.clusterHint')}>
          {(ids) => (
            <FieldSelect
              ids={ids}
              value={fields.cluster}
              onChange={(v) => set({ cluster: v })}
              options={[{ value: '*', label: t('dashboards.list.anyCluster'), testId: 'import-cluster-any' }, ...clusterRows.map((c) => ({ value: c.id, label: c.name, testId: `import-cluster-${c.id}` }))]}
              testId="import-cluster"
            />
          )}
        </Field>
        <div className="flex flex-col gap-1">
          <span className="text-xs font-semibold text-fg-neutral">{t('dashboards.list.colVisibility')}</span>
          <Segmented
            label={t('dashboards.list.colVisibility')}
            value={fields.visibility}
            onChange={(v) => set({ visibility: v as ImportFields['visibility'] })}
            options={[{ value: 'private', label: t('dashboards.list.private'), testId: 'import-visibility-private' }, { value: 'shared', label: t('dashboards.list.shared'), testId: 'import-visibility-shared' }]}
          />
        </div>
        <Field label={t('dashboards.edit.message')}>
          {(ids) => <TextField {...ids} value={fields.message} maxLength={MAX_MESSAGE} onChange={(e) => set({ message: e.target.value })} className="w-full min-w-0" placeholder={t('dashboards.import.messageHint')} />}
        </Field>
      </div>

      <GrafanaComImport
        fields={fields}
        disabled={busy !== null}
        onBusy={(b) => setBusy(b ? 'import' : null)}
        onOutcome={(outcome) => { setCheck(null); setResult(outcome); if (outcome.kind === 'imported') void queryClient.invalidateQueries({ queryKey: ['dashboards', 'list'] }) }}
      />

      <div className="flex flex-wrap items-center gap-2">
        <ActionButton onClick={() => void runCheck()} loading={busy === 'check'} disabled={busy !== null} data-testid="import-check">
          {t('dashboards.import.check')}
        </ActionButton>
        <ActionButton variant="brandSolid" onClick={() => void runIt()} loading={busy === 'import'} disabled={busy !== null} data-testid="import-run">
          {t('dashboards.import.run')}
        </ActionButton>
      </div>

      {boxes.length > 0 && (
        <Card as="fieldset" padding="sm" className="flex flex-col gap-2" data-testid="import-inputs">
          <legend className="px-1 text-sm font-medium text-fg-neutral">{t('dashboards.import.inputs', 'Values this file asks for')}</legend>
          <p className="text-xs text-fg-neutral-muted">{t('dashboards.import.inputsHint', 'The file was shared without these values. The boxes hold its defaults.')}</p>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {boxes.map((b) => {
              const value = inputValue(b, edited)
              return (
                <Field key={b.name} label={b.label || b.name} hint={b.description || undefined}>
                  {(ids) => (
                    <>
                      <TextField {...ids} value={value} maxLength={1000} onChange={(e) => setEdited((m) => ({ ...m, [b.name]: e.target.value }))} mono className="w-full min-w-0" data-testid={`import-input-${b.name}`} />
                      {b.used && value === '' && <p className="text-xs text-fg-warning-contrast" data-testid={`import-input-empty-${b.name}`}>{t('dashboards.import.inputEmpty', { name: b.name, defaultValue: 'No value: panels that use {{name}} stay empty.' })}</p>}
                    </>
                  )}
                </Field>
              )
            })}
          </div>
          {staleInputs && <p role="status" className="text-xs text-fg-warning-contrast" data-testid="import-inputs-stale">{t('dashboards.import.inputsStale', 'The check below is of the earlier values.')}</p>}
        </Card>
      )}
      {localText && <p role="alert" className="text-sm text-fg-critical" data-testid="import-local">{localText}</p>}
      <PreviewResult check={check} missing={missing} />
      <ImportResult result={result} />
      {imported && (
        <div className="flex flex-col gap-3" data-testid="import-done">
          <p role="status" className="text-sm text-fg-positive-contrast">{t('dashboards.import.imported', { title: imported.dashboard.metadata.title })}</p>
          {imported.report.locked && <p role="status" className="text-sm text-fg-warning-contrast" data-testid="import-locked">{t('dashboards.import.locked', 'Imported locked. Unlock it in Settings to edit.')}</p>}
          <div className="flex flex-wrap gap-2">
            <LinkActionButton to={`/dashboards/${encodeURIComponent(importedId)}`} size="xsmall" data-testid="import-open">{t('dashboards.import.open')}</LinkActionButton>
            <LinkActionButton to={`/dashboards/${encodeURIComponent(importedId)}/edit`} size="xsmall" data-testid="import-edit">{t('dashboards.view.edit')}</LinkActionButton>
          </div>
          <ImportReportView report={imported.report} renamedFrom={imported.renamed_from} name={imported.dashboard.metadata.name} />
        </div>
      )}
    </div>
  )
}

const MISSING_SHOWN = 8
export type MissingShown = ReturnType<typeof missingOfImport> & { cluster: string }
const hasQueries = (doc: Dashboard) => Object.values(doc.spec.panels ?? {}).some((p) => (p.queries ?? []).length > 0)

export function PreviewResult({ check, missing }: { check: PreviewOutcome | null; missing?: MissingShown | null }) {
  const { t } = useTranslation()
  if (!check) return null
  if (check.kind === 'noPreview') return <p role="status" className="text-sm text-fg-neutral-muted" data-testid="import-no-preview">{t('dashboards.import.noPreview')}</p>
  if (check.kind !== 'preview') return <p role="alert" className="text-sm text-fg-critical" data-testid="import-check-failed">{t('dashboards.import.checkFailed', { reason: check.reason })}</p>
  const p = check.preview
  const d = p.dashboard
  const refused = p.refusals ?? []
  const stores = p.valid && refused.length === 0
  return (
    <div className="flex flex-col gap-3" data-testid="import-preview">
      {stores
        ? <p role="status" className="text-sm text-fg-positive-contrast" data-testid="import-preview-valid">{t('dashboards.import.wouldStore', { title: d?.metadata.title ?? '', name: d?.metadata.name ?? '', panels: Object.keys(d?.spec.panels ?? {}).length, variables: (d?.spec.variables ?? []).length })}</p>
        : <ServiceProblems problems={p.valid ? refused : p.problems} title={t('dashboards.import.wouldRefuse')} testId="import-preview-problems" />}
      {p.valid && missing?.unknown && <p role="status" className="text-sm text-fg-neutral-muted" data-testid="import-missing-unknown">{t('dashboards.import.missingUnknown')}</p>}
      {p.valid && missing && !missing.unknown && missing.missing.length > 0 && (
        <p role="status" className="text-sm text-fg-warning-contrast" data-testid="import-missing">
          {t('dashboards.import.missing', { cluster: missing.cluster, count: missing.missing.length, names: `${missing.missing.slice(0, MISSING_SHOWN).join(', ')}${missing.missing.length > MISSING_SHOWN ? ' …' : ''}`, panels: missing.panels })}
        </p>
      )}
      {p.report && <ImportReportView report={p.report} />}
    </div>
  )
}

export function ImportResult({ result }: { result: ImportOutcome | null }) {
  const { t } = useTranslation()
  if (!result || result.kind === 'imported') return null
  if (result.kind === 'invalid') return <ServiceProblems problems={result.problems} title={t('dashboards.import.refusedDocument')} testId="import-problems" />
  return (
    <p role="alert" className="text-sm text-fg-critical" data-testid="import-failed" data-kind={result.kind}>
      {result.kind === 'nameTaken' ? t('dashboards.import.nameTaken', { reason: result.reason }) : result.kind === 'refused' ? t('dashboards.import.refused', { reason: result.reason }) : t('dashboards.import.failed', { reason: result.reason })}
    </p>
  )
}
