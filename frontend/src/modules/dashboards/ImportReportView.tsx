import { useTranslation } from 'react-i18next'

import type { Finding, ImportReport } from './model'

// What an import did with the Grafana document, as the service reports it: how many panels, what it changed to draw
// (adjusted), what the console does not draw yet (unsupported, kept), what it left out (dropped) and what it keeps
// only to write back on export (preserved). Each list says None when it is empty; the long one opens on request.
export default function ImportReportView({ report, renamedFrom, name }: { report: ImportReport; renamedFrom?: string; name?: string }) {
  const { t } = useTranslation()
  return (
    <section aria-label={t('dashboards.import.report')} className="flex flex-col gap-3 rounded-xl border border-hairline bg-slate-800 p-4 text-sm" data-testid="import-report">
      <h2 className="text-base font-semibold text-ink">{t('dashboards.import.report')}</h2>
      <p className="text-slate-400" data-testid="import-report-summary">
        {t('dashboards.import.summary', { panels: report.panels, adjusted: report.adjusted.length, unsupported: report.unsupported.length, dropped: report.dropped.length, preserved: report.preserved.length })}
      </p>
      {renamedFrom && name && <p className="text-notice-text-warning" data-testid="import-renamed">{t('dashboards.import.renamed', { from: renamedFrom, name })}</p>}
      <Findings title={t('dashboards.import.adjusted')} hint={t('dashboards.import.adjustedHint')} items={report.adjusted} testId="import-adjusted" />
      <Findings title={t('dashboards.import.unsupported')} hint={t('dashboards.import.unsupportedHint')} items={report.unsupported} testId="import-unsupported" />
      <Paths title={t('dashboards.import.dropped')} hint={t('dashboards.import.droppedHint')} paths={report.dropped} testId="import-dropped" open />
      <Paths title={t('dashboards.import.preserved')} hint={t('dashboards.import.preservedHint')} paths={report.preserved} testId="import-preserved" />
    </section>
  )
}

function Findings({ title, hint, items, testId }: { title: string; hint: string; items: Finding[]; testId: string }) {
  const { t } = useTranslation()
  return (
    <div data-testid={testId}>
      <h3 className="text-sm font-medium text-ink">{title} ({items.length})</h3>
      <p className="text-xs text-slate-400">{hint}</p>
      {items.length === 0
        ? <p className="text-xs text-slate-400">{t('common.none', 'None')}</p>
        : (
          <ul className="mt-1 flex max-h-64 flex-col gap-1 overflow-y-auto text-xs" tabIndex={0} aria-label={title}>
            {items.map((f, i) => (
              <li key={`${f.path}-${i}`} className="[overflow-wrap:anywhere]"><code className="font-mono text-slate-400">{f.path}</code> <span className="text-slate-100">{f.reason}</span></li>
            ))}
          </ul>
        )}
    </div>
  )
}

function Paths({ title, hint, paths, testId, open }: { title: string; hint: string; paths: string[]; testId: string; open?: boolean }) {
  const { t } = useTranslation()
  return (
    <details open={open || undefined} className="group" data-testid={testId}>
      <summary className="min-h-6 w-fit cursor-pointer rounded-sm text-sm font-medium text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400">{title} ({paths.length})</summary>
      <p className="text-xs text-slate-400">{hint}</p>
      {paths.length === 0
        ? <p className="text-xs text-slate-400">{t('common.none', 'None')}</p>
        : (
          <ul className="mt-1 flex max-h-64 flex-col gap-0.5 overflow-y-auto font-mono text-xs text-slate-400" tabIndex={0} aria-label={title}>
            {paths.map((p, i) => <li key={`${p}-${i}`} className="[overflow-wrap:anywhere]">{p}</li>)}
          </ul>
        )}
    </details>
  )
}
