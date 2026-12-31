import { Fragment, memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router-dom'
import { IconButton } from '@/components/ui/IconButton'
import { TextField } from '@/components/ui/TextField'
import { ActionButton } from '@/components/ui/ActionButton'
import { Info, Link2 } from '@/components/ui/icons'

import { copiedLines, dedupLines, dedupOf, findLines, prettyLine, rangeOf, stepLine, stepMatch, type Counted } from './logLines'
import { levelColour, levelGroup, lineLevel, type LineLevel } from '../logview/levels'
import DownloadLines from '../logview/DownloadLines'
import { ansiPieces, stripAnsi, type AnsiTone } from '../logview/ansi'
import { OLDER_MAX_LINES, mergeOlder, oldestMs } from '../logview/older'
import { columnValues, dedupRuns, labelSplit, logOptionsOf, streamSplit, timeText, tonePieces, type TimeResolution, type Tone } from '../logview/lineView'
import { formatTime } from '../zoneTime'
import { useCluster } from '@/contexts/ClusterContext'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { readLineLinks, type LineLinks } from '@/utils/signalLinks'
import type { LogSearchLine } from '@/services/api/types'
import { optionsOf, type PanelProps } from './common'
import { lineLinkTargets } from './lineLinks'
import { lineEntries, type LineActions } from './lineEntries'
import { ValueMenuButton } from './ValueMenu'
import { NO_ITEMS, type MenuEntry } from './valueItems'
import { DensityChips } from '../logview/FacetBar'
import FacetsWithPins from '../logview/FacetsWithPins'
import LineDrawer from '../logview/LineDrawer'
import PatternsView from '../logview/PatternsView'
import TailView from '../logview/TailView'
import VolumeBars from '../logview/VolumeBars'
import { densityOf, facetsOf, keptBy, togglePick, type Pick } from '../logview/facets'
import { limitedOn, type Grants } from '../access'
import { filterOf, onlyNamespace, selectorOf } from '../logview/patterns'
import { isImeKey } from '@/utils/ime'
import { onlyPodLine } from '../logview/tail'
import { VOLUME_BARS, volumeOf } from '../logview/volume'
import { PAGE_SIZE, ROW_HEIGHT, WINDOW_AFTER, pageOf, topOf, windowOf } from '../logview/window'

const NONE: LogSearchLine[] = []
const NO_PICKS: Pick[] = []
// the labels of a line the labels column writes out; the others are counted
const LABELS_SHOWN = 6
interface OlderHeld {
  // the read the older lines follow
  base: LogSearchLine[]
  lines: LogSearchLine[]
  status: 'idle' | 'loading' | 'failed' | 'done' | 'capped'
  // the last read of older lines was cut at its limit (more are before it)
  truncated: boolean
}

// A logs panel: the lines the panel's LogQL query reads from the log store (k8s-service's log search, as the person),
// newest first unless sortOrder says Ascending, with their time where showTime asks and wrapped where
// wrapLogMessage asks (Grafana's options and defaults). Given its cluster, with the cluster's signal links on
// (link=lines, which reads no store), a line with a trace ID opens its trace — in Kubeast's trace view when the query
// pool reads the cluster's traces, else at the configured address — and a line with its namespace and pod opens the
// Pod's drawer.
//
// The log view (logs/): volume bars and level density, facets to keep or drop lines by a label, a drawer for one line
// (overview, fields, JSON; context, follow), a window or pages over a long list, and the patterns screen. Everything
// but "context", "follow" and "patterns" is the browser's work on the lines this read brought; those three each read
// once, when the person presses them.
export default function LogsPanel({ panel, title, result, cluster, lineLink, focusLine, logExpr, logStore, readOlder, fromMs, toMs, onZoom }: PanelProps) {
  const { t } = useTranslation()
  const o = optionsOf(panel)
  const ascending = o.sortOrder === 'Ascending'
  const strategy = dedupOf(o.dedupStrategy)
  // how a line looks (the panel's options; each reads as Grafana's logs panel writes it, none set = as before)
  const { detailsOn, inline, documentedDedup, download, ...look }: Look & { detailsOn: boolean; inline: boolean; documentedDedup: boolean; download: boolean } = logOptionsOf(o)
  const { controls } = look
  // older lines read on request (logview/older.ts): kept with the read they follow, so a new read drops them
  const [more, setMore] = useState<OlderHeld>({ base: result.logs, lines: NONE, status: 'idle', truncated: result.logsTruncated })
  const older = more.base === result.logs ? more.lines : NONE
  const status = more.base === result.logs ? more.status : 'idle'
  const held = useMemo(() => (older.length > 0 ? [...result.logs, ...older] : result.logs), [result.logs, older])
  // the store still had lines before the oldest one held (the last read of lines was cut at its limit)
  const cut = older.length > 0 || status !== 'idle' ? more.base === result.logs && more.truncated : result.logsTruncated
  const pending = useRef<AbortController | null>(null)
  const inflight = useRef(false)
  const readRef = useRef(readOlder)
  readRef.current = readOlder
  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => { pending.current?.abort() }, [result.logs])
  const loadOlder = () => {
    const read = readRef.current
    const from = oldestMs(held)
    // inflight is a ref, so two asks in one render (two scroll events before the list is drawn again) make one read
    if (!read || from === undefined || inflight.current || status === 'loading' || status === 'done' || status === 'capped' || !cut) return
    inflight.current = true
    pending.current?.abort()
    const c = new AbortController()
    pending.current = c
    setMore((m) => ({ ...(m.base === result.logs ? m : { base: result.logs, lines: NONE, truncated: result.logsTruncated }), status: 'loading' }))
    read(from, c.signal).then(
      (page) => {
        inflight.current = false
        if (c.signal.aborted) return
        const merged = mergeOlder(held, page.lines)
        setMore({
          base: result.logs,
          lines: [...older, ...merged.lines.slice(held.length)],
          truncated: page.truncated,
          status: merged.lines.length >= OLDER_MAX_LINES && page.truncated ? 'capped' : merged.added === 0 || !page.truncated ? 'done' : 'idle',
        })
      },
      () => {
        inflight.current = false
        if (!c.signal.aborted) setMore((m) => ({ ...m, status: 'failed' }))
      },
    )
  }
  const rows = useMemo(() => {
    const sorted = [...held].sort((a, b) => (ascending ? a.ts.localeCompare(b.ts) : b.ts.localeCompare(a.ts)))
    return documentedDedup && (strategy === 'exact' || strategy === 'signature') ? dedupRuns(sorted, strategy) : dedupLines(sorted, strategy)
  }, [held, ascending, strategy, documentedDedup])
  const levels = useMemo(() => rows.map((r) => lineLevel(r.line)), [rows])
  const [chosenPicks, setPicks] = useState<Pick[]>([])
  const [facetsAsked, setFacetsOpen] = useState(false)
  // a panel with its controls hidden keeps no line out: what was picked before they were hidden waits for them
  const picks = controls ? chosenPicks : NO_PICKS
  const facetsOpen = controls && facetsAsked
  const [openAt, setOpenAt] = useState<number | null>(null)
  const [screen, setScreen] = useState<{ kind: 'lines' } | { kind: 'patterns' } | { kind: 'tail'; line: LogSearchLine }>({ kind: 'lines' })
  const kept = useMemo(() => keptBy(rows.map((r) => r.line), levels, picks), [rows, levels, picks])
  const view = useMemo(() => kept.map((i) => rows[i]), [kept, rows])
  const viewLevels = useMemo(() => kept.map((i) => levels[i]), [kept, levels])
  const density = useMemo(() => densityOf(controls ? levels : []), [levels, controls])
  const facets = useMemo(() => (facetsOpen ? facetsOf(rows.map((r) => r.line), levels, picks) : []), [rows, levels, picks, facetsOpen])
  // the store gave the newest lines up to its limit: the range before the oldest of them was not read
  const readFrom = useMemo(() => (cut ? oldestMs(held) : undefined), [held, cut])
  const volume = useMemo(() => (!controls ? null : volumeOf(view.map((r, i) => ({ ts: r.line.ts, level: levelGroup(viewLevels[i]) })), fromMs, toMs, VOLUME_BARS, Number.isFinite(readFrom) ? readFrom : undefined)), [view, viewLevels, fromMs, toMs, readFrom, controls])
  // find in the lines held: the text settles 300 ms after the last key, the matches are places in `view`, the arrows go
  // from the line marked (no read, only the lines already here)
  const [findText, setFindText] = useState('')
  const [findQuery, setFindQuery] = useState('')
  useEffect(() => {
    const id = setTimeout(() => setFindQuery(findText), 300)
    return () => clearTimeout(id)
  }, [findText])
  const asked = controls ? findQuery : ''
  const matches = useMemo(() => findLines(view.map((r) => r.line), asked), [view, asked])
  const found = useMemo(() => new Set(matches), [matches])
  const [jump, setJump] = useState<{ at: number; n: number } | null>(null)
  const goFind = (step: 1 | -1) => {
    const at = stepMatch(matches, jump?.at ?? null, step)
    if (at !== null) setJump({ at, n: (jump?.n ?? 0) + 1 })
  }
  const pick = (p: Pick) => {
    setPicks((cur) => togglePick(cur, p))
    setOpenAt(null)
  }
  const labelInfo = useMemo(() => labelSplit(view.map((r) => r.line)), [view])
  const byStream = o.showLabels === true && look.streamLabelRule
  const streams = useMemo(() => (byStream ? streamSplit(view.map((r) => r.line)) : undefined), [view, byStream])
  const open = openAt !== null && detailsOn ? view[openAt] : undefined
  const drawerEl = open && openAt !== null ? (
    <LineDrawer line={open.line} level={viewLevels[openAt]} cluster={cluster} at={openAt} count={view.length} onMove={setOpenAt} onClose={() => setOpenAt(null)} onPick={controls ? pick : undefined}
      onFollow={(l) => setScreen({ kind: 'tail', line: l })} lines={view.map((r) => r.line)} levels={viewLevels} inline={inline} />
  ) : null
  const list = {
    rows: view, levels: viewLevels, showTime: o.showTime === true, wrap: o.wrapLogMessage === true || o.prettifyLogMessage === true,
    prettify: o.prettifyLogMessage === true, showLabels: o.showLabels === true, lineLink, focusLine,
    openAt, onOpen: detailsOn ? setOpenAt : undefined, found: asked.trim() === '' ? undefined : found, jump,
    look, labelInfo, streams, drawer: inline && view.length <= WINDOW_AFTER ? drawerEl : undefined,
    // scrolling reads older lines only where the panel turns infinite scrolling on (Grafana's "Enable infinite scrolling"); the button is always there
    onOlder: cut && readOlder && o.enableInfiniteScrolling === true ? loadOlder : undefined, olderAt: ascending ? 'top' as const : 'bottom' as const,
  }
  const only = onlyPodLine(rows.map((r) => r.line))
  // patterns read by the panel's own stream selector; none where the panel has none (a store the screen does not read)
  const patternsSelector = logStore === 'victorialogs' ? filterOf(logExpr) : selectorOf(logExpr)
  const patternsNamespace = onlyNamespace(rows.map((r) => r.line))
  const range = () => {
    const ok = Number.isFinite(fromMs) && Number.isFinite(toMs) && toMs > fromMs
    return { start: new Date(ok ? fromMs : Date.now() - 3_600_000).toISOString(), end: new Date(ok ? toMs : Date.now()).toISOString() }
  }
  const patterns = controls && screen.kind === 'patterns'
  const linesScreen = screen.kind === 'lines' || (screen.kind === 'patterns' && !controls)
  return (
    <div className={`flex h-full min-h-0 flex-col gap-1 [container-type:size] [[data-fit-height]_&]:[container-type:normal]${facetsOpen || drawerEl ? ' overflow-y-auto [&_[data-list-bounded]:is(ol)]:min-h-24' : ''}${facetsOpen && drawerEl ? ' [&_[data-testid=logs-facets]]:max-h-[3.9rem] [&_[data-testid=logs-facets]]:snap-y [&_[data-testid=logs-facets]]:snap-mandatory [&_[data-testid=logs-facets]>div]:flex [&_[data-testid=logs-facets]>div]:snap-start [&_[data-testid=logs-facets]>div]:gap-2 [&_[data-testid=logs-facets]>div>p]:shrink-0 [&_[data-testid=logs-facets]>div>p]:leading-6 [&_[data-testid=logs-drawer]]:max-h-[65%] [&_[data-list-bounded]:is(ol)]:!min-h-20' : ''}`} data-testid="logs-panel">
      {controls && rows.length > 0 && linesScreen && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-xs [@container(max-height:7.5rem)]:hidden [@container(max-height:10rem)]:flex-nowrap [@container(max-height:10rem)]:overflow-x-auto [@container(max-height:10rem)]:[&>*]:shrink-0" data-testid="logs-toolbar">
          <DensityChips density={density} picks={picks} onPick={pick} />
          <ActionButton size="tiny" className="min-h-6" aria-expanded={facetsOpen} data-on={facetsOpen} data-testid="logs-facets-toggle" onClick={() => setFacetsOpen((v) => !v)}>
            {t('dashboards.logView.facets')}{picks.length > 0 ? ` (${picks.length})` : ''}
          </ActionButton>
          <TextField
            size="tiny"
            type="search"
            value={findText}
            onChange={(e) => setFindText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e)) { e.preventDefault(); goFind(e.shiftKey ? -1 : 1) } }}
            placeholder={t('dashboards.logView.find')}
            aria-label={t('dashboards.logView.find')}
            className="w-32"
            data-testid="logs-find"
          />
          {findQuery.trim() !== '' && (
            <>
              <span role="status" className="text-fg-neutral-muted" data-testid="logs-find-count">{t('dashboards.logView.findCount', { count: matches.length })}</span>
              {matches.length > 0 && (
                <>
                  <ActionButton size="tiny" className="min-h-6" data-testid="logs-find-prev" onClick={() => goFind(-1)}>{t('dashboards.logView.findPrev')}</ActionButton>
                  <ActionButton size="tiny" className="min-h-6" data-testid="logs-find-next" onClick={() => goFind(1)}>{t('dashboards.logView.findNext')}</ActionButton>
                </>
              )}
            </>
          )}
          {download && <DownloadLines title={title} lines={() => view.map((r) => r.line)} shown={view.length} folded={view.reduce((n, r) => n + r.folded.length, 0)} />}
          {cluster && patternsSelector && <PatternsOpen cluster={cluster} oneNamespace={patternsNamespace !== undefined} onOpen={() => setScreen({ kind: 'patterns' })} />}
          {only && (
            <ActionButton size="tiny" className="min-h-6" data-testid="logs-tail-open" onClick={() => setScreen({ kind: 'tail', line: only })}>{t('dashboards.logView.follow')}</ActionButton>
          )}
        </div>
      )}
      {patterns && <PatternsView range={range()} namespace={patternsNamespace} cluster={cluster} selector={patternsSelector} store={logStore} onClose={() => setScreen({ kind: 'lines' })} />}
      {screen.kind === 'tail' && <TailView line={screen.line} cluster={cluster} onStop={() => setScreen({ kind: 'lines' })} />}
      {linesScreen && (
        <>
          {facetsOpen && <FacetsWithPins facets={facets} picks={picks} onPick={pick} onClear={() => setPicks([])} cluster={cluster} lines={rows.map((r) => r.line)} levels={levels} />}
          {controls && !(facetsOpen && drawerEl) && volume && volume.bars.some((b) => b.total > 0) && <div className="shrink-0 [@container(max-height:10rem)]:hidden"><VolumeBars volume={volume} readLines={held.length} onNarrow={onZoom} /></div>}
          {picks.length > 0 && view.length === 0 ? (
            <p className="text-xs text-fg-neutral-muted" role="status" data-testid="logs-none-kept">{t('dashboards.logView.noneKept')}</p>
          ) : cluster && rows.length > 0 ? <LinkedLines {...list} cluster={cluster} /> : <Lines {...list} />}
          {!inline || view.length > WINDOW_AFTER ? drawerEl : null}
        </>
      )}
      {cut && <p className="text-xs text-fg-neutral-muted">{t('dashboards.panel.logsTruncated', { count: held.length })}</p>}
      {cut && readOlder && linesScreen && status !== 'done' && status !== 'capped' && (
        <div className="flex shrink-0 items-center gap-2 text-xs text-fg-neutral-muted">
          <ActionButton size="tiny" progressWords loading={status === 'loading'} disabled={status === 'loading'} onClick={loadOlder} className="min-h-6" data-testid="logs-older">{t(status === 'loading' ? 'dashboards.logView.olderLoading' : 'dashboards.logView.older')}</ActionButton>
          {status === 'failed' && <span role="status" data-testid="logs-older-failed">{t('dashboards.logView.olderFailed')}</span>}
        </div>
      )}
      {status === 'capped' && <p className="text-xs text-fg-neutral-muted" role="status" data-testid="logs-older-capped">{t('dashboards.logView.olderCapped', { count: held.length })}</p>}
      {controls && !cut && held.length > 0 && linesScreen && <p className="text-xs text-fg-neutral-muted [@container(max-height:10rem)]:hidden" data-testid="logs-end">{t('dashboards.panel.logsEnd', { count: held.length })}</p>}
    </div>
  )
}

