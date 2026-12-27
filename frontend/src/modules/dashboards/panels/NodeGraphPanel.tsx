import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { tokenColor } from '../format'
import { putValues } from '../variables'
import type { PanelProps } from './common'
import { readCalls, type CallsAnswer } from './consoleReads'
import { GRAPH_EVERY_MS, graphWindow, nodeGraphOptions } from './listKinds'
import { boxName, connectionsUnread, dropsUnread, edgePath, failuresUnread, findNodes, graphShown, gridOf, layoutOf, LOOSE_GAP, pathPoint, pickedName, placeNumbers, edgeNumbers, findOffered, findPlace, rankNodes, rankOffered, NUMBER_CHAR_W, NUMBER_H, NUMBER_PAD, nodeStats, NODE_H, NODE_W, replayAt, relatedTo, replaySteps, serviceMapAddress, straightPath, unreadSources, trafficAvailable, trafficPeriod, TRAFFIC_MAX_NODES, zoomStep, ZOOM_MAX, ZOOM_MIN, type GraphArrangement, type GraphEdge, type GraphLayout, type GraphNode } from './nodeGraph'
import { useRoving } from './roving'
import { CutNote, NoCalls, SourceNotes } from './graphNotes'
import { SelfNote } from './selfRead'
import { dragScroll, startsDrag, tipPlace, wheelZoomDir } from './pointerMath'
import { useTell } from './selfState'
import { ValueMenu, type Anchor } from './ValueMenu'
import { seriesLinkRow } from './dataLinks'
import { NO_VALUE_LINKS, type ItemsFor, type MenuEntry, type ValueItems } from './valueItems'
import WithValueLinks from './WithValueLinks'
import { Toggle } from '../edit/controls'
import type { PanelViewer } from '../panelState'
import { appMapAddress, isAppKind } from '../appMap/appMap'
import { Box } from '@/components/ui/Box'
import HoverCard from '@/components/ui/HoverCard'
import { ListItem } from '@/components/ui/ListItem'
import { TextField } from '@/components/ui/TextField'
import { ActionButton } from '@/components/ui/ActionButton'
import { isImeKey } from '@/utils/ime'

// A node graph panel (the service map): who calls whom in one namespace, from the call graph the Resource Graph route
// answers with include=calls (the traces' service graph metrics and Hubble's, both from the cluster's Prometheus, read
// as the signed-in person, at most 100 calls) — the same answer the AI's resource_graph tool reads, so the picture and
// its answer agree. It is one read of that route for the dashboard's range, whole minutes so that a sliding "now" is one
// read a minute whatever the dashboard's refresh, and it reads nothing while the panel is off the screen. With
// features.callGraph off the route answers no calls and the panel says so.
export default function NodeGraphPanel({ panel, cluster, fromMs, toMs, writeText, active = false, onSelf, rowEnv, onViewer }: PanelProps) {
  const { t } = useTranslation()
  // the boxes past the maxNodes limit come back when asked: a view choice, never saved
  const [showHidden, setShowHidden] = useState(false)
  const opts = nodeGraphOptions(panel)
  const written = writeText ? writeText(opts.namespace) : { text: opts.namespace, values: [] }
  const namespace = putValues(written.text, written.values).trim()
  const askable = namespace !== '' && !namespace.includes('$') && !!cluster
  const window = graphWindow(fromMs, toMs, Date.now())
  const read = useQuery<CallsAnswer | null>({
    queryKey: ['dashboards', 'nodegraph', cluster ?? '', namespace, window.start, window.end],
    queryFn: ({ signal }) => readCalls(cluster ?? '', namespace, window, signal),
    enabled: active && askable,
    retry: false,
    staleTime: GRAPH_EVERY_MS,
  })
  const calls = read.data === undefined ? undefined : read.data ?? offAnswer
  const layout = calls && calls.available ? layoutOf(calls, showHidden ? { ...opts, maxNodes: undefined } : opts) : undefined
  const shown = graphShown({ askable, namespace, calls, layout, active, loading: read.isLoading, error: read.error })
  useTell(onSelf, shown)

  if (!askable) return <SelfNote tone="quiet" text={t(namespace === '' ? 'dashboards.lists.graph.noNamespace' : 'dashboards.lists.graph.namespaceUnset', { namespace })} testId="nodegraph-no-namespace" />
  if (read.error) {
    const refused = shown.state === 'refused'
    return (
      <SelfNote tone={shown.state === 'limited' ? 'quiet' : 'failed'} text={refused ? t('dashboards.lists.refused', { reason: shown.reason }) : t('dashboards.lists.failed', { reason: shown.reason })} testId="nodegraph-error">
        {!refused && <ActionButton size="xsmall" onClick={() => void read.refetch()} data-testid="nodegraph-retry">{t('dashboards.issue.retry')}</ActionButton>}
      </SelfNote>
    )
  }
  if (!calls) return <p className="text-xs text-fg-neutral-muted" data-testid="panel-waiting">{active ? t('dashboards.panel.loading') : ''}</p>
  if (!calls.available) return <SelfNote tone="quiet" text={t(`dashboards.lists.graph.reason.${calls.reason || 'off'}`, { defaultValue: t('dashboards.lists.graph.reason.failed') })} testId="nodegraph-unavailable" />
  if (!layout || layout.nodes.length === 0) return <NoCalls calls={calls} text={panel.fieldDefaults?.noValue || (opts.errorsOnly && calls.edges.length > 0 ? t(allRead(calls) ? 'dashboards.lists.graph.noFailing' : 'dashboards.lists.graph.noFailingRead') : undefined)} testId="nodegraph-none" />
  const hidden = showHidden ? undefined : () => setShowHidden(true)
  // the grants the box menus need are read only where the dashboard gave the panel its environment
  if (!rowEnv || !cluster) return <GraphDrawing layout={layout} calls={calls} onShowHidden={hidden} cluster={cluster} onViewer={onViewer} />
  return <WithValueLinks rowEnv={rowEnv} cluster={cluster}>{(itemsFor) => <GraphDrawing layout={layout} calls={calls} itemsFor={itemsFor} onShowHidden={hidden} cluster={cluster} onViewer={onViewer} />}</WithValueLinks>
}

