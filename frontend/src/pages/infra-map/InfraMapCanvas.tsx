// The canvas and the names over it: pointer and keys move the camera, a click or a tap selects.
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { BADGE_CLASS } from '@/components/ui/badgeTone'
import { Chip, ChipGroup } from '@/components/ui/Chip'
import HelpBubble from '@/components/ui/HelpBubble'
import { Check } from '@/components/ui/icons'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import type { ViewName } from './camera'
import { labelsOf, measureWith, NARROW, placeLabels, type Label, type Measure, type Placed } from './labels'
import { greyCss } from './palette'
import { createScene, type MapScene, type SceneData } from './scene'
import type { Found } from './view'

interface Props {
  data: Omit<SceneData, 'palette'> & { palette: SceneData['palette'] | null }
  selected: Found | null
  label: string
  strict: boolean
  onShown: (shown: SceneData['shown']) => void
  onSelect: (found: Found | null) => void
  onUnavailable: () => void
  onLost: () => void
}

// a fill of the state's colour over the ground, opaque: a name never shows the map through it
const TAG = 'rounded-r1_5 px-2 py-1 font-bold shadow-md'
const TONE: Record<Label['tone'], string> = {
  plain: 'rounded-r1_5 border border-stroke-neutral-muted bg-bg-layer-default px-2 py-0.5 text-fg-neutral shadow-md',
  // the list's badge colours over the page's ground: its fill is see-through, a name is not
  error: 'rounded-r1_5 bg-bg-layer-default font-bold shadow-md',
  warn: 'rounded-r1_5 bg-bg-layer-default font-bold shadow-md',
  selected: `${TAG} bg-bg-neutral-inverted text-fg-neutral-inverted`,
  // a halo of the ground keeps a name readable on a plate
  layer: 'font-bold text-fg-neutral-muted [text-shadow:0_0_3px_var(--color-bg-layer-default),0_0_3px_var(--color-bg-layer-default)]',
  plate: 'font-medium text-fg-neutral-muted [text-shadow:0_0_3px_var(--color-bg-layer-default),0_0_3px_var(--color-bg-layer-default)]',
}
/** the tones the list beside the map gives the same states */
const BADGE: Partial<Record<Label['tone'], string>> = { error: BADGE_CLASS.critical, warn: BADGE_CLASS.warning }
/** ms the view must stand still before places for the names are looked for again */
const SETTLE = 120

