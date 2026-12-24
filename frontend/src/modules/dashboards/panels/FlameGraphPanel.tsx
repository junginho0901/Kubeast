import { Badge } from '@/components/ui/Badge'
import { IconButton } from '@/components/ui/IconButton'
import { LinkButton } from '@/components/ui/LinkButton'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { Table } from '@/components/ui/Table'
import { TextField } from '@/components/ui/TextField'
import { ActionButton } from '@/components/ui/ActionButton'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { displayValue, tokenColor } from '../format'
import { functionRows, groupOf, sandwichOf } from '../profiles/model'
import { fieldFor, reduced, type PanelProps } from './common'
import { FlameBasisButton, FlameMenu, FlameMinimap } from './flame/FlameParts'
import { FRAME_WORDS } from './flame/frameWords'
import { basisTotal, buildTree, callRows, collapseTree, layoutFlame, nameToken, nodeAt, packagesOf, shareOf, stacksOf, type FlameBasis, type FlameLayout, type FlameNode, type FlameRect } from './flame/model'
import { useDrawWidth } from './flame/useDrawWidth'
import { useRoving } from './roving'
import { SelfNote } from './selfRead'

const W = 1000
const ROW = 18
const SEP = '\u0000'

type View = 'flame' | 'table' | 'tree' | 'split'
type SortBy = 'self' | 'total' | 'name'

