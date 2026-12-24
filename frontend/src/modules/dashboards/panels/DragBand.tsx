import type { CSSProperties } from 'react'

/** The rubber band of a drag in progress. */
export default function DragBand({ selection }: { selection: CSSProperties | null }) {
  return selection ? <div className="z-40 rounded-sm border border-solid border-primary-400 bg-primary-400/20" style={selection} data-testid="drag-band" aria-hidden /> : null
}
