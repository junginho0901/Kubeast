import { useTranslation } from 'react-i18next'

import { Chip } from '@/components/ui/Chip'
import { MARKS_MAX } from './annotations'
import { tokenColor } from './format'
import { GRAFANA_ANNOTATIONS_MAX, GRAFANA_MARKS_MAX, type GrafanaAnnotation } from './grafanaAnnotations'
import { useScreenNotice } from './screenNotices'
import { skippedNotes } from './skippedNotes'
import type { GrafanaAnnotationsState } from './useGrafanaAnnotations'
import { errorText } from './variableState'

/**
 * One switch for each annotation the dashboard keeps from Grafana, and beside it what its lines do not show: a mark that
 * covers the whole range, older marks left out, a read that was refused or not sent. One whose switch is hidden
 * (`hide`), or that no panel draws, is still named when something is wrong with it. Nothing is drawn for a dashboard with none.
 */
export default function GrafanaAnnotationSwitches({ state, linesLeftOut = false }: { state: GrafanaAnnotationsState; linesLeftOut?: boolean }) {
  const { t } = useTranslation()
  const { annotations, isOn, toggle, over, skipped, failed, cut, wholeRange, outOfScope, undrawable } = state
  const said = (a: GrafanaAnnotation): { text: string; critical?: boolean } | null => {
    if (a.byValueTime) return { text: t('dashboards.grafanaAnnotations.byValueTime') }
    if (!isOn(a)) return null
    if (undrawable.has(a.index)) return { text: t('dashboards.grafanaAnnotations.noPanel') }
    if (over.some((o) => o.index === a.index)) return { text: t('dashboards.grafanaAnnotations.over', { max: GRAFANA_ANNOTATIONS_MAX }) }
    const not = skipped.find((s) => s.annotation.index === a.index)
    if (not) return { text: skippedNotes(t, [not.request]).join(' '), critical: true }
    const lost = failed.find((f) => f.annotation.index === a.index)
    if (lost) return { text: lost.error ? t('dashboards.grafanaAnnotations.failed', { reason: errorText(lost.error), interpolation: { escapeValue: false } }) : t('dashboards.grafanaAnnotations.noStore'), critical: true }
    const outside = outOfScope.get(a.index)
    if (outside) return { text: t('dashboards.panel.outOfScope', { metrics: outside.join(', '), interpolation: { escapeValue: false } }), critical: true }
    const words = [
      ...(wholeRange.has(a.index) ? [t('dashboards.grafanaAnnotations.wholeRange')] : []),
      ...(cut.has(a.index) ? [t('dashboards.grafanaAnnotations.cut', { max: GRAFANA_MARKS_MAX })] : []),
    ]
    return words.length > 0 ? { text: words.join(' ') } : null
  }
  const notRead = over.length + skipped.length + failed.length + outOfScope.size
  // counts only: the names and reasons are words of the dashboard and of the store
  useScreenNotice('grafanaAnnotations', notRead > 0 || cut.size > 0 || linesLeftOut ? { ...(notRead > 0 ? { not_read: notRead } : {}), ...(cut.size > 0 ? { older_left_out: cut.size } : {}), ...(linesLeftOut ? { panels_left_lines_out: true } : {}) } : null)
  // one that nothing draws has no switch: it is named with the reason while on, and left out while off
  const rows = annotations.map((a) => ({ a, note: said(a) })).filter(({ a, note }) => note || (!a.hide && !undrawable.has(a.index)))
  if (rows.length === 0 && !linesLeftOut) return null
  return (
    <div role="group" aria-label={t('dashboards.edit.settings.annotations')} className="flex flex-wrap items-center gap-1.5" data-testid="grafana-annotations">
      {rows.map(({ a, note }) => (
        <span key={a.index} className="flex min-w-0 flex-wrap items-center gap-1" data-testid="grafana-annotation" data-index={a.index}>
          {a.hide || undrawable.has(a.index) ? <span className="text-xs text-fg-neutral-muted">{a.name}</span> : (
            <Chip selected={isOn(a)} onClick={() => toggle(a)}>
              <span aria-hidden className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: tokenColor(a.colour) }} />
              {a.name}
            </Chip>
          )}
          {note && <span role={note.critical ? 'alert' : undefined} className={`text-xs [overflow-wrap:anywhere] ${note.critical ? 'text-fg-critical' : 'text-fg-warning-contrast'}`} data-testid="grafana-annotation-note">{note.text}</span>}
        </span>
      ))}
      {linesLeftOut && <span className="text-xs text-fg-warning-contrast" data-testid="grafana-annotations-panel-cut">{t('dashboards.grafanaAnnotations.panelCut', { max: MARKS_MAX })}</span>}
    </div>
  )
}
