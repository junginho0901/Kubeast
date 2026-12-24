import { tokenColor } from '../format'
import type { AnnotationMark } from '../annotations'

// The dashboard's annotations (rollouts, warning events, annotation queries) as thin lines across a row of a state timeline
// or a status history, where the row's time axis is: a line is at the mark's time and the mark's words are on it for a reader
// of the page's text. Nothing is drawn for a dashboard that asked for no annotations or a mark outside the range.
export default function AnnotationTicks({ marks, fromMs, toMs }: { marks?: AnnotationMark[]; fromMs: number; toMs: number }) {
  if (!marks || marks.length === 0 || !(toMs > fromMs)) return null
  return (
    <>
      {marks.map((m, i) => {
        const f = (m.t * 1000 - fromMs) / (toMs - fromMs)
        if (!(f >= 0 && f <= 1)) return null
        return <span key={`${m.t}-${i}`} aria-hidden className="pointer-events-none absolute inset-y-0 w-px forced-color-adjust-none" style={{ left: `${f * 100}%`, background: tokenColor(m.kind === 'warning' ? 'state-warn' : 'state-info') }} data-testid="state-annotation" data-kind={m.kind} data-text={m.text} />
      })}
    </>
  )
}
