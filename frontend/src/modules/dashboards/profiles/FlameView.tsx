import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import '../strings'
import { tokenColor } from '../format'
import { FlameBasisButton, FlameMenu, FlameMinimap } from '../panels/flame/FlameParts'
import { FRAME_WORDS } from '../panels/flame/frameWords'
import { basisTotal, layoutFlame, nameToken, nodeAt, type FlameBasis, type FlameNode, type FlameRect } from '../panels/flame/model'
import { useDrawWidth } from '../panels/flame/useDrawWidth'
import { useRoving } from '../panels/roving'
import DiffLegend from './DiffLegend'
import { diffOpacity, diffStep, percent, unitText, type Diff } from './model'

const W = 1000
const ROW = 18
const SEP = '\u0000'

const clip = (s: string, max: number): string => (s.length <= max ? s : max > 1 ? `${s.slice(0, max - 1)}…` : '')

// A flame graph of a tree the screen already holds: nothing is read here. A click opens the frame's menu, Shift+click shows that frame
// alone, wide; a press on the name above sends it to the sandwich. With a diff the colour is the change of the frame's share between the two
// ranges (more in B warm, less cool, four steps) and the text of each frame says it, so the colour is never the only mark.
export default function FlameView({ tree, units, search, valueMode, diff, onPick, compared, testId = 'profile-flame' }: {
  tree: FlameNode
  units?: string
  search: string
  valueMode: 'self' | 'total'
  diff?: Diff | null
  // the label and the two values a comparison of values read, which the colours' words name
  compared?: { by: string; a: string; b: string } | null
  onPick?: (name: string) => void
  testId?: string
}) {
  const { t } = useTranslation()
  const [focus, setFocus] = useState<string[]>([])
  const [basis, setBasis] = useState<FlameBasis>('root')
  const [menu, setMenu] = useState<string[] | null>(null)
  const top = nodeAt(tree, focus) ?? tree
  const [box, width] = useDrawWidth(W)
  const layout = useMemo(() => layoutFlame(tree, nodeAt(tree, focus) ? focus : [], width, search), [tree, focus, width, search])
  const value = (n: FlameNode) => (valueMode === 'self' ? n.self : n.total)
  const text = (n: FlameNode) => (diff ? percent(valueMode === 'self' ? n.self : n.total, DIFF_WHOLE) : unitText(value(n), units))
  const label = (r: FlameRect) => {
    if (diff) {
      const s = diff.shares.get(r.node)
      const d = diff.delta.get(r.node) ?? 0
      return t('dashboards.profiles.diffRow', { name: r.node.name, a: percent(s?.a ?? 0, 1), b: percent(s?.b ?? 0, 1), delta: `${d >= 0 ? '+' : ''}${(d * 100).toFixed(2)}` })
    }
    return t('dashboards.profiles.row', { name: r.node.name, total: unitText(r.node.total, units), self: unitText(r.node.self, units), share: percent(r.node.total, basisTotal(tree, top, basis)) })
  }
  const pick = (e: { shiftKey: boolean }, path: string[]) => (e.shiftKey ? setFocus(path) : setMenu(path))
  const menuNode = menu ? nodeAt(tree, menu) : null
  const zoomed = top !== tree
  // one Tab stop for the drawing, the arrows move among its frames
  const roving = useRoving(layout.rects.map(() => true))
  const fill = (r: FlameRect) => {
    if (!diff) return tokenColor(nameToken(r.node.name))
    const { dir } = diffStep(diff.delta.get(r.node) ?? 0, diff.max)
    return tokenColor(dir === 'same' ? 'neutral' : dir === 'up' ? 'state-crit' : 'state-info')
  }
  const opacity = (r: FlameRect) => {
    const dim = search && !r.hit ? 0.3 : 1
    if (!diff) return 0.85 * dim
    const { step } = diffStep(diff.delta.get(r.node) ?? 0, diff.max)
    return diffOpacity(step) * dim
  }
  return (
    <div ref={box} className="flex min-h-0 flex-col gap-1" data-testid={testId} data-rects={layout.rects.length}>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="truncate text-fg-neutral-muted" data-testid="profile-flame-top">{t('dashboards.profiles.top', { name: top.name, total: text(top) })}</span>
        {focus.length > 0 && <ActionButton size="xsmall" onClick={() => setFocus([])} data-testid="profile-flame-reset">{t('dashboards.profiles.reset')}</ActionButton>}
        {!diff && zoomed && <FlameBasisButton basis={basis} onChange={setBasis} testId="profile-flame-basis" />}
        {onPick && zoomed && <ActionButton size="xsmall" onClick={() => onPick(top.name)} data-testid="profile-flame-sandwich">{t('dashboards.profiles.sandwichOf', { name: top.name })}</ActionButton>}
      </div>
      {diff && <DiffLegend max={diff.max} compared={compared} />}
      {menu && menuNode && <FlameMenu name={menuNode.name} path={menu} onClose={() => setMenu(null)} onSandwich={onPick} testId="profile-flame-menu" />}
      {zoomed && <FlameMinimap tree={tree} focus={focus} onFocus={setFocus} testId="profile-flame-minimap" />}
      <div className="overflow-auto">
        <svg role="group" aria-label={t('dashboards.profiles.summary', { count: layout.rects.length })} viewBox={`0 0 ${width} ${(layout.depth + 1) * ROW}`} preserveAspectRatio="xMinYMin meet" className="w-full" data-testid="profile-flame-svg">
          {layout.rects.map((r, i) => (
            <g
              key={r.path.join(SEP)}
              transform={`translate(${r.x},${r.depth * ROW})`}
              role="button"
              tabIndex={roving.tabIndex(i)}
              ref={roving.ref(i)}
              onFocus={roving.onFocus(i)}
              aria-label={label(r)}
              onClick={(e) => pick(e, r.path)}
              onKeyDown={roving.onKey(i, (e) => pick(e, r.path))}
              data-testid="profile-flame-rect"
              data-hit={r.hit ? 'true' : undefined}
              className="cursor-pointer"
            >
              <rect width={Math.max(0, r.w - 0.5)} height={ROW - 1} fill={fill(r)} fillOpacity={opacity(r)} stroke={r.hit ? 'currentColor' : undefined} />
              {r.w > 40 && <text x={3} y={ROW - 5} fontSize={12} {...FRAME_WORDS} className="pointer-events-none">{clip(r.node.name, Math.floor(r.w / 7))}</text>}
              <title>{label(r)}</title>
            </g>
          ))}
        </svg>
      </div>
      {layout.folded > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="profile-flame-more">{t('dashboards.profiles.more', { count: layout.folded })}</p>}
    </div>
  )
}

// the diff tree's widths are shares scaled by this
const DIFF_WHOLE = 1_000_000
