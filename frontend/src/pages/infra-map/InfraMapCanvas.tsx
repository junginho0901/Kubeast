// The canvas and the names over it: pointer and keys move the camera, a click or a tap selects.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import type { ViewName } from './camera'
import { placeLabels, type Label } from './labels'
import { createScene, type MapScene, type SceneData } from './scene'
import type { Found } from './view'

interface Props {
  data: Omit<SceneData, 'palette'> & { palette: SceneData['palette'] | null }
  selected: Found | null
  label: string
  strict: boolean
  onSelect: (found: Found | null) => void
  onUnavailable: () => void
  onLost: () => void
}

const TONE: Record<Label['tone'], string> = {
  plain: 'bg-bg-layer-default text-fg-neutral border-stroke-neutral-weak',
  layer: 'bg-bg-layer-default text-fg-neutral-muted border-transparent font-medium',
  warn: 'bg-bg-layer-default text-fg-neutral border-stroke-warning-solid',
  error: 'bg-bg-layer-default text-fg-neutral border-stroke-critical-solid',
}

function labelsOf(scene: MapScene, data: SceneData, names: { entries: string; services: string; nodes: string; unscheduled: string; noZone: string }, selected: Found | null, hover: Found | null): Label[] {
  const out: Label[] = []
  const add = (key: string, text: string, p: [number, number, number], priority: number, tone: Label['tone']) => {
    const at = scene.project(p)
    if (at) out.push({ key, text, x: at.x, y: at.y, priority, tone })
  }
  const { model, layout, shown } = data
  const is = (found: Found | null, kind: Found['kind'], i: number) => found?.kind === kind && found.index === i
  for (const kind of ['nodes', 'pods', 'services', 'entries'] as const) {
    if ((kind === 'services' && !shown.services) || (kind === 'entries' && !shown.entries)) continue
    model[kind].forEach((object, i) => {
      const box = layout[kind][i]
      if (!box) return
      const problem = object.state === 'error' || object.state === 'warn'
      const priority = is(hover, kind, i) ? 0 : is(selected, kind, i) ? 1 : problem ? 2 : kind === 'entries' ? 4 : kind === 'services' ? 5 : 6
      // a healthy pod has a name only under the pointer or selected
      if (kind === 'pods' && priority > 2) return
      add(object.id, object.name, [box.p[0], box.p[1] + box.s[1] / 2, box.p[2]], priority, object.state === 'error' ? 'error' : object.state === 'warn' ? 'warn' : 'plain')
    })
  }
  for (const plate of layout.plates) {
    if ((plate.kind === 'namespace' && !shown.services) || (plate.kind === 'entries' && !shown.entries)) continue
    if (plate.kind === 'entries') continue
    const text = plate.kind === 'unscheduled' ? (layout.unscheduledHidden ? `${names.unscheduled} (+${layout.unscheduledHidden})` : names.unscheduled) : plate.name || names.noZone
    add(`plate:${plate.kind}:${plate.name}`, text, [plate.x, plate.y, plate.z + plate.d / 2], 3, 'layer')
  }
  const side = (key: string, text: string, y: number) => add(key, text, [-layout.width / 2 - 2, y, 0], 1.5, 'layer')
  if (shown.entries && layout.entries.length) side('layer:entries', names.entries, layout.entries[0].p[1])
  if (shown.services && layout.services.length) side('layer:services', names.services, layout.services[0].p[1])
  if (layout.nodes.length || layout.pods.length) side('layer:nodes', names.nodes, 1)
  return out
}

export default function InfraMapCanvas({ data, selected, label, strict, onSelect, onUnavailable, onLost }: Props) {
  const { t } = useTranslation()
  const box = useRef<HTMLDivElement>(null)
  const holder = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const scene = useRef<MapScene | null>(null)
  const hover = useRef<Found | null>(null)
  const drag = useRef(new Map<number, { x: number; y: number }>())
  const travelled = useRef(0)
  const [labels, setLabels] = useState<Label[]>([])
  const [view, setView] = useState<ViewName>('3d')

  const names = {
    entries: 'Ingresses',
    services: 'Services',
    nodes: 'Nodes, Pods',
    unscheduled: 'Not scheduled',
    noZone: t('infraMap.noZone', { defaultValue: 'No zone' }),
  }
  // what the frame callback reads is the newest of each, not what the scene was made with
  const latest = useRef({ data, names, selected })
  latest.current = { data, names, selected }

  const relabel = useCallback(() => {
    const el = box.current
    const { data, names, selected } = latest.current
    if (!scene.current || !el || !data.palette) return
    setLabels(placeLabels(labelsOf(scene.current, data as SceneData, names, selected, hover.current), { width: el.clientWidth, height: el.clientHeight }))
  }, [])

  const events = useRef({ onUnavailable, onLost })
  events.current = { onUnavailable, onLost }

  useEffect(() => {
    // a canvas of its own for every renderer: dispose loses the context for good (and StrictMode runs this twice)
    const el = document.createElement('canvas')
    el.className = 'block h-full w-full touch-none'
    el.tabIndex = 0
    el.setAttribute('role', 'application')
    el.dataset.testid = 'infra-map-canvas'
    holder.current!.append(el)
    canvas.current = el
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const made = createScene(el, { strict, still, onFrame: relabel })
    if (!made) {
      el.remove()
      events.current.onUnavailable()
      return
    }
    scene.current = made
    const lost = () => events.current.onLost()
    el.addEventListener('webglcontextlost', lost)
    const size = () => made.setSize(box.current!.clientWidth, box.current!.clientHeight)
    size()
    const observer = new ResizeObserver(size)
    observer.observe(box.current!)
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      made.zoom(Math.exp(-e.deltaY * 0.0015))
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer.disconnect()
      el.removeEventListener('wheel', wheel)
      // before dispose, which loses the context itself
      el.removeEventListener('webglcontextlost', lost)
      made.dispose()
      el.remove()
      scene.current = null
    }
  }, [strict, relabel])

  useEffect(() => canvas.current?.setAttribute('aria-label', label), [label, strict])

  const { model, layout, palette, related, lines, shown } = data
  useEffect(() => {
    if (palette) scene.current?.setData({ model, layout, palette, related, lines, shown })
  }, [model, layout, palette, related, lines, shown, strict])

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

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <div ref={box} className="relative h-[60vh] min-h-[320px] overflow-hidden rounded-r4 border border-stroke-neutral-muted min-[820px]:h-[calc(100vh-240px-var(--app-bar-h,0px))]">
        <div
          ref={holder}
          className="h-full w-full"
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onKeyDown={keys}
        />
        <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
          {labels.map((l) => (
            <div key={l.key} style={{ left: l.x, top: l.y }} className={`absolute max-w-[220px] -translate-x-1/2 -translate-y-full truncate rounded-full border px-1.5 text-xs leading-[18px] ${TONE[l.tone]}`}>
              {l.text}
            </div>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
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
  )
}