// whether "no call failed" can be said: every source, every call, every call's failures and the drops were read
const allRead = (calls: CallsAnswer): boolean => unreadSources(calls).length === 0 && !connectionsUnread(calls) && !dropsUnread(calls) && !calls.truncated && !calls.edges.some(failuresUnread)

const offAnswer: CallsAnswer = { available: false, reason: 'off', sources: [], paths: [], suspects: [], edges: [], edges_total: 0 }

type Picked = { kind: 'node'; id: string } | { kind: 'edge'; key: string }
interface OpenMenu { items: ValueItems; entries: MenuEntry[]; anchor: Anchor; header: string; opener: { focus?: () => void } | null }

/** The picture: boxes and curves in the theme's tokens, the state also in words (a mark in the box, a dash on a failing call, a list for a screen reader). */
export function GraphDrawing({ layout: answered, calls, itemsFor = NO_VALUE_LINKS, onShowHidden, cluster, onViewer }: { layout: GraphLayout; calls: CallsAnswer; itemsFor?: ItemsFor; onShowHidden?: () => void; cluster?: string; onViewer?: (v: PanelViewer | undefined) => void }) {
  const { t } = useTranslation()
  // an end with no name is said in words, everywhere a box's name is
  const unnamed = t('dashboards.appMap.unnamed')
  const layered = useMemo(() => ({ ...answered, nodes: answered.nodes.map((n) => (n.label ? n : { ...n, label: unnamed })) }), [answered, unnamed])
  const [scale, setScale] = useState(1)
  const [traffic, setTraffic] = useState(false)
  const [arrange, setArrange] = useState<GraphArrangement>('layered')
  // the box or line a click picked: the rest is drawn faint until the menu's entry is pressed again
  const [picked, setPicked] = useState<Picked | null>(null)
  const [hover, setHover] = useState<Picked | null>(null)
  // the balloon of the box or line under the pointer: where it is in the panel
  const [tip, setTip] = useState<{ what: Picked; left: number; top: number } | null>(null)
  const frame = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<OpenMenu | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  // the search text and the match the Enter key stands on (-1: none yet); numbers on the lines are off until asked, and not kept
  const [findText, setFindText] = useState('')
  // the ranking of the boxes by need, worked out from the graph drawn (nothing is read for it)
  const [ranking, setRanking] = useState(false)
  const [findAt, setFindAt] = useState(-1)
  const [numbers, setNumbers] = useState(false)
  // the replay's step (null: off), and whether it runs by itself
  const [step, setStep] = useState<number | null>(null)
  const [playing, setPlaying] = useState(false)
  const layout = useMemo(() => (arrange === 'grid' ? gridOf(layered) : layered), [arrange, layered])
  const steps = replaySteps(layout)
  const canTraffic = trafficAvailable(layout)
  const still = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
  useEffect(() => {
    if (!playing) return undefined
    const id = window.setInterval(() => setStep((s) => {
      if (s === null || s >= steps - 1) { setPlaying(false); return s }
      return s + 1
    }), 900)
    return () => window.clearInterval(id)
  }, [playing, steps])
  // Ctrl (or Cmd) with the wheel zooms the picture; a plain wheel scrolls the page as before. The listener is not passive so the page does not zoom too.
  useEffect(() => {
    const el = scroller.current
    if (!el) return undefined
    const onWheel = (e: WheelEvent) => {
      const dir = wheelZoomDir(e)
      if (!dir) return
      e.preventDefault()
      setScale((s) => zoomStep(s, dir))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])
  // a press on an empty place and a drag moves the picture inside its frame (a box or a line keeps its click)
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const target = e.target as Element
    if (!startsDrag(e, !!target.closest('[data-testid="nodegraph-node"], [data-testid="nodegraph-edge-hit"]')) || !scroller.current) return
    drag.current = { x: e.clientX, y: e.clientY, left: scroller.current.scrollLeft, top: scroller.current.scrollTop }
  }
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || !scroller.current) return
    const to = dragScroll(d, { x: e.clientX, y: e.clientY })
    scroller.current.scrollLeft = to.left
    scroller.current.scrollTop = to.top
  }
  const onPointerUp = () => { drag.current = null }
  const byId = new Map(layout.nodes.map((n) => [n.id, n]))
  const unknownNamespace = t('dashboards.lists.graph.namespaceUnknown')
  // a box's name in words: with its Namespace (or that it is unknown) when another box has the same name
  const shownName = (n: GraphNode): string => (n.apart === '' ? `${n.label} (${unknownNamespace})` : boxName(n))
  const nameOf = (id: string): string => { const n = byId.get(id); return n ? shownName(n) : id }
  const unreadLines = layout.edges.filter((e) => e.unread && !e.failing).length
  const notRead = (unread: number): string => (unread > 0 ? t('dashboards.lists.graph.boxUnread', { unread }) : '')
  const unreadLeftOut = layout.unread - layout.edges.filter((e) => e.unread).length
  const finding = findText.trim() !== ''
  const matches = useMemo(() => findNodes(layout.nodes, findText), [layout, findText])
  const ranked = useMemo(() => (ranking ? rankNodes(layout) : []), [ranking, layout])
  const matched = new Set(matches)
  const searchable = findOffered(layout.nodes.length, findText)
  const shownNow = step === null ? null : replayAt(layout, step)
  const busiest = Math.max(0, ...layout.edges.map((e) => e.requests))
  // one Tab stop for the drawing, the arrows move among its boxes and then its lines
  const roving = useRoving([
    ...layout.nodes.map((n) => !shownNow || shownNow.nodes.has(n.id)),
    ...layout.edges.map((e) => byId.has(e.from) && byId.has(e.to) && (!shownNow || shownNow.edges.has(e.key))),
  ])
  const boxAt = new Map(layout.nodes.map((n, i) => [n.id, i]))
  const lines = (e: GraphEdge) => (arrange === 'grid' && byId.get(e.from) && byId.get(e.to) ? straightPath(byId.get(e.from) as GraphNode, byId.get(e.to) as GraphNode) : edgePath(byId.get(e.from) as GraphNode, byId.get(e.to) as GraphNode))
  // what is held under the pointer (or the focus) lights its neighbours for as long as it is; else what a menu picked
  const active = hover ?? picked
  const related = (kind: 'node' | 'edge', id: string): boolean => relatedTo(layout, active, kind, id)
  // the numbers' places are worked out once per drawing (not per pointer move): busiest lines first, so the same lines keep theirs
  // eslint-disable-next-line react-hooks/exhaustive-deps -- lines is a new function each draw; it follows layout and arrange
  const spots = useMemo(() => (numbers ? placeNumbers(layout, (e) => lines(e)) : { placed: [], dropped: 0 }), [layout, arrange, numbers])
  // a line the pointer is on or a menu picked keeps its numbers even where no room was found for them
  const held = active?.kind === 'edge' ? layout.edges.find((e) => e.key === active.key) : undefined
  const withHeld = (() => {
    if (!numbers || !held || spots.placed.some((p) => p.key === held.key)) return spots.placed
    const text = edgeNumbers(held)
    const a = byId.get(held.from)
    const b = byId.get(held.to)
    if (text === '' || !a || !b) return spots.placed
    const w = text.length * NUMBER_CHAR_W + NUMBER_PAD
    const m = pathPoint(lines(held), 0.5)
    return [...spots.placed, { key: held.key, text, x: m.x - w / 2, y: m.y - NUMBER_H / 2, w, h: NUMBER_H }]
  })()
  const left = Math.max(0, spots.dropped - (held && !spots.placed.some((p) => p.key === held.key) ? 1 : 0))
  const tellName = pickedName(layout, picked)
  useEffect(() => { onViewer?.(tellName || numbers ? { ...(tellName ? { picked: tellName } : {}), ...(numbers ? { edge_numbers: true as const } : {}) } : undefined) }, [tellName, numbers, onViewer])
  useEffect(() => () => onViewer?.(undefined), [onViewer])
  const chipsOf = (ids: string[]): ValueItems => {
    const seen = new Set<string>()
    const chips: ValueItems['chips'] = []
    for (const id of ids) {
      const n = byId.get(id)
      if (!n || Object.keys(n.labels).length === 0) continue
      for (const c of itemsFor(seriesLinkRow(n.label, n.labels, '', null), n.labels, undefined).chips) {
        const k = `${c.kind}/${c.namespace ?? ''}/${c.name}`
        if (!seen.has(k)) { seen.add(k); chips.push(c) }
      }
    }
    return { chips, links: [] }
  }
  const open = (at: { clientX: number; clientY: number; currentTarget?: unknown }, what: Picked, ids: string[], header: string, appNode?: GraphNode) => {
    const on = picked !== null && JSON.stringify(picked) === JSON.stringify(what)
    const entry: MenuEntry = { key: 'pick', label: t(on ? 'dashboards.lists.graph.menu.unpick' : 'dashboards.lists.graph.menu.pick'), testId: 'nodegraph-menu-pick', onSelect: () => setPicked(on ? null : what) }
    const items = chipsOf(ids)
    // the service map of the namespace is a link (a middle click or Ctrl+click opens it in a tab), offered where the person may open the namespace
    const ns = items.chips.find((c) => c.kind === 'Namespace')?.name
    const entries: MenuEntry[] = [entry]
    if (ns) entries.push({ key: 'servicemap', label: t('dashboards.lists.graph.menu.serviceMap', { namespace: ns }), testId: 'nodegraph-menu-servicemap', href: serviceMapAddress(ns, cluster) })
    // a workload's box leads to its App map: the app in the middle of its callers and callees
    if (appNode && isAppKind(appNode.sub) && appNode.labels.namespace) entries.push({ key: 'appmap', label: t('dashboards.lists.graph.menu.appMap'), testId: 'nodegraph-menu-appmap', href: appMapAddress({ namespace: appNode.labels.namespace, kind: appNode.sub, name: appNode.label, cluster }) })
    setMenu({ items, entries, anchor: { left: at.clientX, right: at.clientX, top: at.clientY, bottom: at.clientY }, header, opener: (at.currentTarget as { focus?: () => void } | null | undefined) ?? null })
  }
  const tipAt = (what: Picked) => (e: { clientX: number; clientY: number }) => {
    setTip({ what, ...tipPlace(e, frame.current?.getBoundingClientRect()) })
  }
  // the lines of a balloon: a box's name, kind, namespace, health with its signals and calls; a line's ends and numbers
  const tipLines = (what: Picked): string[] => {
    if (what.kind === 'node') {
      const n = byId.get(what.id)
      if (!n) return []
      const s = calls.suspects.find((x) => x.id === n.id)
      const out = [`${boxName(n)} (${n.sub})`]
      if (n.labels.namespace) out.push(t('dashboards.lists.graph.tip.namespace', { namespace: n.labels.namespace }))
      out.push(t(`dashboards.lists.graph.tip.health.${n.health}`) + (s && s.signals.length > 0 ? `: ${s.signals.join(', ')}` : ''))
      out.push(nodeHeader(n))
      return out
    }
    const e = layout.edges.find((x) => x.key === what.key)
    if (!e) return []
    return edgeText(t, e, nameOf(e.from), nameOf(e.to)).split(', ')
  }
  const nodeHeader =(n: GraphNode) => { const s = nodeStats(layout, n.id); return t('dashboards.lists.graph.menu.node', { name: shownName(n), sub: n.sub, out: s.out, into: s.in, failing: s.failing }) + notRead(s.unread) }
  const openNode = (n: GraphNode, e: { clientX: number; clientY: number; currentTarget?: unknown }) => open(e, { kind: 'node', id: n.id }, [n.id], nodeHeader(n), n)
  const openEdge = (e: GraphEdge, at: { clientX: number; clientY: number; currentTarget?: unknown }) => open(at, { kind: 'edge', key: e.key }, [e.from, e.to], edgeText(t, e, nameOf(e.from), nameOf(e.to)))
  const byKey = (act: (e: { clientX: number; clientY: number; currentTarget?: unknown }) => void) => (k: ReactKeyboardEvent<Element>) => {
    if (k.key !== 'Enter' && k.key !== ' ') return
    k.preventDefault()
    const r = k.currentTarget.getBoundingClientRect()
    act({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, currentTarget: k.currentTarget })
  }
  // Enter goes to the next match (scrolls to it and picks it), Esc clears the search; only what is drawn is looked at
  const goTo = (id: string) => {
    const n = byId.get(id)
    const box = scroller.current
    const svg = svgRef.current
    if (!n) return
    setPicked({ kind: 'node', id })
    if (box && svg) {
      box.scrollLeft = Math.max(0, ((n.x + NODE_W / 2 + 4) / (layout.width + 8)) * svg.clientWidth - box.clientWidth / 2)
      box.scrollTop = Math.max(0, ((n.y + NODE_H / 2 + 4) / (layout.height + 8)) * svg.clientHeight - box.clientHeight / 2)
    }
  }
  const onFindKey = (k: ReactKeyboardEvent<Element>) => {
    if (k.key === 'Escape') { k.preventDefault(); k.stopPropagation(); setFindText(''); setFindAt(-1); return }
    if (k.key !== 'Enter' || matches.length === 0 || isImeKey(k)) return
    k.preventDefault()
    const next = (findAt >= 0 && findAt < matches.length ? findAt + 1 : 0) % matches.length
    setFindAt(next)
    goTo(matches[next])
  }
  const loose = layout.nodes.filter((n) => n.loose)
  const looseTop = loose.length > 0 && arrange === 'layered' && loose.length < layout.nodes.length ? Math.min(...loose.map((n) => n.y)) : null
  return (
    <div ref={frame} className="relative flex h-full min-h-0 flex-col gap-1" data-testid="nodegraph-panel" data-nodes={layout.nodes.length} data-edges={layout.edges.length}>
      {tip && !menu && (
        <HoverCard role="tooltip" className="max-w-[18rem]" x={tip.left} y={tip.top} data-testid="nodegraph-tip">
          {tipLines(tip.what).map((line, i) => <div key={i} className={i === 0 ? 'font-medium' : 'text-fg-neutral-muted'}>{line}</div>)}
        </HoverCard>
      )}
      <div className="flex shrink-0 flex-wrap items-center gap-1" data-testid="nodegraph-zoom">
        <ActionButton size="xsmall" onClick={() => setScale((s) => zoomStep(s, 'out'))} disabled={scale <= ZOOM_MIN} aria-label={t('dashboards.lists.graph.zoomOut')} data-testid="nodegraph-zoom-out">-</ActionButton>
        <ActionButton size="xsmall" onClick={() => setScale((s) => zoomStep(s, 'in'))} disabled={scale >= ZOOM_MAX} aria-label={t('dashboards.lists.graph.zoomIn')} data-testid="nodegraph-zoom-in">+</ActionButton>
        <ActionButton size="xsmall" onClick={() => setScale(1)} disabled={scale === 1} data-testid="nodegraph-zoom-fit">{t('dashboards.lists.graph.zoomFit')}</ActionButton>
        <ActionButton size="xsmall" aria-pressed={arrange === 'grid'} onClick={() => setArrange(arrange === 'grid' ? 'layered' : 'grid')} data-testid="nodegraph-grid" data-arrange={arrange}>{t('dashboards.lists.graph.grid')}</ActionButton>
        <div className="ml-2">
          <Toggle on={traffic && canTraffic} disabled={!canTraffic} onChange={setTraffic} testId="nodegraph-traffic">{t('dashboards.lists.graph.traffic')}</Toggle>
        </div>
        {!canTraffic && layout.nodes.length > TRAFFIC_MAX_NODES && <span className="text-xs text-fg-neutral-muted" data-testid="nodegraph-traffic-off">{t('dashboards.lists.graph.trafficOff', { max: TRAFFIC_MAX_NODES })}</span>}
        <ActionButton size="xsmall" aria-pressed={step !== null} onClick={() => { setPlaying(false); setStep(step === null ? 0 : null) }} data-testid="nodegraph-replay">{t('dashboards.lists.graph.replay')}</ActionButton>
        {step !== null && (
          <>
            <ActionButton size="xsmall" onClick={() => { if (!playing && step >= steps - 1) setStep(0); setPlaying((p) => !p) }} data-testid="nodegraph-replay-play">{playing ? t('dashboards.lists.graph.replayPause') : t('dashboards.lists.graph.replayPlay')}</ActionButton>
            <ActionButton size="xsmall" disabled={step <= 0} onClick={() => { setPlaying(false); setStep(step - 1) }} aria-label={t('dashboards.lists.graph.replayBack')} data-testid="nodegraph-replay-back">‹</ActionButton>
            <ActionButton size="xsmall" disabled={step >= steps - 1} onClick={() => { setPlaying(false); setStep(step + 1) }} aria-label={t('dashboards.lists.graph.replayNext')} data-testid="nodegraph-replay-next">›</ActionButton>
            <span className="text-xs text-fg-neutral-muted" role="status" data-testid="nodegraph-replay-step">{t('dashboards.lists.graph.replayStep', { step: step + 1, total: steps })}</span>
          </>
        )}
        <div className="ml-2">
          <Toggle on={numbers} onChange={setNumbers} testId="nodegraph-numbers-toggle">{t('dashboards.lists.graph.numbers')}</Toggle>
        </div>
        {searchable && (
          <TextField size="tiny" type="search" className="ml-2 w-32" value={findText} onChange={(e) => { setFindText(e.target.value); setFindAt(-1) }} onKeyDown={onFindKey} placeholder={t('dashboards.lists.graph.find')} aria-label={t('dashboards.lists.graph.find')} data-testid="nodegraph-find" />
        )}
        {searchable && finding && (
          <span className="text-xs text-fg-neutral-muted" role="status" data-testid="nodegraph-find-status">
            {findPlace(findAt, matches.length) === null ? t('dashboards.lists.graph.foundCount', { count: matches.length }) : t('dashboards.lists.graph.found', { at: findPlace(findAt, matches.length), count: matches.length })}
            {layout.hiddenNodes > 0 && ` · ${t('dashboards.lists.graph.findHidden', { count: layout.hiddenNodes, defaultValue: '{{count}} more boxes are hidden by the limit.' })}`}
          </span>
        )}
        {rankOffered(layout.nodes.length) && <ActionButton size="xsmall" aria-pressed={ranking} onClick={() => setRanking((r) => !r)} data-testid="nodegraph-rank-toggle">{t('dashboards.lists.graph.rank.toggle')}</ActionButton>}
        {picked && <ActionButton size="xsmall" onClick={() => setPicked(null)} data-testid="nodegraph-unpick">{t('dashboards.lists.graph.menu.unpick')}</ActionButton>}
      </div>
      {ranking && rankOffered(layout.nodes.length) && (
        <Box padding="none" className="max-h-40 shrink-0 overflow-auto text-xs">
        <ol className="list-none" aria-label={t('dashboards.lists.graph.rank.title')} data-testid="nodegraph-rank">
          {ranked.map((r) => (
            <li key={r.id}>
              <ListItem className="px-2 py-1 text-xs" onPress={() => goTo(r.id)} data-testid="nodegraph-rank-row" data-rank={r.rank}>
                <span className="flex items-center gap-2">
                <span className="w-8 shrink-0 text-right tabular-nums text-fg-neutral-muted">{r.rank}</span>
                <span className="min-w-0 flex-1 truncate text-fg-neutral" title={r.label}>{r.label}</span>
                <span className="shrink-0 tabular-nums text-fg-neutral-muted">{t('dashboards.lists.graph.rank.numbers', { requests: r.requests, failing: r.failing }) + notRead(r.unread)}</span>
                </span>
              </ListItem>
            </li>
          ))}
        </ol>
        </Box>
      )}
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerLeave={onPointerUp} data-testid="nodegraph-scroller">
      <svg ref={svgRef} role="group" aria-label={t('dashboards.lists.graph.summary', { nodes: layout.nodes.length, edges: layout.edges.length })} viewBox={`-4 -4 ${layout.width + 8} ${layout.height + 8}`} preserveAspectRatio="xMidYMid meet" style={{ width: `${scale * 100}%`, height: `${scale * 100}%` }} data-testid="nodegraph-svg" data-scale={scale}>
        <g fill="none" strokeLinecap="round">
          {layout.edges.map((e, j) => {
            const mark = layout.nodes.length + j
            const a = byId.get(e.from)
            const b = byId.get(e.to)
            if (!a || !b || (shownNow && !shownNow.edges.has(e.key))) return null
            const d = lines(e)
            return (
              <g key={e.key} opacity={related('edge', e.key) ? 1 : 0.2}>
                <path d={d} stroke={tokenColor(e.token)} strokeWidth={e.width} strokeDasharray={e.failing ? '5 3' : e.unread ? '1 4' : undefined} data-testid="nodegraph-edge" data-token={e.token}>
                  <title>{edgeText(t, e, shownName(a), shownName(b))}</title>
                </path>
                {traffic && canTraffic && e.requests > 0 && (
                  <path d={d} stroke="currentColor" className="text-fg-neutral" strokeWidth={e.width + 1} strokeDasharray="1 11" data-testid="nodegraph-traffic-dash" data-period={trafficPeriod(e.requests, busiest)}>
                    {!still && <animate attributeName="stroke-dashoffset" from="12" to="0" dur={`${trafficPeriod(e.requests, busiest)}s`} repeatCount="indefinite" />}
                  </path>
                )}
                <path d={d} stroke="transparent" strokeWidth={Math.max(10, e.width + 8)} pointerEvents="stroke" role="button" tabIndex={roving.tabIndex(mark)} ref={roving.ref(mark)} aria-haspopup="menu" aria-label={t('dashboards.links.menuFor', { name: edgeText(t, e, shownName(a), shownName(b)) })} style={{ cursor: 'pointer' }} onPointerEnter={(ev) => { setHover({ kind: 'edge', key: e.key }); tipAt({ kind: 'edge', key: e.key })(ev) }} onPointerMove={tipAt({ kind: 'edge', key: e.key })} onPointerLeave={() => { setHover(null); setTip(null) }} onFocus={() => { roving.onFocus(mark)(); setHover({ kind: 'edge', key: e.key }) }} onBlur={() => setHover(null)} onClick={(ev) => openEdge(e, ev)} onKeyDown={roving.onKey(mark, byKey((at) => openEdge(e, at)))} data-testid="nodegraph-edge-hit" />
              </g>
            )
          })}
        </g>
        {looseTop !== null && <text x={0} y={looseTop - LOOSE_GAP / 2 + 4} fontSize={11} className="fill-fg-neutral-muted" data-testid="nodegraph-loose-title">{t('dashboards.lists.graph.loose', { count: loose.length })}</text>}
        {layout.nodes.filter((n) => !shownNow || shownNow.nodes.has(n.id)).map((n) => (
          <g key={n.id} transform={`translate(${n.x},${n.y})`} opacity={finding ? (matched.has(n.id) ? 1 : 0.2) : related('node', n.id) ? 1 : 0.35} role="button" tabIndex={roving.tabIndex(boxAt.get(n.id) ?? 0)} ref={roving.ref(boxAt.get(n.id) ?? 0)} aria-haspopup="menu" aria-label={t('dashboards.links.menuFor', { name: shownName(n) })} style={{ cursor: 'pointer' }} onPointerEnter={(e) => { setHover({ kind: 'node', id: n.id }); tipAt({ kind: 'node', id: n.id })(e) }} onPointerMove={tipAt({ kind: 'node', id: n.id })} onPointerLeave={() => { setHover(null); setTip(null) }} onFocus={() => { roving.onFocus(boxAt.get(n.id) ?? 0)(); setHover({ kind: 'node', id: n.id }) }} onBlur={() => setHover(null)} onClick={(e) => openNode(n, e)} onKeyDown={roving.onKey(boxAt.get(n.id) ?? 0, byKey((at) => openNode(n, at)))} data-testid="nodegraph-node" data-health={n.health} data-found={finding && matched.has(n.id) ? 'true' : undefined} data-loose={n.loose ? 'true' : undefined}>
            <rect width={NODE_W} height={NODE_H} rx={8} className="fill-bg-neutral-weak" stroke={tokenColor(n.health === 'error' ? 'state-crit' : n.health === 'warn' ? 'state-warn' : 'neutral')} strokeWidth={finding && matched.has(n.id) ? 3 : n.health === 'ok' ? 1 : 2.5} strokeDasharray={n.health === 'warn' ? '4 2' : undefined} />
            <text x={8} y={15} fontSize={11} className="fill-fg-neutral">{`${finding && matched.has(n.id) ? '✓ ' : ''}${n.health === 'ok' ? '' : '! '}${cut(n.label, 20)}`}</text>
            <text x={8} y={28} fontSize={11} className="fill-fg-neutral-muted">{n.apart === undefined ? cut(n.sub, 20) : placeAndKind(n.apart || unknownNamespace, n.sub)}</text>
          </g>
        ))}
        {numbers && (
          <g data-testid="nodegraph-numbers" pointerEvents="none">
            {withHeld.map((p) => (!shownNow || shownNow.edges.has(p.key)) && (
              <g key={p.key} data-testid="nodegraph-number" data-edge={p.key}>
                <rect x={p.x} y={p.y} width={p.w} height={p.h} rx={3} className="fill-bg-layer-default" stroke="currentColor" strokeWidth={0.5} style={{ color: 'var(--color-hairline)' }} />
                <text x={p.x + p.w / 2} y={p.y + p.h - 3} fontSize={11} textAnchor="middle" className="fill-fg-neutral">{p.text}</text>
              </g>
            ))}
          </g>
        )}
      </svg>
      </div>
      <ul className="sr-only" data-testid="nodegraph-edges">
        {layout.edges.map((e) => <li key={e.key}>{edgeText(t, e, nameOf(e.from), nameOf(e.to))}</li>)}
      </ul>
      {(layout.left > 0 || calls.truncated) && <CutNote shown={layout.edges.length} total={calls.edges_total} more={!calls.truncated || calls.edges_total > calls.edges.length} testId="nodegraph-more" />}
      {unreadLines > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="nodegraph-unread-note">{t('dashboards.lists.graph.unreadLines', { lines: unreadLines })}</p>}
      {unreadLeftOut > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="nodegraph-unread-left-out">{t('dashboards.lists.graph.unreadLeftOut', { lines: unreadLeftOut })}</p>}
      {numbers && left > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="nodegraph-numbers-hidden">{t('dashboards.lists.graph.numbersHidden', { count: left })}</p>}
      {layout.hiddenNodes > 0 && onShowHidden && (
        <p className="flex items-center gap-2 text-xs text-fg-neutral-muted" data-testid="nodegraph-hidden">
          {t('dashboards.lists.graph.hidden', { count: layout.hiddenNodes })}
          <ActionButton size="xsmall" onClick={onShowHidden} data-testid="nodegraph-hidden-show">{t('dashboards.lists.graph.hiddenShow')}</ActionButton>
        </p>
      )}
      <SourceNotes calls={calls} />
      {menu && <ValueMenu items={menu.items} entries={menu.entries} anchor={menu.anchor} header={menu.header} listTestId="nodegraph-menu" onClose={(restore) => { setMenu(null); if (restore) menu.opener?.focus?.() }} />}
    </div>
  )
}

