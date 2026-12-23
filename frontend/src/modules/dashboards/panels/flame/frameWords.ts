// A frame's words are drawn over the series colours, against some of which neither the ink nor the ground reads: an edge of
// the ground's colour around each letter makes the pair ink on the ground (as the pie's slice labels do).
export const FRAME_WORDS = {
  strokeWidth: 3,
  strokeLinejoin: 'round',
  style: { fill: 'var(--color-ink)', stroke: 'var(--color-slate-900)', paintOrder: 'stroke' },
} as const