export default function InfraMapCanvas({ data, selected, label, strict, onShown, onSelect, onUnavailable, onLost }: Props) {
  const { t } = useTranslation()
  const box = useRef<HTMLDivElement>(null)
  const holder = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const scene = useRef<MapScene | null>(null)
  const hover = useRef<Found | null>(null)
  const drag = useRef(new Map<number, { x: number; y: number }>())
  const travelled = useRef(0)
  const [labels, setLabels] = useState<Placed[]>([])
  const settle = useRef(0)
  const measure = useRef<Measure | undefined>(undefined)
  const [view, setView] = useState<ViewName>('3d')
  const legendId = useId()

  const names = {
    entries: 'Ingresses, HTTPRoutes',
    services: 'Services',
    nodes: 'Nodes, Pods',
    unscheduled: t('infraMap.notScheduled', { defaultValue: 'Not scheduled' }),
    noZone: t('infraMap.noZone', { defaultValue: 'No zone' }),
    nodeNotRead: t('infraMap.nodeNotRead', { defaultValue: 'status not read' }),
  }
  // what the frame callback reads is the newest of each, not what the scene was made with
  const latest = useRef({ data, names, selected })
  latest.current = { data, names, selected }

  const relabel = useCallback(() => {
    const el = box.current
    const { data, names, selected } = latest.current
    if (!scene.current || !el || !data.palette) return
    const made = scene.current
    const canvas = { width: el.clientWidth, height: el.clientHeight }
    const found = labelsOf((p) => made.project(p), data, names, selected, hover.current, { narrow: canvas.width < NARROW })
    measure.current ??= typeof getComputedStyle === 'function' ? measureWith(getComputedStyle(el).fontFamily) : undefined
    setLabels(placeLabels(found.labels, canvas, found, measure.current))
  }, [])

  // after a frame that moved: the names are taken down and placed again once the view stands still
  const moved = useCallback(() => {
    setLabels((now) => (now.length ? [] : now))
    window.clearTimeout(settle.current)
    settle.current = window.setTimeout(relabel, SETTLE)
  }, [relabel])

  const events = useRef({ onUnavailable, onLost })
  events.current = { onUnavailable, onLost }

  useEffect(() => {
    // a canvas of its own for every renderer: dispose loses the context for good (and StrictMode runs this twice)
    const el = document.createElement('canvas')
    el.className = 'block h-full w-full touch-none'
    el.tabIndex = 0
    el.setAttribute('role', 'application')
    el.setAttribute('aria-describedby', legendId)
    el.dataset.testid = 'infra-map-canvas'
    holder.current!.append(el)
    canvas.current = el
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const made = createScene(el, { strict, still, onFrame: moved })
    if (!made) {
      el.remove()
      events.current.onUnavailable()
      return
    }
    scene.current = made
    const lost = () => events.current.onLost()
    el.addEventListener('webglcontextlost', lost)
    // held: the observer also reports the box as it is removed, when the ref is already empty
    const around = box.current!
    const size = () => made.setSize(around.clientWidth, around.clientHeight)
    size()
    const observer = new ResizeObserver(size)
    observer.observe(around)
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      made.zoom(Math.exp(-e.deltaY * 0.0015))
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer.disconnect()
      window.clearTimeout(settle.current)
      el.removeEventListener('wheel', wheel)
      // before dispose, which loses the context itself
      el.removeEventListener('webglcontextlost', lost)
      made.dispose()
      el.remove()
      scene.current = null
    }
  }, [strict, moved, legendId])

  useEffect(() => canvas.current?.setAttribute('aria-label', label), [label, strict])

  const { model, layout, palette, related, lines, shown } = data
  useEffect(() => {
    if (palette) scene.current?.setData({ model, layout, palette, related, lines, shown, selected })
  }, [model, layout, palette, related, lines, shown, selected, strict])

  const at = (e: PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const down = (e: PointerEvent) => {
    holder.current!.setPointerCapture(e.pointerId)
    if (drag.current.size === 0) travelled.current = 0
    drag.current.set(e.pointerId, at(e))
  }
  const move = (e: PointerEvent) => {
    const to = at(e)
    const from = drag.current.get(e.pointerId)
    if (!from) {
      const found = scene.current?.pick(to.x, to.y) ?? null
      if (found?.kind !== hover.current?.kind || found?.index !== hover.current?.index) {
        hover.current = found
        relabel()
      }
      return
    }
    const other = [...drag.current].find(([id]) => id !== e.pointerId)?.[1]
    drag.current.set(e.pointerId, to)
    travelled.current += Math.abs(to.x - from.x) + Math.abs(to.y - from.y)
    if (other) {
      const before = Math.hypot(from.x - other.x, from.y - other.y)
      if (before > 0) scene.current?.zoom(Math.hypot(to.x - other.x, to.y - other.y) / before)
    } else if (e.shiftKey) scene.current?.pan(to.x - from.x, to.y - from.y)
    else scene.current?.rotate((from.x - to.x) * 0.008, (from.y - to.y) * 0.006)
  }
  const up = (e: PointerEvent) => {
    if (!drag.current.delete(e.pointerId)) return
    if (drag.current.size === 0 && travelled.current < 6 && e.type === 'pointerup') {
      const p = at(e)
      onSelect(scene.current?.pick(p.x, p.y) ?? null)
    }
  }
  const keys = (e: KeyboardEvent) => {
    const s = scene.current
    if (!s) return
    if (e.key === 'ArrowLeft') s.rotate(0.15, 0)
    else if (e.key === 'ArrowRight') s.rotate(-0.15, 0)
    else if (e.key === 'ArrowUp') s.rotate(0, -0.1)
    else if (e.key === 'ArrowDown') s.rotate(0, 0.1)
    else if (e.key === '+' || e.key === '=') s.zoom(1.2)
    else if (e.key === '-') s.zoom(1 / 1.2)
    else if (e.key === 'Escape') onSelect(null)
    else return
    e.preventDefault()
  }

  const dark = !!palette?.dark
  const chip = (key: 'services' | 'entries', text: string) => (
    <Chip size="medium" look="outlineWeak" selected={shown[key]} prefixIcon={shown[key] ? <Check className="h-3.5 w-3.5" /> : undefined} onClick={() => onShown({ ...shown, [key]: !shown[key] })}>
      {text}
    </Chip>
  )
  const square = (tone: 'ok' | 'node' | 'unknown') => (
    <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-sm ${tone === 'unknown' ? 'border border-stroke-neutral-contrast' : ''}`} style={{ background: greyCss(tone, dark) }} />
  )
  const key = (mark: ReactNode, text: string) => <span className="inline-flex items-center gap-1.5">{mark}{text}</span>
  const controls = t('infraMap.controlsText', { defaultValue: 'Drag or arrow keys turn, Shift+drag moves, wheel or + − zooms, Esc deselects. A circle marks an error and a triangle a warning. A pale outlined box is unknown; a node that was not read is one. The name of a healthy object shows under the pointer, selected, or (but for pods) linked to the selection.' })

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2 [container-type:inline-size]">
      <ChipGroup aria-label={t('infraMap.layers', { defaultValue: 'Layers' })}>
        {chip('services', 'Services')}
        {chip('entries', 'Ingresses, HTTPRoutes')}
      </ChipGroup>
      {/* no taller than the map can fill: in a tall window it does not float small in the middle */}
      <div ref={box} className="relative h-[min(60vh,95cqw)] min-h-[320px] overflow-hidden rounded-r4 border border-stroke-neutral-muted bg-bg-layer-default min-[820px]:h-[min(calc(100vh-270px-var(--app-bar-h,0px)),105cqw)]">
        <div
          ref={holder}
          // the canvas fills a box that clips: its focus ring is drawn inside
          className="h-full w-full [&>canvas:focus-visible]:-outline-offset-2"
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onPointerLeave={() => {
            hover.current = null
            relabel()
          }}
          onKeyDown={keys}
        />
        <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
          <svg className="absolute inset-0 h-full w-full stroke-fg-neutral-subtle">
            {labels.map((l) => l.lead && <line key={l.key} x1={l.lead[0]} y1={l.lead[1]} x2={l.lead[2]} y2={l.lead[3]} strokeWidth={1} />)}
          </svg>
          {labels.map((l) => (
            <div key={l.key} data-tone={l.tone} data-x={l.x} data-y={l.y} style={{ left: l.left, top: l.top, width: l.width, height: l.height }} className={`absolute flex items-center justify-center overflow-hidden whitespace-nowrap text-xs leading-4 ${TONE[l.tone]}`}>
              {BADGE[l.tone] ? <span className={`${BADGE[l.tone]} !border-0 flex h-full w-full items-center justify-center`}>{l.text}</span> : l.text}
            </div>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div id={legendId} className="relative flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-neutral-muted" data-testid="infra-map-legend">
          {key(<span aria-hidden="true" className="font-bold text-fg-critical">✕</span>, t('infraMap.state.error', { defaultValue: 'Error' }))}
          {key(<span aria-hidden="true" className="font-bold text-fg-warning">▲</span>, t('infraMap.state.warn', { defaultValue: 'Warning' }))}
          {key(square('unknown'), t('infraMap.state.unknown', { defaultValue: 'Unknown' }))}
          {key(square('node'), 'Node')}
          {key(square('ok'), t('infraMap.state.ok', { defaultValue: 'OK' }))}
          <HelpBubble aria-label={t('infraMap.controls', { defaultValue: 'Controls' })} title={t('infraMap.controls', { defaultValue: 'Controls' })} description={controls} />
          <span className="sr-only">{controls}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            value={view}
            onValueChange={(v) => {
              setView(v)
              scene.current?.view(v)
            }}
            aria-label={t('infraMap.view', { defaultValue: 'View' })}
            options={[
              { value: '3d', label: '3D' },
              { value: 'front', label: 'Front' },
              { value: 'top', label: 'Top' },
            ]}
          />
          <ActionButton size="small" aria-label={t('infraMap.zoomOut', { defaultValue: 'Zoom out' })} onClick={() => scene.current?.zoom(1 / 1.25)}>−</ActionButton>
          <ActionButton size="small" aria-label={t('infraMap.zoomIn', { defaultValue: 'Zoom in' })} onClick={() => scene.current?.zoom(1.25)}>+</ActionButton>
        </div>
      </div>
    </div>
  )
}
