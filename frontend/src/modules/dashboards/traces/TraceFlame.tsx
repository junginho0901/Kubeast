import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { formattedText, formatValue, tokenColor } from '../format'
import { FlameBasisButton, FlameMenu, FlameMinimap } from '../panels/flame/FlameParts'
import { FRAME_WORDS } from '../panels/flame/frameWords'
import { basisTotal, FLAME_MAX_RECTS, layoutFlame, nameToken, nodeAt, shareOf, type FlameBasis, type FlameRect } from '../panels/flame/model'
import { useRoving } from '../panels/roving'
import type { TraceSpan } from './traceModel'
import { spanFlameTree } from './spanFlame'

const W = 1000
const ROW = 18
const SEP = '\u0000'
const duration = (ms: number) => formattedText(formatValue(ms, 'ms'))

// A trace's spans as a flame graph (the waterfall's own answer, nothing read again): a frame a service and span name,
// as wide as its time, a click opens the frame's menu (show it alone, copy), Shift+click shows it alone, and a list gives the same rows as text. At most FLAME_MAX_RECTS frames.
export default function TraceFlame({ spans }: { spans: readonly TraceSpan[] }) {
  const { t } = useTranslation()
  const [focus, setFocus] = useState<string[]>([])
  const [list, setList] = useState(false)
  const [basis, setBasis] = useState<FlameBasis>('root')
  const [menu, setMenu] = useState<string[] | null>(null)
  const tree = useMemo(() => spanFlameTree(spans), [spans])
  const found = nodeAt(tree, focus) !== null
  const layout = useMemo(() => layoutFlame(tree, found ? focus : [], W), [tree, focus, found])
  const top = (found ? nodeAt(tree, focus) : null) ?? tree
  // one Tab stop for the drawing, the arrows move among its frames
  const roving = useRoving(layout.rects.map(() => true))
  if (tree.total <= 0) return <p className="text-slate-400" data-testid="trace-flame-none">{t('dashboards.traces.flame.none')}</p>
  const label = (r: FlameRect) => t('dashboards.flame.row', { name: r.node.name, total: duration(r.node.total), self: duration(r.node.self), share: `${(shareOf(r.node, basisTotal(tree, top, basis)) * 100).toFixed(1)}%` })
  const pick = (e: { shiftKey: boolean }, path: string[]) => (e.shiftKey ? setFocus(path) : setMenu(path))
  const menuNode = menu ? nodeAt(tree, menu) : null
  const zoomed = top !== tree
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1" data-testid="trace-flame" data-rects={layout.rects.length} data-max={FLAME_MAX_RECTS}>
      <div className="flex items-center gap-2">
        <button type="button" aria-pressed={list} onClick={() => setList((v) => !v)} className="rounded-md border border-hairline px-2 py-0.5 text-slate-400 hover:bg-slate-700" data-testid="trace-flame-list">{t('dashboards.traces.flame.list')}</button>
        {focus.length > 0 && <button type="button" onClick={() => setFocus([])} className="rounded-md border border-hairline px-2 py-0.5 text-slate-400 hover:bg-slate-700" data-testid="trace-flame-reset">{t('dashboards.flame.reset')}</button>}
        {zoomed && <FlameBasisButton basis={basis} onChange={setBasis} testId="trace-flame-basis" />}
        <span className="truncate text-slate-400">{t('dashboards.flame.top', { name: top.name, total: duration(top.total) })}</span>
      </div>
      {menu && menuNode && <FlameMenu name={menuNode.name} path={menu} onClose={() => setMenu(null)} onFocus={setFocus} testId="trace-flame-menu" />}
      {zoomed && <FlameMinimap tree={tree} focus={focus} onFocus={setFocus} testId="trace-flame-minimap" />}
      {list ? (
        <ul className="min-h-0 flex-1 overflow-auto" data-list-bounded data-testid="trace-flame-table">
          {layout.rects.map((r) => <li key={r.path.join(SEP)} style={{ paddingLeft: r.depth * 8 }}>{label(r)}</li>)}
        </ul>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <svg role="group" aria-label={t('dashboards.flame.summary', { count: layout.rects.length, total: duration(top.total) })} viewBox={`0 0 ${W} ${(layout.depth + 1) * ROW}`} preserveAspectRatio="xMinYMin meet" className="w-full" data-testid="trace-flame-svg">
            {layout.rects.map((r, i) => (
              <g key={r.path.join(SEP)} transform={`translate(${r.x},${r.depth * ROW})`} role="button" tabIndex={roving.tabIndex(i)} ref={roving.ref(i)} onFocus={roving.onFocus(i)} aria-label={label(r)} className="cursor-pointer" data-testid="trace-flame-rect"
                onClick={(e) => pick(e, r.path)} onKeyDown={roving.onKey(i, (e) => pick(e, r.path))}>
                <rect width={Math.max(0, r.w - 0.5)} height={ROW - 1} fill={tokenColor(nameToken(r.node.name))} fillOpacity={0.85} />
                {r.w > 40 && <text x={3} y={ROW - 5} fontSize={10} {...FRAME_WORDS} className="pointer-events-none">{clip(r.node.name, Math.floor(r.w / 6))}</text>}
                <title>{label(r)}</title>
              </g>
            ))}
          </svg>
        </div>
      )}
      {layout.folded > 0 && <p className="text-slate-400" data-testid="trace-flame-more">{t('dashboards.flame.more', { count: layout.folded })}</p>}
    </div>
  )
}

function clip(s: string, max: number): string {
  return s.length <= max ? s : max > 1 ? `${s.slice(0, max - 1)}…` : ''
}