// A flame graph panel: a stack a series (its `stack` label, or a name written "a;b;c"), its weight the series' reducer, a
// rectangle a frame, as wide as the time under it. A click on a rectangle opens its menu (show it alone, copy its name or
// stack, its sandwich, fold or unfold its package); Shift+click shows the frame at once and the root button goes back. Frames
// too narrow to draw are one grey block under their parent. The same tree is read as a flame graph, a top table, a call
// tree or the flame graph over the table. It asks for nothing of its own and draws at most FLAME_MAX_RECTS rectangles.
export default function FlameGraphPanel({ panel, result, tableView }: PanelProps) {
  const { t } = useTranslation()
  const [focus, setFocus] = useState<string[]>([])
  const [search, setSearch] = useState('')
  const [basis, setBasis] = useState<FlameBasis>('root')
  const [menu, setMenu] = useState<string[] | null>(null)
  const [view, setView] = useState<View>('flame')
  const [byPackage, setByPackage] = useState(false)
  // a press on a package in the colour legend keeps only its frames in colour ('only') or leaves them faint ('out'); the rest is drawn faint or in colour
  const [pkgFilter, setPkgFilter] = useState<{ mode: 'only' | 'out'; group: string } | null>(null)
  // the packages folded into one frame each, or all of them
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set())
  const [foldAll, setFoldAll] = useState(false)
  const [sandwich, setSandwich] = useState('')
  const [sortBy, setSortBy] = useState<SortBy>('self')
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const [box, width] = useDrawWidth(W)
  const plain = useMemo(
    () => buildTree(stacksOf(result.frames.map((f, i) => ({ name: f.name, labels: f.labels, weight: reduced(panel, f), index: i })))),
    [panel, result.frames],
  )
  const tree = useMemo(() => (foldAll || folded.size > 0 ? collapseTree(plain, groupOf, (g) => foldAll || folded.has(g)) : plain), [plain, folded, foldAll])
  const field = result.frames.length > 0 ? fieldFor(panel, result.frames[0], 0) : undefined
  const top = nodeAt(tree, focus) ?? tree
  const shownFocus = useMemo(() => (nodeAt(tree, focus) ? focus : []), [tree, focus])
  const layout = useMemo(() => layoutFlame(tree, shownFocus, width, search), [tree, shownFocus, width, search])
  const packages = useMemo(() => (byPackage ? packagesOf(tree, groupOf) : []), [byPackage, tree])
  const sand = useMemo(() => (sandwich ? sandwichOf(tree, sandwich) : null), [tree, sandwich])
  // the whole graph's root ("all") is no function: the table starts at its children
  const rows = useMemo(() => {
    const r = functionRows(top)
    return top === tree ? { ...r, rows: r.rows.filter((row) => row.name !== tree.name) } : r
  }, [top, tree])
  const callers = useMemo(() => (sand ? layoutFlame(sand.callers, [], width) : null), [sand, width])
  const callees = useMemo(() => (sand ? layoutFlame(sand.callees, [], width) : null), [sand, width])
  // one Tab stop for each drawing, the arrows move among its frames
  const mainRoving = useRoving(layout.rects.map(() => true))
  const callersRoving = useRoving(callers?.rects.map(() => true) ?? [])
  const calleesRoving = useRoving(callees?.rects.map(() => true) ?? [])
  if (tree.total <= 0) return <SelfNote tone="quiet" text={panel.fieldDefaults?.noValue || t('dashboards.flame.none')} testId="flame-none" />
  const text = (v: number) => displayValue(v, field, panel.fieldDefaults?.noValue).text
  const whole = basisTotal(tree, top, basis)
  const share = (n: FlameNode) => `${(shareOf(n, whole) * 100).toFixed(1)}%`
  const label = (r: FlameRect) => t('dashboards.flame.row', { name: r.node.name, total: text(r.node.total), self: text(r.node.self), share: share(r.node) })
  const menuNode = menu ? nodeAt(tree, menu) : null
  const tokenOf = (name: string) => tokenColor(nameToken(byPackage ? groupOf(name) : name))
  // a frame the package filter leaves out of colour
  const outOfFilter = (name: string) => !!pkgFilter && byPackage && (pkgFilter.mode === 'only' ? groupOf(name) !== pkgFilter.group : groupOf(name) === pkgFilter.group)
  const pick = (e: { shiftKey: boolean }, path: string[]) => (e.shiftKey ? setFocus(path) : setMenu(path))
  const zoomed = top !== tree
  const mode: View = tableView ? 'table' : view
  const toggle = (name: string) => {
    const g = groupOf(name)
    setFolded((s) => {
      const next = new Set(s)
      if (next.has(name)) next.delete(name)
      else next.add(g)
      return next
    })
    setFocus([])
    setMenu(null)
  }
  const groupAction = (name: string) => {
    if (foldAll) return undefined
    return { label: t(folded.has(name) ? 'dashboards.flame.expandGroup' : 'dashboards.flame.collapseGroup', { group: folded.has(name) ? name : groupOf(name) }), run: () => toggle(name) }
  }
  const setAll = (on: boolean) => {
    setFoldAll(on)
    setFolded(new Set())
    setFocus([])
  }
  const drawing = (l: FlameLayout, roving: ReturnType<typeof useRoving>, key: string, onPick: (e: { shiftKey: boolean }, path: string[]) => void, find: string, testId = 'flame-svg', rowLabel: (r: FlameRect) => string = label) => (
    <svg key={key} role="group" aria-label={t('dashboards.flame.summary', { count: l.rects.length, total: text(l.rects[0]?.node.total ?? 0) })} viewBox={`0 0 ${width} ${(l.depth + 1) * ROW}`} preserveAspectRatio="xMinYMin meet" className="w-full" data-testid={testId}>
      {l.rects.map((r, i) => (
        <g
          key={r.path.join(SEP)}
          transform={`translate(${r.x},${r.depth * ROW})`}
          role="button"
          tabIndex={roving.tabIndex(i)}
          ref={roving.ref(i)}
          onFocus={roving.onFocus(i)}
          aria-haspopup="menu"
          aria-label={rowLabel(r)}
          onClick={(e) => onPick(e, r.path)}
          onKeyDown={roving.onKey(i, (e) => onPick(e, r.path))}
          data-testid="flame-rect"
          data-hit={r.hit ? 'true' : undefined}
          className="cursor-pointer"
        >
          <rect width={Math.max(0, r.w - 0.5)} height={ROW - 1} fill={tokenOf(r.node.name)} fillOpacity={(find && !r.hit) || outOfFilter(r.node.name) ? 0.25 : 0.85} stroke={r.hit ? 'currentColor' : undefined} />
          {r.w > 40 && <text x={3} y={ROW - 5} fontSize={12} {...FRAME_WORDS} className="pointer-events-none">{clip(r.node.name, Math.floor(r.w / 7))}</text>}
          <title>{rowLabel(r)}</title>
        </g>
      ))}
      {l.rests.map((r) => (
        <rect key={`rest${r.path.join(SEP)}`} x={r.x} y={r.depth * ROW} width={Math.max(1, r.w - 0.5)} height={ROW - 1} fill="var(--color-neutral)" fillOpacity={0.45} data-testid="flame-rest" data-count={r.count}>
          <title>{t('dashboards.flame.rest', { count: r.count })}</title>
        </rect>
      ))}
    </svg>
  )
  const flame = (
    <div className="min-h-0 flex-1 overflow-auto">{drawing(layout, mainRoving, 'main', pick, search)}</div>
  )
  const topTable = <TopTable rows={rows.rows} total={top.total} text={text} sortBy={sortBy} onSort={setSortBy} search={search} onPick={(name) => setSandwich(name)} />
  const callTree = (
    <CallTree top={top} base={shownFocus} opened={opened} onToggle={(key) => setOpened((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n })} label={(n) => `${n.name}: ${text(n.total)} (${share(n)})`} onMenu={(path) => setMenu(path)} />
  )
  // the sandwich of the function a name in the table asked for: drawn under the table in the table view as well
  const sandwichBlock = (
    <>
      {sand && callers && callees && (
        <section className="flex flex-col gap-1" data-testid="flame-sandwich">
          <h3 className="text-label-title text-fg-neutral">{t('dashboards.flame.sandwich', { name: sandwich, total: text(sand.total), self: text(sand.self) })}</h3>
          <p className="text-xs text-fg-neutral-muted">{t('dashboards.flame.callers')}</p>
          {drawing(callers, callersRoving, 'callers', (e, path) => (e.shiftKey ? undefined : setSandwich(path[path.length - 1] ?? sandwich)), '', 'flame-callers', (r) => t('dashboards.flame.row', { name: r.node.name, total: text(r.node.total), self: text(r.node.self), share: `${(shareOf(r.node, sand.total) * 100).toFixed(1)}%` }))}
          <p className="text-xs text-fg-neutral-muted">{t('dashboards.flame.callees')}</p>
          {drawing(callees, calleesRoving, 'callees', (e, path) => (e.shiftKey ? undefined : setSandwich(path[path.length - 1] ?? sandwich)), '', 'flame-callees', (r) => t('dashboards.flame.row', { name: r.node.name, total: text(r.node.total), self: text(r.node.self), share: `${(shareOf(r.node, sand.total) * 100).toFixed(1)}%` }))}
          <ActionButton size="xsmall" className="self-start" onClick={() => setSandwich('')} data-testid="flame-sandwich-close">{t('dashboards.flame.closeSandwich')}</ActionButton>
        </section>
      )}
      {sandwich && !sand && <p className="text-xs text-fg-neutral-muted" data-testid="flame-sandwich-gone">{t('dashboards.flame.sandwichGone', { name: sandwich })}</p>}
    </>
  )
  if (tableView) return <div ref={box} className="flex h-full min-h-0 flex-col gap-1 overflow-auto" data-testid="flame-table-view">{topTable}{sandwichBlock}</div>
  return (
    <div ref={box} className="flex h-full min-h-0 flex-col gap-1 [container-type:size] [[data-fit-height]_&]:[container-type:normal]" data-testid="flame-panel" data-rects={layout.rects.length}>
      <div className="flex flex-wrap items-center gap-2 text-xs [@container(max-height:7.5rem)]:hidden">
        <TextField
          size="tiny"
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label={t('dashboards.flame.search')}
          placeholder={t('dashboards.flame.search')}
          className="w-40"
          data-testid="flame-search"
        />
        <SegmentedControl aria-label={t('dashboards.flame.view')} className="[&>button]:min-h-6 [&>button]:px-3 [&>button]:text-xs" value={view} onValueChange={setView} data-testid="flame-views" options={(['flame', 'table', 'tree', 'split'] as const).map((v) => ({ value: v, label: t(`dashboards.flame.views.${v}`), testId: `flame-view-${v}` }))} />
        <ActionButton size="xsmall" aria-pressed={byPackage} onClick={() => setByPackage(!byPackage)} data-testid="flame-colour">{t('dashboards.flame.byPackage')}</ActionButton>
        <ActionButton size="xsmall" aria-pressed={foldAll} onClick={() => setAll(!foldAll)} data-testid="flame-fold-all">{t(foldAll ? 'dashboards.flame.expandAll' : 'dashboards.flame.collapseAll')}</ActionButton>
        {focus.length > 0 && (
          <ActionButton size="xsmall" onClick={() => setFocus([])} data-testid="flame-reset">
            {t('dashboards.flame.reset')}
          </ActionButton>
        )}
        {zoomed && <FlameBasisButton basis={basis} onChange={setBasis} />}
        <span className="truncate text-fg-neutral-muted" data-testid="flame-top">{t('dashboards.flame.top', { name: top.name, total: text(top.total) })}</span>
      </div>
      {(zoomed || sandwich || foldAll || folded.size > 0 || search !== '' || (byPackage && pkgFilter)) && (
        <div className="flex flex-wrap items-center gap-1 text-xs" role="group" aria-label={t('dashboards.flame.status')} data-testid="flame-status">
          {zoomed && <Pill testId="flame-pill-focus" text={t('dashboards.flame.pillFocus', { name: top.name })} clear={t('dashboards.flame.clear')} onClear={() => setFocus([])} />}
          {sandwich && <Pill testId="flame-pill-sandwich" text={t('dashboards.flame.pillSandwich', { name: sandwich })} clear={t('dashboards.flame.clear')} onClear={() => setSandwich('')} />}
          {foldAll && <Pill testId="flame-pill-fold" text={t('dashboards.flame.pillFoldAll')} clear={t('dashboards.flame.clear')} onClear={() => setAll(false)} />}
          {[...folded].map((g) => <Pill key={g} testId="flame-pill-fold" text={t('dashboards.flame.pillFold', { group: g })} clear={t('dashboards.flame.clear')} onClear={() => setFolded((s) => { const n = new Set(s); n.delete(g); return n })} />)}
          {byPackage && pkgFilter && <Pill testId="flame-pill-package" text={t(pkgFilter.mode === 'only' ? 'dashboards.flame.pillOnly' : 'dashboards.flame.pillOut', { group: pkgFilter.group })} clear={t('dashboards.flame.clear')} onClear={() => setPkgFilter(null)} />}
          {search !== '' && <Pill testId="flame-pill-search" text={t('dashboards.flame.pillSearch', { text: search })} clear={t('dashboards.flame.clear')} onClear={() => setSearch('')} />}
        </div>
      )}
      {byPackage && packages.length > 0 && mode !== 'table' && mode !== 'tree' && (
        <ul className="flex flex-wrap items-center gap-1 text-xs" aria-label={t('dashboards.flame.legend')} data-testid="flame-legend">
          {packages.map((p) => {
            const only = pkgFilter?.group === p.group && pkgFilter.mode === 'only'
            const out = pkgFilter?.group === p.group && pkgFilter.mode === 'out'
            return (
              <li key={p.group} data-testid="flame-legend-item" data-group={p.group}>
                <Badge className="gap-1">
                <span aria-hidden className="inline-block h-2 w-2 rounded-full" style={{ background: tokenColor(nameToken(p.group)) }} />
                <ActionButton variant="ghost" size="tiny" pressed={only} className="-my-1.5 min-w-6 max-w-[12rem] px-0" title={t('dashboards.flame.legendOnly', { group: p.group })} onClick={() => setPkgFilter(only ? null : { mode: 'only', group: p.group })} data-testid="flame-legend-only"><span className="truncate">{p.group}</span></ActionButton>
                <IconButton size="tiny" pressed={out} className="-my-1.5" icon="⊘" aria-label={t('dashboards.flame.legendOut', { group: p.group })} title={t('dashboards.flame.legendOut', { group: p.group })} onClick={() => setPkgFilter(out ? null : { mode: 'out', group: p.group })} data-testid="flame-legend-out" />
                </Badge>
              </li>
            )
          })}
        </ul>
      )}
      {menu && menuNode && <FlameMenu name={menuNode.name} path={menu} onClose={() => setMenu(null)} onFocus={setFocus} onSandwich={setSandwich} group={groupAction(menuNode.name)} />}
      {zoomed && mode !== 'table' && mode !== 'tree' && <FlameMinimap tree={tree} focus={focus} onFocus={setFocus} />}
      {(mode === 'flame' || mode === 'split') && flame}
      {mode === 'table' && topTable}
      {mode === 'tree' && callTree}
      {mode === 'split' && topTable}
      {sandwichBlock}
      {layout.folded > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="flame-more">{t('dashboards.flame.more', { count: layout.folded })}</p>}
    </div>
  )
}

