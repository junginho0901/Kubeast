import { ActionButton } from '@/components/ui/ActionButton'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { answeredAt, loadPlaces, placesVersion,subscribePlaces, tableOf } from '../transforms/places'
import { useTranslation } from 'react-i18next'

import { displayValue, tokenColor } from '../format'
import { fieldFor, optionsOf, type PanelProps } from './common'
import { frameItems } from './chartMenus'
import { asDots, dragView, geoLayers, geoLegend, layersLeft, viewPlace, GEO_LINE_MAX, GEO_SPAN_MIN,HEIGHT, landPath, linePath, project, scaleBar, viewOf, wheelView, WIDTH, zoomView, type GeoPoint, type GeoView } from './geomap/geomap'
import { startsDrag, wheelZoomDir } from './pointerMath'
import { SelfNote } from './selfRead'
import { useClickMenu } from './useClickMenu'
import WithValueLinks from './WithValueLinks'
import { useRoving } from './roving'
import { itemCount, NO_VALUE_LINKS, type ItemsFor } from './valueItems'

// A geomap panel: a marker a series that names its place in its labels (lat and lon), on the land outline inside the
// console. The outline is a separate chunk, read once when the first geomap is drawn; the map is never fetched from
// outside, so the page's content policy stays 'self'.
export default function GeomapPanel(props: PanelProps) {
  // the grants the value menus need are read only where the dashboard gave the panel its environment
  if (!props.rowEnv || !props.cluster) return <GeomapBody {...props} itemsFor={NO_VALUE_LINKS} />
  return <WithValueLinks rowEnv={props.rowEnv} cluster={props.cluster}>{(itemsFor) => <GeomapBody {...props} itemsFor={itemsFor} />}</WithValueLinks>
}

