import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import HoverCard from '@/components/ui/HoverCard'
import { useTranslation } from 'react-i18next'

import { displayValue, tokenColor, tokenOfGrafanaColor } from '../format'
import { fieldFor, reduced, type PanelProps } from './common'
import { canvasFrame, frameItems } from './chartMenus'
import { labelPx, readCanvas, type CanvasElement } from './canvas'
import { SelfNote } from './selfRead'
import { useClickMenu } from './useClickMenu'
import WithValueLinks from './WithValueLinks'
import { useRoving } from './roving'
import { itemCount, NO_VALUE_LINKS, type ItemsFor, type ValueItems } from './valueItems'
import { hasTip, linkPreview } from './canvas'
import { tipPlace } from './pointerMath'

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
  const { elements, left, width, height } = useMemo(() => readCanvas(panel), [panel])
  const links = rowEnv ? panel.fieldDefaults?.links : undefined
  const valueOf = (e: CanvasElement): string => {
    const i = result.frames.findIndex((f) => f.name === e.field)
    if (i < 0) return e.field === '' ? '' : panel.fieldDefaults?.noValue || '-'
    return displayValue(reduced(panel, result.frames[i]), fieldFor(panel, result.frames[i], i), panel.fieldDefaults?.noValue).text
  }
  const words = (e: CanvasElement): string => (e.type === 'metric-value' ? valueOf(e) : e.text)
  // an element is connected to the series its field names; its items are worked out at the click
  const itemsOf = (e: CanvasElement): ValueItems => {
    const hit = canvasFrame(result.frames, e.field)
    return hit ? frameItems(itemsFor, hit.frame, hit.frame.name, valueOf(e), reduced(panel, hit.frame), links) : { chips: [], links: [] }
  }
  // which elements have something to list is worked out again only when the answer, the links or the page's environment change, not at each draw
  const listed = useMemo(() => elements.map((e) => {
    const hit = canvasFrame(result.frames, e.field)
    return !!hit && itemCount(frameItems(itemsFor, hit.frame, hit.frame.name, '', null, links)) > 0
  }), [elements, itemsFor, result.frames, links])
  const roving = useRoving(listed)
  if (elements.length === 0) return <SelfNote tone="quiet" text={panel.fieldDefaults?.noValue || t('dashboards.canvas.none')} testId="canvas-none" />
  const open = (e: CanvasElement, at: { clientX: number; clientY: number; currentTarget?: unknown }) => click.show(at, () => itemsOf(e), `${e.name || e.type}: ${valueOf(e)}`)
  const openByKey = (e: CanvasElement) => (k: KeyboardEvent<Element>) => {
    const r = k.currentTarget.getBoundingClientRect()
    open(e, { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, currentTarget: k.currentTarget })
  }
  return (
    <div className="flex h-full min-h-0 flex-col gap-1" data-testid="canvas-panel" data-elements={elements.length}>
      <div ref={frame} className="relative min-h-0 flex-1" onPointerLeave={() => setTip(null)}>
        {tip && elements[tip.i] && (
          <HoverCard role="tooltip" className="max-w-[16rem]" x={tip.left} y={tip.top} data-testid="canvas-tip">
            <div className="font-medium">{elements[tip.i].name || elements[tip.i].type}</div>
            {valueOf(elements[tip.i]) !== '' && <div className="text-fg-neutral-muted">{valueOf(elements[tip.i])}</div>}
            {itemsOf(elements[tip.i]).links.slice(0, TIP_LINKS).map((l, k) => <div key={k} className="truncate text-fg-neutral-muted" data-testid="canvas-tip-link">{`${l.title} → ${linkPreview(l)}`}</div>)}
          </HoverCard>
        )}
        <svg role={listed.some(Boolean) ? 'group' : 'img'} aria-label={t('dashboards.canvas.summary', { count: elements.length })} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet" className="h-full w-full" data-testid="canvas-svg">
          {elements.map((e, i) => {
            const fill = e.fill ? tokenColor(tokenOfGrafanaColor(e.fill)) : 'none'
            const stroke = e.stroke && e.strokeWidth > 0 ? tokenColor(tokenOfGrafanaColor(e.stroke)) : undefined
            const label = words(e)
            const shaped = e.type === 'rectangle' || e.type === 'ellipse'
            const textFill = e.textColor ? tokenColor(tokenOfGrafanaColor(e.textColor)) : undefined
            return (
              <g key={`${e.name}-${i}`} data-testid="canvas-element" data-type={e.type}
                {...(hasTip(listed[i], e) ? { onPointerMove: (ev: { clientX: number; clientY: number }) => setTip({ i, ...tipPlace(ev, frame.current?.getBoundingClientRect()) }), onPointerLeave: () => setTip(null) } : {})}
                {...(listed[i] ? { ref: roving.ref(i), role: 'button', tabIndex: roving.tabIndex(i), 'aria-haspopup': 'menu' as const, 'aria-label': t('dashboards.links.menuFor', { name: e.name || e.type }), style: { cursor: 'pointer' }, 'data-menu': 'element', onClick: (ev: { clientX: number; clientY: number; currentTarget?: unknown }) => open(e, ev), onFocus: roving.onFocus(i), onKeyDown: roving.onKey(i, openByKey(e)) } : {})}>
                {e.type === 'ellipse'
                  ? <ellipse cx={e.left + e.width / 2} cy={e.top + e.height / 2} rx={e.width / 2} ry={e.height / 2} fill={fill} stroke={stroke} strokeWidth={e.strokeWidth} />
                  : e.type === 'rectangle' && <rect x={e.left} y={e.top} width={e.width} height={e.height} fill={fill} stroke={stroke} strokeWidth={e.strokeWidth} />}
                {label !== '' && (
                  <text x={e.left + e.width / 2} y={e.top + e.height / 2} fontSize={labelPx(label, e.width, e.height)} textAnchor="middle" dominantBaseline="central" fill={textFill} style={!textFill && shaped && e.fill ? { fill: inkOn(fill) } : undefined} className={textFill ? undefined : 'fill-fg-neutral'}>{label}</text>
                )}
              </g>
            )
          })}
        </svg>
      </div>
      <ul className="sr-only" data-testid="canvas-rows">
        {elements.map((e, i) => <li key={`${e.name}-${i}`}>{t('dashboards.canvas.row', { name: e.name || e.type, text: words(e) })}</li>)}
      </ul>
      {left > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="canvas-more">{t('dashboards.canvas.more', { count: left })}</p>}
      {click.menu}
    </div>
  )
}