function clip(s: string, max: number): string {
  return s.length <= max ? s : max > 1 ? `${s.slice(0, max - 1)}…` : ''
}

function Pill({ text, clear, onClear, testId }: { text: string; clear: string; onClear: () => void; testId: string }) {
  return (
    <Badge className="gap-1" data-testid={testId}>
      {text}
      <IconButton size="tiny" className="-my-1.5 -mr-1.5" icon="×" aria-label={`${clear}: ${text}`} onClick={onClear} data-testid={`${testId}-clear`} />
    </Badge>
  )
}

/** The functions of the shown frame by name with their own and total time, sorted by the header pressed; a click on a name asks for its sandwich. */
function TopTable({ rows, total, text, sortBy, onSort, search, onPick }: { rows: { name: string; self: number; total: number }[]; total: number; text: (v: number) => string; sortBy: SortBy; onSort: (s: SortBy) => void; search: string; onPick: (name: string) => void }) {
  const { t } = useTranslation()
  const needle = search.trim().toLowerCase()
  const shown = rows
    .filter((r) => needle === '' || r.name.toLowerCase().includes(needle))
    .sort((a, b) => (sortBy === 'name' ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : sortBy === 'total' ? b.total - a.total || b.self - a.self : b.self - a.self || b.total - a.total))
  const head = (by: SortBy, key: string) => (
    <th scope="col" aria-sort={sortBy === by ? (by === 'name' ? 'ascending' : 'descending') : 'none'} className="px-1 text-left font-medium">
      <ActionButton size="xsmall" onClick={() => onSort(by)} data-testid={`flame-sort-${by}`}>{t(key)}</ActionButton>
    </th>
  )
  return (
    <div className="min-h-0 flex-1 overflow-auto text-xs" data-testid="flame-table" data-sort={sortBy}>
      <Table size="dense">
        <thead><tr>{head('name', 'dashboards.flame.col.name')}{head('self', 'dashboards.flame.col.self')}{head('total', 'dashboards.flame.col.total')}</tr></thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.name} data-testid="flame-table-row">
              <td className="max-w-0 truncate px-1"><LinkButton tone="neutral" className="text-fg-neutral min-w-0 max-w-full truncate text-left" onClick={() => onPick(r.name)} data-testid="flame-table-pick">{r.name}</LinkButton></td>
              <td className="px-1 tabular-nums">{text(r.self)}</td>
              <td className="px-1 tabular-nums">{text(r.total)}{total > 0 ? ` (${((r.total / total) * 100).toFixed(1)}%)` : ''}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  )
}

