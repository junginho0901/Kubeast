import { useTranslation } from 'react-i18next'

import type { AnnotationMark } from '../annotations'
import { tokenColor } from '../format'

/** How many Grafana annotations one moment's tooltip writes out. */
const TOLD_AT_ONCE = 3

/**
 * The Grafana annotations at the hovered moment, in a chart's tooltip. Their words are from outside and are written as
 * text only. A long text is three lines high until the tooltip is pinned.
 */
export default function GrafanaMarkNotes({ marks, pinned }: { marks: AnnotationMark[]; pinned: boolean }) {
  const { t } = useTranslation()
  return (
    <>
      {marks.slice(0, TOLD_AT_ONCE).map((m, n) => (
        <div key={n} className="border-t border-stroke-neutral-weak pt-0.5 [overflow-wrap:anywhere]" data-testid="timeseries-readout-annotation">
          <span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: tokenColor(m.colour) }} />
          <span className="font-semibold">{m.note?.name}</span>
          {m.note?.title && <div>{m.note.title}</div>}
          {m.note?.body && <div className={`whitespace-pre-wrap${pinned ? '' : ' line-clamp-3'}`}>{m.note.body}</div>}
          {!!m.note?.tags.length && <div className="text-fg-neutral-muted">{m.note.tags.join(', ')}</div>}
        </div>
      ))}
      {marks.length > TOLD_AT_ONCE && <div className="text-fg-neutral-muted">{t('dashboards.grafanaAnnotations.more', { count: marks.length - TOLD_AT_ONCE })}</div>}
    </>
  )
}
