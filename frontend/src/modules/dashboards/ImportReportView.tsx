import { useTranslation } from 'react-i18next'

import { Accordion } from '@/components/ui/Accordion'
import { Card } from '@/components/ui/Card'
import type { Finding, ImportReport } from './model'
import ScrollFog from '@/components/ui/ScrollFog'

// What an import did with the Grafana document, as the service reports it: how many panels, what it changed to draw
// (adjusted), what the console does not draw yet (unsupported, kept), what it left out (dropped) and what it keeps
// only to write back on export (preserved). Each list says None when it is empty; the long one opens on request.
export default function ImportReportView({ report, renamedFrom, name }: { report: ImportReport; renamedFrom?: string; name?: string }) {
  const { t } = useTranslation()
  return (
    <Card as="section" aria-label={t('dashboards.import.report')} className="flex flex-col gap-3 text-sm" data-testid="import-report">
      <h2 className="text-card-title text-fg-neutral">{t('dashboards.import.report')}</h2>
      <p className="text-fg-neutral-muted" data-testid="import-report-summary">
        {t('dashboards.import.summary', { panels: report.panels, adjusted: report.adjusted.length, unsupported: report.unsupported.length, dropped: report.dropped.length, preserved: report.preserved.length })}
      </p>
      {renamedFrom && name && <p className="text-fg-warning-contrast" data-testid="import-renamed">{t('dashboards.import.renamed', { from: renamedFrom, name })}</p>}
      <Findings title={t('dashboards.import.adjusted')} hint={t('dashboards.import.adjustedHint')} items={report.adjusted} testId="import-adjusted" />
      {!!report.filled?.length && <Filled items={report.filled} />}
      <Findings title={t('dashboards.import.unsupported')} hint={t('dashboards.import.unsupportedHint')} items={report.unsupported} testId="import-unsupported" />
      <Paths title={t('dashboards.import.dropped')} hint={t('dashboards.import.droppedHint')} paths={report.dropped} testId="import-dropped" open />
      <Paths title={t('dashboards.import.preserved')} hint={t('dashboards.import.preservedHint')} paths={report.preserved} testId="import-preserved" />
    </Card>
  )
}

function Findings({ title, hint, items, testId }: { title: string; hint: string; items: Finding[]; testId: string }) {
  const { t } = useTranslation()
  return (
    <div data-testid={testId}>
      <h3 className="text-subsection-title text-fg-neutral">{title} ({items.length})</h3>
      <p className="text-xs text-fg-neutral-muted">{hint}</p>
      {items.length === 0
        ? <p className="text-xs text-fg-neutral-muted">{t('common.none', 'None')}</p>
        : (
          <ScrollFog as="ul" className="mt-1 flex max-h-64 flex-col gap-1 text-xs" tabIndex={0} aria-label={title}>
            {items.map((f, i) => (
              <li key={`${f.path}-${i}`} className="[overflow-wrap:anywhere]"><code className="font-mono text-fg-neutral-muted">{f.path}</code> <span className="text-fg-neutral">{f.reason}</span></li>
            ))}
          </ScrollFog>
        )}
    </div>
  )
}

// The defaults written are many and alike: their count is in the title and the list opens on request.
function Filled({ items }: { items: Finding[] }) {
  const { t } = useTranslation()
  return (
    <Accordion title={`${t('dashboards.import.filled')} (${items.length})`} data-testid="import-filled">
      <p className="text-xs text-fg-neutral-muted">{t('dashboards.import.filledHint')}</p>
      <ScrollFog as="ul" className="mt-1 flex max-h-64 flex-col gap-1 text-xs" tabIndex={0} aria-label={t('dashboards.import.filled')}>
        {items.map((f, i) => (
          <li key={`${f.path}-${i}`} className="[overflow-wrap:anywhere]"><code className="font-mono text-fg-neutral-muted">{f.path}</code> <span className="text-fg-neutral">{f.reason}</span></li>
        ))}
      </ScrollFog>
    </Accordion>
  )
}

function Paths({ title, hint, paths, testId, open }: { title: string; hint: string; paths: string[]; testId: string; open?: boolean }) {
  const { t } = useTranslation()
  return (
    <Accordion title={`${title} (${paths.length})`} defaultOpen={open} data-testid={testId}>
      <p className="text-xs text-fg-neutral-muted">{hint}</p>
      {paths.length === 0
        ? <p className="text-xs text-fg-neutral-muted">{t('common.none', 'None')}</p>
        : (
          <ScrollFog as="ul" className="mt-1 flex max-h-64 flex-col gap-0.5 font-mono text-xs text-fg-neutral-muted" tabIndex={0} aria-label={title}>
            {paths.map((p, i) => <li key={`${p}-${i}`} className="[overflow-wrap:anywhere]">{p}</li>)}
          </ScrollFog>
        )}
    </Accordion>
  )
}
