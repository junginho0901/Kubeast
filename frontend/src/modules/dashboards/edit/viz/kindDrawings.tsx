import type { ReactNode } from 'react'

// A small drawing of each kind, made here (lines and boxes on an 80 by 40 sheet), the same for every cluster: the gallery
// shows what the kind looks like without reading anything. A kind with no drawing gets a plain frame.
export const S = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' } as const
const F = { fill: 'currentColor', stroke: 'none' } as const
const bars = (hs: number[], x0 = 8, w = 7, gap = 3) => hs.map((h, i) => <rect key={i} x={x0 + i * (w + gap)} y={36 - h} width={w} height={h} rx={1} {...F} opacity={0.7} />)
const rows = (n: number, y0 = 8, step = 7) => Array.from({ length: n }, (_, i) => <line key={i} x1={8} x2={72} y1={y0 + i * step} y2={y0 + i * step} {...S} opacity={0.45} />)

export const DRAWINGS: Record<string, ReactNode> = {
  timeseries: <><polyline points="6,30 18,18 30,24 44,10 58,20 74,8" {...S} /><polyline points="6,34 20,28 34,31 48,22 62,27 74,18" {...S} opacity={0.5} /></>,
  trend: <><polyline points="6,30 18,22 30,26 44,14 58,18 74,8" {...S} opacity={0.5} /><line x1={6} y1={32} x2={74} y2={8} {...S} strokeDasharray="3 3" /></>,
  stat: <text x={40} y={28} textAnchor="middle" fontSize={22} fontWeight={700} fill="currentColor">42</text>,
  gauge: <><path d="M12 34 A28 28 0 0 1 68 34" {...S} opacity={0.4} /><path d="M12 34 A28 28 0 0 1 52 12" {...S} strokeWidth={3} /></>,
  bargauge: <>{[0, 1, 2].map((i) => <g key={i}><rect x={8} y={8 + i * 11} width={64} height={6} rx={3} {...F} opacity={0.2} /><rect x={8} y={8 + i * 11} width={[50, 34, 22][i]} height={6} rx={3} {...F} opacity={0.75} /></g>)}</>,
  table: <><rect x={6} y={6} width={68} height={28} rx={2} {...S} /><line x1={6} x2={74} y1={14} y2={14} {...S} /><line x1={30} x2={30} y1={6} y2={34} {...S} opacity={0.5} /><line x1={52} x2={52} y1={6} y2={34} {...S} opacity={0.5} /><line x1={6} x2={74} y1={22} y2={22} {...S} opacity={0.4} /><line x1={6} x2={74} y1={28} y2={28} {...S} opacity={0.4} /></>,
  datagrid: <><rect x={6} y={6} width={68} height={28} rx={2} {...S} /><line x1={6} x2={74} y1={14} y2={14} {...S} /><rect x={32} y={16} width={20} height={6} {...S} /><line x1={30} x2={30} y1={6} y2={34} {...S} opacity={0.5} /></>,
  logs: <>{rows(5, 8, 6)}<circle cx={5} cy={8} r={1.4} {...F} /><circle cx={5} cy={20} r={1.4} {...F} /></>,
  text: <><line x1={8} x2={52} y1={10} y2={10} {...S} strokeWidth={2.5} /><line x1={8} x2={72} y1={19} y2={19} {...S} opacity={0.5} /><line x1={8} x2={66} y1={26} y2={26} {...S} opacity={0.5} /><line x1={8} x2={58} y1={33} y2={33} {...S} opacity={0.5} /></>,
  traces: <><rect x={6} y={6} width={66} height={5} rx={1} {...F} opacity={0.8} /><rect x={14} y={14} width={36} height={5} rx={1} {...F} opacity={0.6} /><rect x={22} y={22} width={20} height={5} rx={1} {...F} opacity={0.5} /><rect x={40} y={30} width={26} height={5} rx={1} {...F} opacity={0.4} /></>,
  heatmap: <>{Array.from({ length: 24 }, (_, i) => <rect key={i} x={8 + (i % 8) * 8} y={7 + Math.floor(i / 8) * 9} width={7} height={8} {...F} opacity={0.15 + ((i * 7) % 10) / 12} />)}</>,
  histogram: bars([8, 14, 24, 30, 22, 12, 6], 6, 8, 2),
  nativehistogram: bars([6, 12, 20, 28, 24, 16, 9, 4], 6, 7, 2),
  barchart: bars([14, 24, 18, 30, 22], 9, 10, 4),
  piechart: <><circle cx={40} cy={20} r={14} {...S} /><path d="M40 20 L40 6 A14 14 0 0 1 53 26 Z" {...F} opacity={0.75} /></>,
  'state-timeline': <>{[0, 1, 2].map((i) => <g key={i}><rect x={6} y={7 + i * 10} width={20} height={7} {...F} opacity={0.8} /><rect x={28} y={7 + i * 10} width={26 - i * 6} height={7} {...F} opacity={0.4} /><rect x={56 - i * 6} y={7 + i * 10} width={18 + i * 6} height={7} {...F} opacity={0.65} /></g>)}</>,
  'status-history': <>{Array.from({ length: 15 }, (_, i) => <rect key={i} x={8 + (i % 5) * 13} y={7 + Math.floor(i / 5) * 10} width={11} height={8} rx={1} {...F} opacity={i % 4 === 0 ? 0.3 : 0.75} />)}</>,
  xychart: <>{[[12, 28], [22, 20], [30, 24], [42, 14], [52, 18], [64, 8]].map(([x, y], i) => <circle key={i} cx={x} cy={y} r={2.4} {...F} />)}</>,
  candlestick: <>{[[14, 10, 24], [28, 14, 28], [42, 8, 22], [56, 16, 30]].map(([x, a, b], i) => <g key={i}><line x1={x} x2={x} y1={a - 4} y2={b + 4} {...S} /><rect x={x - 4} y={a} width={8} height={b - a} {...F} opacity={i % 2 ? 0.5 : 0.85} /></g>)}</>,
  alertlist: <>{[0, 1, 2].map((i) => <g key={i}><circle cx={10} cy={9 + i * 10} r={2.5} {...F} opacity={0.8} /><line x1={18} x2={70} y1={9 + i * 10} y2={9 + i * 10} {...S} opacity={0.5} /></g>)}</>,
  dashlist: <>{[0, 1, 2].map((i) => <g key={i}><rect x={8} y={6 + i * 10} width={6} height={6} rx={1} {...S} /><line x1={20} x2={64 - i * 8} y1={9 + i * 10} y2={9 + i * 10} {...S} opacity={0.5} /></g>)}</>,
  annolist: <>{[0, 1, 2].map((i) => <g key={i}><line x1={10} x2={10} y1={5 + i * 10} y2={13 + i * 10} {...S} /><line x1={18} x2={66 - i * 8} y1={9 + i * 10} y2={9 + i * 10} {...S} opacity={0.5} /></g>)}</>,
  nodeGraph: <><line x1={18} y1={12} x2={40} y2={26} {...S} opacity={0.5} /><line x1={40} y1={26} x2={62} y2={10} {...S} opacity={0.5} /><line x1={40} y1={26} x2={62} y2={32} {...S} opacity={0.5} /><circle cx={18} cy={12} r={5} {...F} /><circle cx={40} cy={26} r={6} {...F} opacity={0.8} /><circle cx={62} cy={10} r={4} {...F} opacity={0.6} /><circle cx={62} cy={32} r={4} {...F} opacity={0.6} /></>,
  boxplot: <>{[[20, 12, 28], [44, 8, 24], [64, 14, 30]].map(([x, a, b], i) => <g key={i}><line x1={x} x2={x} y1={a - 4} y2={b + 4} {...S} /><rect x={x - 6} y={a} width={12} height={b - a} {...S} /></g>)}</>,
  flamegraph: <><rect x={6} y={29} width={68} height={6} {...F} opacity={0.8} /><rect x={6} y={21} width={44} height={6} {...F} opacity={0.6} /><rect x={54} y={21} width={20} height={6} {...F} opacity={0.5} /><rect x={6} y={13} width={26} height={6} {...F} opacity={0.45} /><rect x={6} y={5} width={12} height={6} {...F} opacity={0.35} /></>,
  canvas: <><rect x={8} y={7} width={24} height={12} rx={2} {...S} /><circle cx={56} cy={13} r={6} {...S} /><rect x={30} y={26} width={26} height={8} rx={2} {...S} opacity={0.6} /><line x1={32} y1={13} x2={50} y2={13} {...S} opacity={0.5} /></>,
  geomap: <><rect x={6} y={6} width={68} height={28} rx={2} {...S} opacity={0.5} /><circle cx={24} cy={20} r={4} {...F} opacity={0.8} /><circle cx={46} cy={14} r={3} {...F} opacity={0.6} /><circle cx={58} cy={26} r={5} {...F} opacity={0.7} /></>,
  issues: <>{[0, 1, 2].map((i) => <g key={i}><rect x={8} y={6 + i * 10} width={6} height={6} rx={1} {...F} opacity={[0.9, 0.6, 0.35][i]} /><line x1={20} x2={68 - i * 8} y1={9 + i * 10} y2={9 + i * 10} {...S} opacity={0.5} /></g>)}</>,
  slo: <><rect x={8} y={8} width={64} height={7} rx={3} {...F} opacity={0.2} /><rect x={8} y={8} width={46} height={7} rx={3} {...F} opacity={0.75} /><polyline points="8,32 24,26 40,28 56,20 72,22" {...S} opacity={0.6} /></>,
  hostmap: <>{Array.from({ length: 18 }, (_, i) => <rect key={i} x={8 + (i % 6) * 11} y={8 + Math.floor(i / 6) * 9} width={9} height={7} rx={1} {...F} opacity={0.25 + ((i * 5) % 7) / 10} />)}</>,
}

/** The kinds that have a drawing of their own (a test holds this list to the model's). */
export const SKETCHED_KINDS = Object.keys(DRAWINGS)
