import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { ActionButton } from '@/components/ui/ActionButton'
import HoverCard from '@/components/ui/HoverCard'
import { useTranslation } from 'react-i18next'

import { displayValue, thresholdToken, tokenColor, tokenOfGrafanaColor } from '../format'
import { fieldFor, reduced, type PanelProps } from './common'
import { canvasFrame, frameItems } from './chartMenus'
import { dataSpan, seriesRange } from './valueOptions'
import { labelPx, linkEnds, readCanvas, zoomCanvas, type CanvasElement, type CanvasLink, type CanvasView } from './canvas'
import { SelfNote } from './selfRead'
import { useClickMenu } from './useClickMenu'
import WithValueLinks from './WithValueLinks'
import { useRoving } from './roving'
import { itemCount, NO_VALUE_LINKS, type ItemsFor, type ValueItems } from './valueItems'
import { hasTip, linkPreview } from './canvas'
import { startsDrag, tipPlace, wheelZoomDir } from './pointerMath'

const TIP_LINKS = 3

// A canvas panel: shapes and texts placed as the options place them, and a value of a series where an element reads one
// (metric-value, by the series' name). Everything is drawn in the panel's own SVG; no picture is fetched.
export default function CanvasPanel(props: PanelProps) {
  // the grants the value menus need are read only where the dashboard gave the panel its environment
  if (!props.rowEnv || !props.cluster) return <CanvasBody {...props} itemsFor={NO_VALUE_LINKS} />
  return <WithValueLinks rowEnv={props.rowEnv} cluster={props.cluster}>{(itemsFor) => <CanvasBody {...props} itemsFor={itemsFor} />}</WithValueLinks>
}

// Words with no colour of their own stand white or black on their element's fill, by the fill's luminance (y): the
// one of the two that reads at 4.5:1 or more in every colour mode. Without relative colours the class's ink stays.
const INK_Y = '(0.1791 - y) * 1000'
const inkOn = (fill: string): string => `color(from ${fill} xyz-d65 calc(${INK_Y}) calc(${INK_Y}) calc(${INK_Y}))`