const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

// the second line of a box told apart by its Namespace: both where they fit, else the Namespace alone, cut in the
// middle so that two that start alike still differ
function placeAndKind(namespace: string, kind: string): string {
  const both = kind ? `${namespace} · ${kind}` : namespace
  if (both.length <= 20) return both
  return namespace.length <= 20 ? namespace : `${namespace.slice(0, 10)}…${namespace.slice(-9)}`
}

function edgeText(t: TFunction, e: Pick<GraphEdge, 'requests' | 'errors' | 'ratio' | 'p90Ms' | 'failing' | 'dropped' | 'unread' | 'errorsAtLeast'>, from: string, to: string): string {
  const parts = [t('dashboards.lists.graph.edgeCalls', { from, to })]
  if (e.requests > 0) parts.push(t('dashboards.lists.graph.edgeRequests', { count: e.requests }))
  if (e.ratio !== null) parts.push(t('dashboards.lists.graph.edgeFailed', { percent: Math.round(e.ratio * 1000) / 10 }))
  // a line can be failing with no share to say: the colour is not the only place that says so
  else if (e.failing && (!e.dropped || e.errorsAtLeast)) parts.push(t('dashboards.lists.graph.edgeFailedSome'))
  else if (e.unread) parts.push(t('dashboards.lists.graph.edgeUnread'))
  if (e.dropped) parts.push(t('dashboards.lists.graph.edgeDropped', { count: e.dropped }))
  if (e.p90Ms !== null) parts.push(t('dashboards.lists.graph.edgeP90', { ms: Math.round(e.p90Ms) }))
  return parts.join(', ')
}
