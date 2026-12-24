import type { ClusterDisplayMark } from '@/services/api/clusters'
import { MARK_STYLE, markOf } from './clusterMarkStyle'

/**
 * A cluster's label with its colour as a dot before it: the label is the text, the colour a second sign. Nothing is drawn
 * for a cluster with no mark.
 */
export default function ClusterMark({ mark, className = '' }: { mark: ClusterDisplayMark | null | undefined; className?: string }) {
  const m = markOf(mark)
  if (!m) return null
  return (
    <span
      data-testid="cluster-mark"
      data-color={m.color}
      title={m.label}
      className={`inline-flex max-w-full items-center gap-1.5 rounded-sm border border-stroke-neutral-weak px-1.5 py-0.5 text-t1 font-semibold text-fg-neutral ${className}`}
    >
      <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${MARK_STYLE[m.color].fill}`} />
      <span className="truncate">{m.label}</span>
    </span>
  )
}

/**
 * The 3px band along the top of the page in the cluster's colour, over the windows that are open too. It is a second sign
 * beside the label in the sidebar, so a press goes through it and a screen reader skips it.
 */
export function ClusterBand({ mark }: { mark: ClusterDisplayMark | null | undefined }) {
  const m = markOf(mark)
  if (!m) return null
  return <div aria-hidden="true" data-testid="cluster-band" data-color={m.color} className={`pointer-events-none fixed inset-x-0 top-0 z-[2000] h-[3px] ${MARK_STYLE[m.color].fill}`} />
}