/** The patterns button: not for a grant limited to namespaces when the lines span several (the cluster-wide read would be refused). */
function PatternsOpen({ cluster, oneNamespace, onOpen }: { cluster: string; oneNamespace: boolean; onOpen: () => void }) {
  const { t } = useTranslation()
  const grants = useQueryClient().getQueryData<Grants>(['me'])
  if (!oneNamespace && limitedOn(grants, cluster)) return null
  return <ActionButton size="tiny" className="min-h-6" data-testid="logs-patterns-open" onClick={onOpen}>{t('dashboards.logView.patterns')}</ActionButton>
}

interface LinesProps {
  rows: Counted<LogSearchLine>[]
  // the level of each row
  levels: LineLevel[]
  showTime: boolean
  wrap: boolean
  prettify: boolean
  showLabels: boolean
  // the address of one line (by its time), and the time of the line the address opened on
  lineLink?: (ts: string) => string | null
  focusLine?: string
  // what a line's menu holds besides the copy of its address: its links
  entries?: (line: LogSearchLine) => MenuEntry[]
  // the row whose drawer is open, and the way to open one (none: no drawer)
  openAt?: number | null
  onOpen?: (index: number | null) => void
  // the places a find matched (none: no find is on), and the place an arrow of the find asks to mark (n counts the asks)
  found?: ReadonlySet<number>
  jump?: { at: number; n: number } | null
  // reads older lines when the list is scrolled to the end where they would come (none: there are none to read)
  onOlder?: () => void
  olderAt?: 'top' | 'bottom'
  // how a line looks; the labels not every line shares; the drawer drawn inside the list under the open row (details mode inline)
  look?: Look
  labelInfo?: ReturnType<typeof labelSplit>
  // the labels column by the stream's labels (only where the panel switches it on)
  streams?: ReturnType<typeof streamSplit>
  drawer?: ReactNode
}

