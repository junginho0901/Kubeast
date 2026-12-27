import { useTranslation } from 'react-i18next'

import { Chip } from '@/components/ui/Chip'
import { useScreenNotice } from './screenNotices'
import { formatTime as dataTime } from './zoneTime'
import { ANNOTATION_LAYERS, type AnnotationKind, type AnnotationMark } from './annotations'

/**
 * One switch for each annotation layer the dashboard has marks of (rollouts, warnings, events, queries, notes), so a
 * person can hide one without losing the others. A layer whose read failed (`unread`) is named beside them. It draws
 * nothing when the dashboard has no marks and every read answered.
 */
export default function AnnotationLayerToggle({ marks, unread = [], cut, hide = [], off, toggle }: { marks: AnnotationMark[]; unread?: readonly AnnotationKind[]; cut?: { count: number; since: number }; hide?: readonly AnnotationKind[]; off: ReadonlySet<AnnotationKind>; toggle: (k: AnnotationKind) => void }) {
  const { t } = useTranslation()
  // a layer the dashboard hides the switch of is still drawn
  const present = ANNOTATION_LAYERS.filter((k) => !hide.includes(k) && marks.some((m) => m.kind === k))
  useScreenNotice('annotations', unread.length > 0 || cut ? { ...(unread.length > 0 ? { marks_not_read: [...unread] } : {}), ...(cut ? { events_read_from: new Date(cut.since).toISOString() } : {}) } : null)
  const lost = unread.length > 0 && (
    <span role="alert" className="text-xs text-fg-critical" data-testid="annotations-unread">
      {t('dashboards.annotations.unread', { layers: unread.map((k) => t(`dashboards.annotations.layers.${k}`)).join(', ') })}
    </span>
  )
  const older = cut && (
    <span className="text-xs text-fg-warning-contrast" data-testid="annotations-cut">
      {t('dashboards.annotations.cut', { count: cut.count, time: dataTime(cut.since) })}
    </span>
  )
  if (present.length === 0) return lost || older ? <>{lost}{older}</> : null
  return (
    <>
    {lost}
    {older}
    <div role="group" aria-label={t('dashboards.annotations.layers.label')} className="flex flex-wrap items-center gap-1.5" data-testid="annotation-layers">
      {present.map((k) => {
        const hidden = off.has(k)
        return (
          <Chip key={k} selected={!hidden} onClick={() => toggle(k)}>
            {t(`dashboards.annotations.layers.${k}`)}
          </Chip>
        )
      })}
    </div>
    </>
  )
}
