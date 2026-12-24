import { useTranslation } from 'react-i18next'

import { ANNOTATION_LAYERS, type AnnotationKind, type AnnotationMark } from './annotations'

/**
 * One switch for each annotation layer the dashboard has marks of (rollouts, warnings, events, queries, notes), so a
 * person can hide one without losing the others. It draws nothing when the dashboard has no marks.
 */
export default function AnnotationLayerToggle({ marks, hide = [], off, toggle }: { marks: AnnotationMark[]; hide?: readonly AnnotationKind[]; off: ReadonlySet<AnnotationKind>; toggle: (k: AnnotationKind) => void }) {
  const { t } = useTranslation()
  // a layer the dashboard hides the switch of is still drawn
  const present = ANNOTATION_LAYERS.filter((k) => !hide.includes(k) && marks.some((m) => m.kind === k))
  if (present.length === 0) return null
  return (
    <div role="group" aria-label={t('dashboards.annotations.layers.label')} className="flex flex-wrap items-center gap-1.5" data-testid="annotation-layers">
      {present.map((k) => {
        const hidden = off.has(k)
        return (
          <button
            key={k}
            type="button"
            aria-pressed={!hidden}
            onClick={() => toggle(k)}
            className="chip h-7 px-2.5 text-xs"
          >
            {t(`dashboards.annotations.layers.${k}`)}
          </button>
        )
      })}
    </div>
  )
}