/** The frames under the shown one as a tree to open one level at a time; a press on a name opens its menu. */
function CallTree({ top, base, opened, onToggle, label, onMenu }: { top: FlameNode; base: readonly string[]; opened: ReadonlySet<string>; onToggle: (key: string) => void; label: (n: FlameNode) => string; onMenu: (path: string[]) => void }) {
  const { t } = useTranslation()
  const rows = callRows(top, base, opened)
  return (
    <ul role="tree" aria-label={t('dashboards.flame.views.tree')} className="min-h-0 flex-1 overflow-auto text-xs" data-testid="flame-tree">
      {rows.map((r) => (
        <li key={r.path.join(SEP)} role="treeitem" aria-expanded={r.hasKids ? r.open : undefined} aria-level={r.depth + 1} style={{ paddingLeft: r.depth * 12 }} className="flex items-center gap-1" data-testid="flame-tree-row">
          {r.hasKids
            ? <button type="button" className="relative w-4 before:absolute before:-inset-x-[5px] before:inset-y-0 before:content-['']" aria-label={t(r.open ? 'dashboards.flame.closeNode' : 'dashboards.flame.openNode', { name: r.node.name })} onClick={() => onToggle(r.path.join(SEP))} data-testid="flame-tree-toggle">{r.open ? '▾' : '▸'}</button>
            : <span className="w-4" />}
          <button type="button" className="truncate text-left" onClick={() => onMenu(r.path)} data-testid="flame-tree-name">{label(r.node)}</button>
        </li>
      ))}
    </ul>
  )
}