function CanvasBody({ panel, result, rowEnv, itemsFor }: PanelProps & { itemsFor: ItemsFor }) {
  const { t } = useTranslation()
  const click = useClickMenu('canvas-element-menu')
  // the element under the pointer and where: a tooltip with its name, its value and where its data links lead
  const [tip, setTip] = useState<{ i: number; left: number; top: number } | null>(null)
  const frame = useRef<HTMLDivElement>(null)
  const read = useMemo(() => readCanvas(panel), [panel])
  const { elements, left, links: wires, linksLeft, panZoom, width, height } = read
  const [view, setView] = useState<CanvasView>({ zoom: 1, x: 0, y: 0 })
  const shown = panZoom ? view : { zoom: 1, x: 0, y: 0 }
  const drag = useRef<{ x: number; y: number; view: CanvasView } | null>(null)
  const links = rowEnv ? panel.fieldDefaults?.links : undefined
  // each element's words and colours are worked out again only when the answer or the panel changes, not at each move of the pointer
  const looks = useMemo(() => {
    const valueOf = (e: CanvasElement): string => {
      const i = result.frames.findIndex((f) => f.name === e.field)
      if (i < 0) return e.field === '' ? '' : panel.fieldDefaults?.noValue || '-'
      return displayValue(reduced(panel, result.frames[i]), fieldFor(panel, result.frames[i], i), panel.fieldDefaults?.noValue).text
    }
    // the colour of a series' value by its thresholds where the element names one, else the colour written; percentage
    // steps are read against the range a stat and a gauge read them against
    const span = dataSpan(result.frames)
    const colourOf = (field: string, fixed: string | undefined): string | undefined => {
      const i = field === '' ? -1 : result.frames.findIndex((f) => f.name === field)
      let token: string | undefined
      if (i >= 0) {
        const series = fieldFor(panel, result.frames[i], i)
        const { min, max } = seriesRange(series, span)
        token = thresholdToken(reduced(panel, result.frames[i]), series.thresholds, min, max)
      }
      if (token) return tokenColor(tokenOfGrafanaColor(token))
      return fixed ? tokenColor(tokenOfGrafanaColor(fixed)) : undefined
    }
    return elements.map((e) => {
      const value = valueOf(e)
      return {
        value,
        words: e.type === 'metric-value' ? value : e.text,
        fill: colourOf(e.fillField, e.fill) ?? 'none',
        stroke: e.strokeWidth > 0 ? colourOf(e.strokeField, e.stroke) : undefined,
        textFill: colourOf(e.textField, e.textColor),
      }
    })
  }, [elements, result.frames, panel])
  // each connection by the element it is drawn just before: the earlier of its two ends
  const under = useMemo(() => {
    const out = elements.map((): CanvasLink[] => [])
    for (const w of wires) out[Math.min(w.from, w.to)].push(w)
    return out
  }, [elements, wires])
  // an element is connected to the series its field names; its items are worked out at the click
  const itemsOf = (e: CanvasElement): ValueItems => {
    const hit = canvasFrame(result.frames, e.field)
    return hit ? frameItems(itemsFor, hit.frame, hit.frame.name, looks[elements.indexOf(e)].value, reduced(panel, hit.frame), links) : { chips: [], links: [] }
  }
  // which elements have something to list is worked out again only when the answer, the links or the page's environment change, not at each draw
  const listed = useMemo(() => elements.map((e) => {
    const hit = canvasFrame(result.frames, e.field)
    return !!hit && itemCount(frameItems(itemsFor, hit.frame, hit.frame.name, '', null, links)) > 0
  }), [elements, itemsFor, result.frames, links])
  const roving = useRoving(listed)
  // as on the map: Ctrl (or Cmd) with the wheel zooms, a plain wheel scrolls the page
  useEffect(() => {
    const el = frame.current
    if (!panZoom || !el) return undefined
    const onWheel = (e: WheelEvent) => {
      const dir = wheelZoomDir(e)
      if (!dir) return
      e.preventDefault()
      setView((v) => zoomCanvas(v, dir, width, height))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [panZoom, width, height])
  if (elements.length === 0) return <SelfNote tone="quiet" text={panel.fieldDefaults?.noValue || t('dashboards.canvas.none')} testId="canvas-none" />
  const open = (e: CanvasElement, at: { clientX: number; clientY: number; currentTarget?: unknown }) => click.show(at, () => itemsOf(e), `${e.name || e.type}: ${looks[elements.indexOf(e)].value}`)
  const openByKey = (e: CanvasElement) => (k: KeyboardEvent<Element>) => {
    const r = k.currentTarget.getBoundingClientRect()
    open(e, { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, currentTarget: k.currentTarget })
  }
  return (
    <div className="flex h-full min-h-0 flex-col gap-1" data-testid="canvas-panel" data-elements={elements.length}>
      {panZoom && (
        <div className="flex shrink-0 items-center gap-1" data-testid="canvas-controls">
          <ActionButton size="xsmall" onClick={() => setView(zoomCanvas(view, 'out', width, height))} disabled={view.zoom <= 1} aria-label={t('dashboards.canvas.zoomOut')} data-testid="canvas-zoom-out">-</ActionButton>
          <ActionButton size="xsmall" onClick={() => setView(zoomCanvas(view, 'in', width, height))} aria-label={t('dashboards.canvas.zoomIn')} data-testid="canvas-zoom-in">+</ActionButton>
          <ActionButton size="xsmall" onClick={() => setView({ zoom: 1, x: 0, y: 0 })} disabled={view.zoom === 1 && view.x === 0 && view.y === 0} data-testid="canvas-reset">{t('dashboards.canvas.reset')}</ActionButton>
        </div>
      )}
      <div ref={frame} className={`relative min-h-0 flex-1${panZoom ? ' touch-none' : ''}`} onPointerLeave={() => { setTip(null); drag.current = null }}
        {...(panZoom ? {
          onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => { if (startsDrag(e, !!(e.target as Element).closest('[data-menu]'))) drag.current = { x: e.clientX, y: e.clientY, view } },
          onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => {
            const from = drag.current
            const rect = frame.current?.getBoundingClientRect()
            if (!from || !rect || rect.width === 0) return
            const per = Math.max(width / rect.width, height / rect.height) / from.view.zoom
            setView({ zoom: from.view.zoom, x: from.view.x - (e.clientX - from.x) * per, y: from.view.y - (e.clientY - from.y) * per })
          },
          onPointerUp: () => { drag.current = null },
        } : {})}>
        {tip && elements[tip.i] && (
          <HoverCard role="tooltip" className="max-w-[16rem]" x={tip.left} y={tip.top} data-testid="canvas-tip">
            <div className="font-medium">{elements[tip.i].name || elements[tip.i].type}</div>
            {looks[tip.i].value !== '' && <div className="text-fg-neutral-muted">{looks[tip.i].value}</div>}
            {itemsOf(elements[tip.i]).links.slice(0, TIP_LINKS).map((l, k) => <div key={k} className="truncate text-fg-neutral-muted" data-testid="canvas-tip-link">{`${l.title} → ${linkPreview(l)}`}</div>)}
          </HoverCard>
        )}
        <svg role={listed.some(Boolean) ? 'group' : 'img'} aria-label={t('dashboards.canvas.summary', { count: elements.length })} viewBox={`${shown.x} ${shown.y} ${width / shown.zoom} ${height / shown.zoom}`} preserveAspectRatio="xMidYMid meet" className="h-full w-full" data-testid="canvas-svg">
          {elements.map((e, i) => {
            const { words: label, fill, stroke, textFill } = looks[i]
            const filled = fill !== 'none'
            const shaped = e.type === 'rectangle' || e.type === 'ellipse'
            const size = e.textSize ?? labelPx(label, e.width, e.height)
            const x = e.align === 'left' ? e.left + 4 : e.align === 'right' ? e.left + e.width - 4 : e.left + e.width / 2
            const y = e.valign === 'top' ? e.top + size / 2 + 2 : e.valign === 'bottom' ? e.top + e.height - size / 2 - 2 : e.top + e.height / 2
            return (
              <Fragment key={`${e.name}-${i}`}>
                {/* a line runs between two centres, where their words stand: under both ends, over what lies behind them */}
                {under[i].map((w, k) => {
                  const colour = w.color ? tokenColor(tokenOfGrafanaColor(w.color)) : 'var(--color-neutral)'
                  return (
                    <g key={k} pointerEvents="none" data-testid="canvas-link">
                      <line {...linkEnds(w, elements)} stroke={colour} strokeWidth={w.width} />
                    </g>
                  )
                })}
                <g data-testid="canvas-element" data-type={e.type} {...(e.rotation ? { transform: `rotate(${e.rotation} ${e.left + e.width / 2} ${e.top + e.height / 2})` } : {})}
                  {...(hasTip(listed[i], e) ? { onPointerMove: (ev: { clientX: number; clientY: number }) => setTip({ i, ...tipPlace(ev, frame.current?.getBoundingClientRect()) }), onPointerLeave: () => setTip(null) } : {})}
                  {...(listed[i] ? { ref: roving.ref(i), role: 'button', tabIndex: roving.tabIndex(i), 'aria-haspopup': 'menu' as const, 'aria-label': t('dashboards.links.menuFor', { name: e.name || e.type }), style: { cursor: 'pointer' }, 'data-menu': 'element', onClick: (ev: { clientX: number; clientY: number; currentTarget?: unknown }) => open(e, ev), onFocus: roving.onFocus(i), onKeyDown: roving.onKey(i, openByKey(e)) } : {})}>
                  {e.type === 'ellipse'
                    ? <ellipse cx={e.left + e.width / 2} cy={e.top + e.height / 2} rx={e.width / 2} ry={e.height / 2} fill={fill} stroke={stroke} strokeWidth={e.strokeWidth} />
                    : e.type === 'rectangle' && <rect x={e.left} y={e.top} width={e.width} height={e.height} rx={e.radius || undefined} fill={fill} stroke={stroke} strokeWidth={e.strokeWidth} />}
                  {label !== '' && (
                    <text x={x} y={y} fontSize={size} textAnchor={e.align === 'left' ? 'start' : e.align === 'right' ? 'end' : 'middle'} dominantBaseline="central" fill={textFill} style={!textFill && shaped && filled ? { fill: inkOn(fill) } : undefined} className={textFill ? undefined : 'fill-fg-neutral'}>{label}</text>
                  )}
                </g>
              </Fragment>
            )
          })}
        </svg>
      </div>
      <ul className="sr-only" data-testid="canvas-rows">
        {elements.map((e, i) => <li key={`${e.name}-${i}`}>{t('dashboards.canvas.row', { name: e.name || e.type, text: looks[i].words })}</li>)}
      </ul>
      {left > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="canvas-more">{t('dashboards.canvas.more', { count: left })}</p>}
      {linksLeft > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="canvas-links-left">{t('dashboards.canvas.linksLeft', { count: linksLeft })}</p>}
      {click.menu}
    </div>
  )
}
