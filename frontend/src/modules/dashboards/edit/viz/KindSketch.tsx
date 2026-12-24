import { DRAWINGS, S } from './kindDrawings'

/** The drawing of a kind, inert (no focus, not read out: the card's name and line say it). */
export default function KindSketch({ kind, className = 'h-12 w-full' }: { kind: string; className?: string }) {
  return (
    <svg viewBox="0 0 80 40" className={`${className} text-primary-400`} aria-hidden focusable="false" data-testid={`kind-sketch-${kind}`}>
      {DRAWINGS[kind] ?? <rect x={8} y={6} width={64} height={28} rx={3} {...S} strokeDasharray="4 3" />}
    </svg>
  )
}