interface Look {
  resolution?: TimeResolution
  showLevel: boolean
  small: boolean
  columns: string[]
  highlight: boolean
  showCommon: boolean
  // the panel names showCommonLabels (as a Grafana export does): the labels column holds only the labels the lines do not share; without it every line shows all its labels, as before
  uniqueRule: boolean
  streamLabelRule: boolean
  // the body is left out where columns are shown
  fieldsOnly: boolean
  controls: boolean
}
const PLAIN: Look = { showLevel: true, small: false, columns: [], highlight: false, showCommon: false, uniqueRule: false, streamLabelRule: false, fieldsOnly: false, controls: true }

function Lines({ rows, levels, showTime, wrap, prettify, showLabels, lineLink, focusLine, entries, openAt = null, onOpen, found, jump, onOlder, olderAt = 'bottom', look = PLAIN, labelInfo, streams, drawer }: LinesProps) {
  const { t } = useTranslation()
  const [at, setAt] = useState<number | null>(null)
  useEffect(() => {
    if (jump) {
      setAt(jump.at)
      if (openAt !== null) onOpen?.(jump.at)
    }
    // an ask of the find, not the open drawer
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump])
  const [top, setTop] = useState(0)
  const [asked, setPage] = useState(0)
  const host = useRef<HTMLOListElement>(null)
  // the rows chosen to copy (Shift: a range from the last chosen, Ctrl or Cmd: one more, Ctrl+A: all), by place in the list
  const [chosen, setChosen] = useState<ReadonlySet<number>>(() => new Set())
  const anchor = useRef<number | null>(null)
  useEffect(() => {
    setChosen(new Set())
    anchor.current = null
  }, [rows])
  // a long list of rows of one height draws a window of it; a long one of wrapped rows draws a page (logs/window.ts)
  const paged = wrap && rows.length > PAGE_SIZE
  const windowed = !wrap && rows.length > WINDOW_AFTER
  const pg = pageOf(rows, paged ? asked : 0, paged ? PAGE_SIZE : Math.max(1, rows.length))
  // the window is cut by the list's height, so a list that changes height (Fit height, a resized panel) is drawn again
  const [, setListPx] = useState(0)
  useEffect(() => {
    const el = host.current
    if (!windowed || !el || typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(() => setListPx(el.clientHeight))
    watch.observe(el)
    return () => watch.disconnect()
  }, [windowed])
  const win = windowed ? windowOf(rows.length, top, host.current?.clientHeight || 400) : { start: 0, end: pg.shown.length, before: 0, after: 0 }
  const base = pg.offset
  // the line an address named: found by its time among the lines this read brought, scrolled to and marked
  // (a line folded into another by the duplicate folding is found in the row that stands for it)
  const named = focusLine ? rows.findIndex((r) => r.line.ts === focusLine || r.folded.some((f) => f.ts === focusLine)) : -1
  const current = openAt ?? at ?? (named >= 0 ? named : null)
  // bring the chosen row into view: its page, then its place in the window or the list
  useEffect(() => {
    if (current === null) return
    if (paged && Math.floor(current / PAGE_SIZE) !== pg.page) {
      setPage(Math.floor(current / PAGE_SIZE))
      return
    }
    const block = at === null && openAt === null ? 'center' : 'nearest'
    if (windowed) {
      const el = host.current
      const y = current * ROW_HEIGHT
      const st = el?.scrollTop || 0
      if (el && (y < st || y + ROW_HEIGHT > st + (el.clientHeight || 400))) {
        el.scrollTop = topOf(current)
        setTop(topOf(current))
      }
    } else host.current?.querySelector<HTMLElement>(`[data-index="${current}"]`)?.scrollIntoView?.({ block })
    // the row chosen, not the scroll position
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, pg.page, paged, windowed])
  // the list takes the focus back when the drawer closes
  const wasOpen = useRef(false)
  useEffect(() => {
    if (openAt === null && wasOpen.current) host.current?.focus?.()
    wasOpen.current = openAt !== null
  }, [openAt])
  const move = (to: number | null) => {
    setAt(to)
    if (to !== null && openAt !== null) onOpen?.(to)
  }
  const choose = (i: number, e: MouseEvent) => {
    if (!e.shiftKey && !e.ctrlKey && !e.metaKey) return
    if ((e.target as HTMLElement).closest('button, a, [role="menu"]')) return
    e.preventDefault()
    const from = anchor.current
    setChosen((cur) => {
      if (e.shiftKey && from !== null) return new Set([...cur, ...rangeOf(from, i, rows.length)])
      const next = new Set(cur)
      if (next.has(i)) next.delete(i)
      else next.add(i)
      return next
    })
    if (!e.shiftKey || from === null) anchor.current = i
    setAt(i)
  }
  const onKey = (e: KeyboardEvent<HTMLOListElement>) => {
    // a key from a line's menu comes here through React's tree although the menu is drawn on the page: it is the menu's
    if (!e.currentTarget.contains(e.target as Node)) return
    const k = e.key.toLowerCase()
    if ((e.ctrlKey || e.metaKey) && !e.altKey && k === 'a') {
      e.preventDefault()
      setChosen(new Set(rangeOf(0, rows.length - 1, rows.length)))
    } else if ((e.ctrlKey || e.metaKey) && !e.altKey && k === 'c' && chosen.size > 0) {
      e.preventDefault()
      void navigator.clipboard?.writeText(copiedLines(rows.map((r) => r.line), chosen))
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const key = k
    if (key === 'escape' && openAt === null && chosen.size > 0) {
      e.preventDefault()
      setChosen(new Set())
      anchor.current = null
    } else if (key === 'home' || key === 'end') {
      e.preventDefault()
      move(rows.length === 0 ? null : key === 'home' ? 0 : rows.length - 1)
    } else if (key === 'escape' && openAt !== null) {
      e.preventDefault()
      onOpen?.(null)
      // Enter on a button inside the list is that button's; only the list's own opens the marked line
    } else if (key === 'enter' && current !== null && onOpen && e.target === e.currentTarget) {
      e.preventDefault()
      onOpen(current)
    } else if (key === 'j' || key === 'k') {
      e.preventDefault()
      move(stepLine(current, key, rows.length))
    }
  }
  const copy = (ts: string) => {
    const link = lineLink?.(ts)
    if (link) void navigator.clipboard?.writeText(link)
  }
  const shown = windowed ? rows.slice(win.start, win.end) : pg.shown
  const fieldsOnly = look.fieldsOnly && look.columns.length > 0
  const common = streams ? streams.common : (labelInfo?.common.map((c) => `${c.name}=${c.value}`) ?? [])
  const first = windowed ? win.start : 0
  return (
    <>
      {showLabels && look.showCommon && common.length > 0 && (
        <p className="shrink-0 truncate text-xs text-fg-neutral-muted" data-testid="logs-common-labels">{common.join(' ')}</p>
      )}
      <ol
        ref={host}
        className={`min-h-0 flex-1 overflow-auto rounded-sm font-mono ${look.small ? 'text-t1' : 'text-xs'} leading-snug text-fg-neutral focus-visible:outline-2 focus-visible:outline-(--ui-focus)`}
        data-list-bounded
        tabIndex={0}
        aria-label={t('dashboards.panel.logsKeys')}
        onKeyDown={onKey}
        onScroll={windowed || onOlder ? (e) => {
          const el = e.currentTarget
          if (windowed) setTop(el.scrollTop)
          // older lines come at the bottom (newest first) or the very top (oldest first, so only a list scrolled back to its top reads); a paged list reads only from the page the older lines join: the last one at the bottom, the first one at the top
          if (onOlder && (!paged || (olderAt === 'bottom' ? pg.page >= pg.pages - 1 : pg.page === 0)) && (olderAt === 'bottom' ? el.scrollTop + el.clientHeight >= el.scrollHeight - 40 : el.scrollTop <= 1)) onOlder()
        } : undefined}
      >
        {windowed && win.before > 0 && <li aria-hidden style={{ height: win.before }} />}
        {shown.map(({ line: l, count }, k) => {
          const i = base + first + k
          const level = levels[i] ?? lineLevel(l)
          const marked = i === current
          return (
            <Fragment key={`${l.ts}-${i}`}>
            <li
              className={`group/vrow flex gap-x-2 border-t border-l-2 border-stroke-neutral-muted px-1 py-0.5 first:border-t-0 data-[marked=true]:bg-bg-neutral-weak/60 data-[chosen=true]:bg-bg-brand-tint/50 data-[found=true]:border-l-fg-brand${wrap ? ' flex-wrap' : ''}${windowed ? ' h-[20px] items-center overflow-hidden' : ''}`}
              // with the level hidden only error and warn keep their edge, as before there were more levels
              style={{ borderLeftColor: level === 'other' || (!look.showLevel && levelGroup(level) === 'other') ? 'transparent' : levelColour(level) }}
              data-testid="logs-panel-line"
              data-index={i}
              data-level={level}
              data-marked={marked}
              data-open={i === openAt}
              data-chosen={chosen.has(i)}
              data-found={found ? found.has(i) : undefined}
              onClick={(e) => choose(i, e)}
              aria-current={marked ? 'true' : undefined}
              aria-posinset={windowed ? i + 1 : undefined}
              aria-setsize={windowed ? rows.length : undefined}
            >
              {showTime && <time dateTime={l.ts} className="shrink-0 text-fg-neutral-muted">{timeText(l.ts, look.resolution)}</time>}
              {look.showLevel && level !== 'other' && <span className={`shrink-0 text-fg-neutral-muted${level === 'critical' ? ' font-bold' : ''}`}>{t(`dashboards.panel.logLevel.${level}`)}</span>}
              {showLabels && (() => {
                // only the labels the lines do not all share (the shared ones are said once above the list)
                const own = streams?.unique(l)
                const labels = own ? own.slice(0, LABELS_SHOWN).join(' ') + (own.length > LABELS_SHOWN ? ` +${own.length - LABELS_SHOWN}` : '')
                  : labelInfo && look.uniqueRule ? labelInfo.unique(l) : [l.namespace, l.pod, l.container].filter(Boolean).join('/')
                return labels ? <span className="min-w-0 truncate text-fg-neutral-muted" title={own ? own.join(' ') : labels} data-testid="logs-panel-labels">{labels}</span> : null
              })()}
              {look.columns.length > 0 && columnValues(l, level, look.columns).map((v, c) => <span key={c} className={fieldsOnly ? (wrap ? 'min-w-0 text-fg-neutral [overflow-wrap:anywhere]' : 'min-w-0 truncate text-fg-neutral') : 'max-w-[16ch] shrink-0 truncate text-fg-neutral'} title={`${look.columns[c]}: ${v}`} data-testid="logs-panel-column">{v || (fieldsOnly ? '' : '-')}</span>)}
              {!fieldsOnly && <span className={wrap ? 'min-w-[16ch] flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]' : 'min-w-0 flex-[1_1_16ch] truncate'} title={wrap ? undefined : stripAnsi(l.line)}>{prettify ? <PrettyText line={l.line} highlight={look.highlight} /> : <LineText line={l.line} highlight={look.highlight} />}</span>}
              {count > 1 && <span className="shrink-0 text-fg-neutral-muted" data-testid="logs-panel-count">{t('dashboards.panel.logRepeat', { count })}</span>}
              <span className="ml-auto flex shrink-0 items-center">
                <ValueMenuButton
                  name={formatTime(l.ts)}
                  label={t('dashboards.links.lineMenu')}
                  items={NO_ITEMS}
                  entries={[...(entries?.(l) ?? []), ...(lineLink ? [{ key: 'copy', testId: 'logs-panel-copy', onSelect: () => copy(l.ts), label: <><Link2 aria-hidden className="h-3 w-3 shrink-0" />{t('dashboards.panel.logCopyLink')}</> }] : [])]}
                  testId="logs-panel-line-menu"
                  className="group-data-[marked=true]/vrow:opacity-100"
                />
              </span>
              {onOpen && (
                <IconButton size="tiny" className="-my-1" icon={<Info aria-hidden className="inline h-3 w-3" />} aria-label={t('dashboards.logView.openLine')} aria-expanded={i === openAt} onClick={() => { setAt(i); onOpen(i === openAt ? null : i) }} data-testid="logs-panel-open" />
              )}
            </li>
            {drawer && i === openAt && <li className="border-t border-stroke-neutral-muted" data-testid="logs-inline-drawer">{drawer}</li>}
            </Fragment>
          )
        })}
        {windowed && win.after > 0 && <li aria-hidden style={{ height: win.after }} />}
      </ol>
      {rows.length > 1 && (look.controls || chosen.size > 0) && (
        <div className="flex shrink-0 items-center gap-2 text-xs text-fg-neutral-muted [@container(max-height:7.5rem)]:hidden" data-testid="logs-ends">
          {look.controls && <ActionButton size="tiny" onClick={() => { setAt(0); host.current?.focus?.() }} className="min-h-6" data-testid="logs-first">{t('dashboards.logView.firstLine')}</ActionButton>}
          {look.controls && <ActionButton size="tiny" onClick={() => { setAt(rows.length - 1); host.current?.focus?.() }} className="min-h-6" data-testid="logs-last">{t('dashboards.logView.lastLine')}</ActionButton>}
          {chosen.size > 0 && <span role="status" data-testid="logs-chosen">{t('dashboards.logView.chosen', { count: chosen.size })}</span>}
        </div>
      )}
      {paged && (
        <nav className="flex shrink-0 items-center gap-2 text-xs text-fg-neutral-muted" aria-label={t('dashboards.logView.pages')} data-testid="logs-pages">
          <ActionButton size="tiny" disabled={pg.page === 0} onClick={() => setPage(pg.page - 1)} className="min-h-6" data-testid="logs-page-prev">{t('dashboards.logView.prev')}</ActionButton>
          <span>{t('dashboards.logView.pageOf', { page: pg.page + 1, pages: pg.pages })}</span>
          <ActionButton size="tiny" disabled={pg.page >= pg.pages - 1} onClick={() => setPage(pg.page + 1)} className="min-h-6" data-testid="logs-page-next">{t('dashboards.logView.next')}</ActionButton>
        </nav>
      )}
    </>
  )
}

/** The lines with their links: the cluster's links read once a while (no store read), each line's worked out from it. */
function LinkedLines({ cluster, ...list }: Omit<LinesProps, 'entries'> & { cluster: string }) {
  const { t } = useTranslation()
  const links = useQuery<LineLinks>({
    queryKey: ['dashboards', 'signalLinks', 'lines', cluster],
    queryFn: ({ signal }) => readLineLinks(cluster, signal),
    staleTime: 5 * 60_000,
    retry: false,
  })
  const navigate = useNavigate()
  const location = useLocation()
  const { currentCluster } = useCluster()
  const { open } = useResourceDetail()
  const data = links.data
  if (!data || data.mode === 'off') return <Lines {...list} />
  const where = { cluster, currentCluster, search: location.search }
  const act: LineActions = {
    trace: (search) => navigate({ search }),
    pod: (namespace, pod) => open({ kind: 'Pod', namespace, name: pod }),
  }
  return <Lines {...list} entries={(l) => lineEntries(lineLinkTargets(l, data, where), act, t)} />
}


// text colours that hold their contrast in every colour mode; the other colour codes (blue, magenta, cyan) draw as plain text
const TONE_CLASS: Record<AnsiTone, string> = { crit: 'text-fg-critical', warn: 'text-fg-warning-contrast', ok: 'text-fg-positive-contrast', a: '', b: '', c: '' }

/** A line with the colours it was written in (ANSI codes read as data by logview/ansi.ts; never markup). */
function AnsiText({ line }: { line: string }) {
  const pieces = ansiPieces(line)
  if (pieces.length === 1 && !pieces[0].tone && !pieces[0].bold) return <>{pieces[0].text}</>
  return <>{pieces.map((p, k) => (p.tone || p.bold ? <span key={k} className={`${p.bold ? 'font-bold ' : ''}${p.tone ? TONE_CLASS[p.tone] : ''}`.trim() || undefined}>{p.text}</span> : p.text))}</>
}

const TONE_TEXT: Record<Tone, string> = { string: 'text-fg-positive-contrast', number: 'text-fg-warning-contrast', key: 'font-semibold', comment: 'text-fg-neutral-muted' }

/** A line's text: with its colour codes, else with its parts coloured where the panel asks for highlighting, else as it is. */
// memo: a row is cut into pieces again only when its own text changes, not on every scroll or key that draws the list again
const LineText = memo(function LineText({ line, highlight }: { line: string; highlight: boolean }) {
  if (line.includes('\x1b') || !highlight) return <AnsiText line={line} />
  return <>{tonePieces(line).map((p, k) => (p.tone ? <span key={k} className={TONE_TEXT[p.tone]}>{p.text}</span> : p.text))}</>
})

/** A line written out as indented JSON, coloured where the panel asks for highlighting; a line that is not one stays plain. */
const PrettyText = memo(function PrettyText({ line, highlight }: { line: string; highlight: boolean }) {
  const plain = stripAnsi(line)
  const pretty = prettyLine(plain)
  return pretty !== plain && highlight ? <LineText line={pretty} highlight /> : <>{pretty}</>
})