function GeomapBody({ panel, result, rowEnv, itemsFor }: PanelProps & { itemsFor: ItemsFor }) {
  const { t } = useTranslation()
  const click = useClickMenu('geomap-marker-menu')
  const places = useSyncExternalStore(subscribePlaces, placesVersion, placesVersion)
  const { points, lines, frames, noPlace, left, hidden, linesCut, need, stopped } = useMemo(
    () => geoLayers(panel, result.frames, result.tables, (kind) => tableOf(kind, answeredAt(result.readKey))),
    // `places` changes when a table the layer waits for has arrived
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [panel, result.frames, result.tables, result.readKey, places],
  )
  useEffect(() => { if (need) void loadPlaces([need]) }, [need])
  // a view named by a country waits for the country table, and draws the world until then
  const named = viewPlace(panel)
  useEffect(() => { if (named) void loadPlaces(['countries']) }, [named])
  const { lat, lon, span } = viewOf(panel, points, (kind) => tableOf(kind))
  const options = optionsOf(panel)
  const controls = (options.controls ?? {}) as { showZoom?: unknown; showScale?: unknown }
  const zoomButtons = controls.showZoom !== false
  const titled = (options.tooltip as { mode?: unknown } | undefined)?.mode !== 'none'
  const notDrawn = layersLeft(panel)
  const base = useMemo(() => ({ lat, lon, span }), [lat, lon, span])
  // the view the buttons, the wheel or a drag chose; the panel's own option is where "Reset view" goes back to (never saved)
  const [moved, setMoved] = useState<GeoView | null>(null)
  const view = moved ?? base
  const box = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; view: GeoView } | null>(null)
  const any = points.length > 0 || lines.length > 0
  const [rings, setRings] = useState<readonly string[] | null>(null)
  const [noLand, setNoLand] = useState(false)
  useEffect(() => {
    if (!any) return
    let live = true
    void import('./geomap/worldLand').then((m) => { if (live) setRings(m.WORLD_LAND) }, () => { if (live) setNoLand(true) })
    return () => { live = false }
  }, [any])
  const land = useMemo(() => (rings ? landPath(rings, view) : ''), [rings, view])
  // Ctrl (or Cmd) with the wheel zooms the map; a plain wheel still scrolls the page
  useEffect(() => {
    const el = box.current
    if (!el) return undefined
    const onWheel = (e: WheelEvent) => {
      if (!wheelZoomDir(e)) return
      e.preventDefault()
      setMoved((v) => wheelView(v ?? base, e))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [any, base])
  // drawing units to a screen pixel where the box is smaller than the drawing: the scale's words are drawn that much larger
  const [unit, setUnit] = useState(1)
  useEffect(() => {
    const el = box.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width > 0 && height > 0) setUnit(Math.max(1, WIDTH / width, HEIGHT / height))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [any])
  const legend = useMemo(() => geoLegend(panel, points), [panel, points])
  const bar = scaleBar(view)
  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!startsDrag(e, !!(e.target as Element).closest('[data-testid="geomap-marker"], button'))) return
    drag.current = { x: e.clientX, y: e.clientY, view }
  }
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    const rect = box.current?.getBoundingClientRect()
    if (!d || !rect || rect.width === 0) return
    setMoved(dragView(d, { x: e.clientX, y: e.clientY }, rect))
  }
  const onUp = () => { drag.current = null }
  const text = (p: GeoPoint) => displayValue(p.value, fieldFor(panel, frames[p.index], p.index), panel.fieldDefaults?.noValue).text
  const links = rowEnv ? panel.fieldDefaults?.links : undefined
  const itemsOf = (p: GeoPoint) => frameItems(itemsFor, frames[p.index], p.name, text(p), p.value, links)
  // which markers have something to list is worked out again only when the answer, the links or the page's environment change, not at each draw; the items themselves at a click
  const listed = useMemo(() => points.map((p) => itemCount(frameItems(itemsFor, frames[p.index], p.name, '', p.value, links)) > 0), [points, itemsFor, frames, links])
  const roving = useRoving(listed)
  const open = (p: GeoPoint, at: { clientX: number; clientY: number; currentTarget?: unknown }) => click.show(at, () => itemsOf(p), `${p.name}: ${text(p)}`)
  const openByKey = (p: GeoPoint) => (e: KeyboardEvent<Element>) => {
    const r = e.currentTarget.getBoundingClientRect()
    open(p, { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, currentTarget: e.currentTarget })
  }
  if (need) return <p className="text-xs text-fg-neutral-muted" data-testid="panel-waiting">{t('dashboards.panel.loading')}</p>
  if (stopped) return <SelfNote tone="quiet" text={stopped.why === 'tableFailed' ? t('dashboards.panel.tableFailed') : t(`dashboards.edit.xform.why.${stopped.why}`, { detail: stopped.detail, interpolation: { escapeValue: false } })} testId={stopped.why === 'tableFailed' ? 'geomap-table-failed' : 'geomap-not-read'} />
  if (!any) return <SelfNote tone="quiet" text={panel.fieldDefaults?.noValue || t('dashboards.geomap.none')} testId="geomap-none" />
  return (
    <div className="flex h-full min-h-0 flex-col gap-1 [container-type:size] [[data-fit-height]_&]:[container-type:normal]" data-testid="geomap-panel" data-points={points.length}>
      <div className="flex shrink-0 items-center gap-1 [@container(max-height:7.5rem)]:hidden" data-testid="geomap-controls">
        {zoomButtons && <><ActionButton size="xsmall" onClick={() => setMoved(zoomView(view, 'out'))} disabled={view.span >= 360} aria-label={t('dashboards.geomap.zoomOut')} data-testid="geomap-zoom-out">-</ActionButton>
        <ActionButton size="xsmall" onClick={() => setMoved(zoomView(view, 'in'))} disabled={view.span <= GEO_SPAN_MIN} aria-label={t('dashboards.geomap.zoomIn')} data-testid="geomap-zoom-in">+</ActionButton></>}
        <ActionButton size="xsmall" onClick={() => setMoved(null)} disabled={moved === null} data-testid="geomap-reset">{t('dashboards.geomap.reset')}</ActionButton>
      </div>
      <div ref={box} className="relative min-h-0 flex-1 touch-none" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={onUp} data-testid="geomap-box">
        <svg role={listed.some(Boolean) ? 'group' : 'img'} aria-label={t('dashboards.geomap.summary', { count: points.length })} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="xMidYMid meet" className="h-full w-full" data-testid="geomap-svg">
          {land && <path d={land} fill="var(--color-neutral)" fillOpacity={0.25} stroke="var(--color-neutral)" strokeOpacity={0.5} strokeWidth={0.5} data-testid="geomap-land" />}
          {lines.map((l, i) => (
            <path key={`${l.name}-${i}`} d={linePath(l.coords, view)} fill="none" stroke={tokenColor('series-1')} strokeWidth={2} data-testid="geomap-line">
              <title>{l.name}</title>
            </path>
          ))}
          {points.map((p, i) => {
            const at = project(view, p.lat, p.lon)
            return (
              <circle key={`${p.name}-${i}`} cx={at.x} cy={at.y} r={p.radius} fill={tokenColor(p.token)} fillOpacity={p.opacity ?? 0.75} data-testid="geomap-marker"
                {...(listed[i] ? { ref: roving.ref(i), role: 'button', tabIndex: roving.tabIndex(i), 'aria-haspopup': 'menu' as const, 'aria-label': t('dashboards.links.menuFor', { name: p.name }), style: { cursor: 'pointer' }, 'data-menu': 'point', onClick: (e: { clientX: number; clientY: number; currentTarget?: unknown }) => open(p, e), onFocus: roving.onFocus(i), onKeyDown: roving.onKey(i, openByKey(p)) } : {})}>
                {titled && <title>{`${p.name}: ${text(p)}`}</title>}
              </circle>
            )
          })}
          {points.map((p, i) => {
            if (!p.label) return null
            const at = project(view, p.lat, p.lon)
            return <text key={`label-${i}`} x={at.x} y={at.y - p.radius - 3 * unit} textAnchor="middle" fontSize={12 * unit} pointerEvents="none" className="fill-fg-neutral" data-testid="geomap-label">{p.label}</text>
          })}
          {controls.showScale !== false && <g transform={`translate(20,${HEIGHT - 16})`} data-testid="geomap-scale" data-km={bar.km} pointerEvents="none">
            <path d={`M0,${-4 * unit} V0 H${bar.width} V${-4 * unit}`} fill="none" stroke="currentColor" strokeWidth={1.5 * unit} className="text-fg-neutral-muted" />
            <text x={bar.width + 6 * unit} y={0} fontSize={12 * unit} strokeWidth={3 * unit} strokeLinejoin="round" style={{ stroke: 'var(--color-slate-800)', paintOrder: 'stroke' }} className="fill-fg-neutral-muted">{t('dashboards.geomap.scale', { km: bar.km })}</text>
          </g>}
        </svg>
      </div>
      <ul className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-neutral-muted [@container(max-height:7.5rem)]:hidden" aria-label={t('dashboards.geomap.legend')} data-testid="geomap-legend">
        {legend.map((l) => (
          <li key={`${l.token}${l.fixed ? '-fixed' : ''}`} className="flex items-center gap-1" data-testid="geomap-legend-item" data-token={l.token}>
            <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: tokenColor(l.token) }} />
            {l.fixed ? t('dashboards.geomap.legendFixed', { count: l.count }) : l.from === null ? t('dashboards.geomap.legendBase', { count: l.count }) : t('dashboards.geomap.legendFrom', { from: l.from, count: l.count })}
          </li>
        ))}
      </ul>
      <ul className="sr-only" data-testid="geomap-rows">
        {points.map((p, i) => <li key={`${p.name}-${i}`}>{t('dashboards.geomap.row', { name: p.name, lat: p.lat, lon: p.lon, value: text(p) })}</li>)}
        {lines.length > 0 && <li>{t('dashboards.geomap.lines', { count: lines.length })}</li>}
      </ul>
      {notDrawn.length > 0 && <p className="text-xs text-fg-neutral-muted [overflow-wrap:anywhere]" data-testid="geomap-layers-left">{t('dashboards.geomap.layersLeft', { names: notDrawn.join(', '), interpolation: { escapeValue: false } })}</p>}
      {asDots(panel) && <p className="text-xs text-fg-neutral-muted" data-testid="geomap-as-dots">{t('dashboards.geomap.asDots')}</p>}
      {noLand && <p className="text-xs text-fg-neutral-muted" data-testid="geomap-no-land">{t('dashboards.geomap.noLand')}</p>}
      {(left > 0 || noPlace > 0) &&<p className="text-xs text-fg-neutral-muted" data-testid="geomap-more">{t('dashboards.geomap.more', { count: left + noPlace })}</p>}
      {hidden > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="geomap-hidden">{t('dashboards.geomap.hidden', { count: hidden })}</p>}
      {linesCut > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="geomap-lines-cut">{t('dashboards.geomap.linesCut', { count: linesCut, limit: GEO_LINE_MAX })}</p>}
      {click.menu}
    </div>
  )
}
