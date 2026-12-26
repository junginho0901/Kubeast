// The Dock's windows and the rules that open, hide and close them, without React.

import type { LogSettings } from '@/components/logs/logKeep'

export type TerminalSpec =
  | { mode: 'shell'; namespace: string; pod: string; container: string; command: string }
  | { mode: 'attach'; namespace: string; pod: string; container: string }
  | { mode: 'debug'; namespace: string; pod: string; target: string; image: string }
  | { mode: 'node'; node: string; namespace: string; image: string }

export type TerminalStatus = 'connecting' | 'connected' | 'ended'

/** One pod's log, or a workload's pods together. */
export type LogsSpec = { namespace: string; pod?: string; workload?: { kind: string; name: string }; container: string }

/** One object's details: `param` and `api` are what the address keeps of an open drawer (detailParam). */
export type DetailSpec = { kind: string; namespace?: string; name: string; param: string; api: string }

/** Where a window is drawn: the panel along the foot, or the column on the right. */
export type DockPlace = 'dock' | 'split'

/** A YAML being edited: the text, and the text Edit was pressed on (its resourceVersion goes with a save). */
export type YamlDraft = { text: string; opened: string }

interface Base {
  /** The same target on the same cluster gives the same id. */
  id: string
  /** The React key: a window opened again gets a new one. */
  instance: number
  /** The cluster the window opened on; never empty, never changed. */
  cluster: string
  place: DockPlace
  minimized: boolean
}

export type DockWindow = Base & (
  | { kind: 'terminal'; spec: TerminalSpec; status: TerminalStatus }
  // `settings` is how the view was set when it was pinned
  | { kind: 'logs'; spec: LogsSpec; settings: LogSettings; status?: undefined }
  // `dirty`: it holds a YAML not saved; the text itself is kept beside the state, so typing draws nothing again
  | { kind: 'detail'; spec: DetailSpec; tab: string; dirty: boolean; status?: undefined }
)

export interface DockState {
  windows: DockWindow[]
  /** the window last brought forward: the one drawn where there is no room for a Split */
  active?: number
  /** the window on top in each place */
  activeDock?: number
  activeSplit?: number
  /** the window drawn over the page, the only one drawn then */
  maximized?: number
  nextInstance: number
}

export const MAX_WINDOWS = 8
export const MAX_TERMINALS = 3

export const emptyDock = (): DockState => ({ windows: [], nextInstance: 1 })

export type Refusal = 'noCluster' | 'clusterChanged' | 'tooMany' | 'tooManyTerminals'

export function windowId(cluster: string, spec: TerminalSpec): string {
  const fields = spec.mode === 'node'
    ? [spec.node, spec.namespace, spec.image]
    : spec.mode === 'debug'
      ? [spec.namespace, spec.pod, spec.target, spec.image]
      : [spec.namespace, spec.pod, spec.container, spec.mode === 'shell' ? spec.command : '']
  return JSON.stringify(['terminal', cluster, spec.mode, ...fields])
}

export function logsWindowId(cluster: string, spec: LogsSpec): string {
  return JSON.stringify(['logs', cluster, spec.namespace, spec.pod ?? '', spec.workload?.kind ?? '', spec.workload?.name ?? '', spec.container])
}

export function detailWindowId(cluster: string, spec: DetailSpec): string {
  return JSON.stringify(['detail', cluster, spec.kind, spec.namespace ?? '', spec.name, spec.param, spec.api])
}

/** The pod or the workload a log window reads. */
export const logsTarget = (spec: LogsSpec): string => spec.pod ?? `${spec.workload?.kind}/${spec.workload?.name}`

export function windowTitle(w: DockWindow): string {
  if (w.kind === 'detail') return `${w.spec.kind} ${w.spec.name}`
  if (w.kind === 'logs') return `Logs ${logsTarget(w.spec)} / ${w.spec.container}`
  const { spec } = w
  if (spec.mode === 'node') return `Debug ${spec.node}`
  if (spec.mode === 'debug') return `Debug ${spec.pod} / ${spec.target}`
  // the command tells two shells of one container apart
  if (spec.mode === 'shell') return `Exec ${spec.pod} / ${spec.container} (${spec.command})`
  return `Attach ${spec.pod} / ${spec.container}`
}

/** A terminal window for `spec` on `cluster`, asked while `selected` is the cluster on screen. */
export function openWindow(state: DockState, spec: TerminalSpec, cluster: string, selected: string): { state: DockState; refused?: Refusal } {
  return open(state, cluster, selected, windowId(cluster, spec), (base) => ({ ...base, kind: 'terminal', spec, status: 'connecting' }))
}

/** A log window the same way. One already open keeps how it is set. */
export function openLogsWindow(state: DockState, spec: LogsSpec, settings: LogSettings, cluster: string, selected: string): { state: DockState; refused?: Refusal } {
  return open(state, cluster, selected, logsWindowId(cluster, spec), (base) => ({ ...base, kind: 'logs', spec, settings }))
}

/** A detail window the same way. One already open keeps its tab and what is edited in it. */
export function openDetailWindow(state: DockState, spec: DetailSpec, tab: string, cluster: string, selected: string): { state: DockState; refused?: Refusal } {
  return open(state, cluster, selected, detailWindowId(cluster, spec), (base) => ({ ...base, kind: 'detail', spec, tab, dirty: false }))
}

function open(state: DockState, cluster: string, selected: string, id: string, make: (base: Base) => DockWindow): { state: DockState; refused?: Refusal } {
  if (!cluster) return { state, refused: 'noCluster' }
  if (cluster !== selected) return { state, refused: 'clusterChanged' }
  const same = state.windows.find((w) => w.id === id)
  if (same && same.status !== 'ended') {
    return { state: restore(state, same.instance) }
  }
  const instance = state.nextInstance
  const made = make({ id, instance, cluster, place: same?.place ?? 'dock', minimized: false })
  if (!same) {
    if (state.windows.length >= MAX_WINDOWS) return { state, refused: 'tooMany' }
    if (made.kind === 'terminal' && state.windows.filter((w) => w.kind === 'terminal').length >= MAX_TERMINALS) return { state, refused: 'tooManyTerminals' }
  }
  // added at the end or put where the ended one was: React never moves a mounted window
  const windows = same ? state.windows.map((w) => (w === same ? made : w)) : [...state.windows, made]
  return { state: forward({ ...state, windows, nextInstance: instance + 1 }, made) }
}

const ON_TOP = { dock: 'activeDock', split: 'activeSplit' } as const

// on top of its place, and in sight: a maximized window would cover another one
function forward(state: DockState, w: DockWindow): DockState {
  return { ...state, active: w.instance, [ON_TOP[w.place]]: w.instance, maximized: state.maximized === w.instance ? w.instance : undefined }
}

export function restore(state: DockState, instance: number): DockState {
  const w = state.windows.find((x) => x.instance === instance)
  if (!w) return state
  return forward({ ...state, windows: state.windows.map((x) => (x === w && x.minimized ? { ...x, minimized: false } : x)) }, w)
}

export function minimize(state: DockState, instance: number): DockState {
  return {
    ...state,
    maximized: state.maximized === instance ? undefined : state.maximized,
    windows: state.windows.map((w) => (w.instance === instance ? { ...w, minimized: true } : w)),
  }
}

// the window itself while it is still in the place, else the last one there
function onTop(windows: DockWindow[], instance: number | undefined, place: DockPlace): number | undefined {
  const there = windows.filter((w) => w.place === place)
  return (there.find((w) => w.instance === instance) ?? there[there.length - 1])?.instance
}

/** Puts the window into the other place, on top there. */
export function move(state: DockState, instance: number, place: DockPlace): DockState {
  const w = state.windows.find((x) => x.instance === instance)
  if (!w || w.place === place) return state
  const windows = state.windows.map((x) => (x === w ? { ...x, place } : x))
  const next = { ...state, windows, activeDock: onTop(windows, state.activeDock, 'dock'), activeSplit: onTop(windows, state.activeSplit, 'split') }
  return forward(next, { ...w, place })
}

/** Draws the window over the page, or back where it was. */
export function toggleMaximized(state: DockState, instance: number): DockState {
  if (state.maximized === instance) return { ...state, maximized: undefined }
  return { ...restore(state, instance), maximized: instance }
}

export function closeWindows(state: DockState, gone: (w: DockWindow) => boolean): DockState {
  const windows = state.windows.filter((w) => !gone(w))
  if (windows.length === state.windows.length) return state
  const kept = (instance: number | undefined) => windows.some((w) => w.instance === instance)
  return {
    ...state,
    windows,
    active: kept(state.active) ? state.active : windows[windows.length - 1]?.instance,
    activeDock: onTop(windows, state.activeDock, 'dock'),
    activeSplit: onTop(windows, state.activeSplit, 'split'),
    maximized: kept(state.maximized) ? state.maximized : undefined,
  }
}

export function setStatus(state: DockState, instance: number, status: TerminalStatus): DockState {
  // a log window has no connection status of its own: its view says what became of the stream
  if (!state.windows.some((w) => w.instance === instance && w.kind === 'terminal' && w.status !== status)) return state
  return { ...state, windows: state.windows.map((w) => (w.instance === instance && w.kind === 'terminal' ? { ...w, status } : w)) }
}

export function setTab(state: DockState, instance: number, tab: string): DockState {
  if (!state.windows.some((w) => w.instance === instance && w.kind === 'detail' && w.tab !== tab)) return state
  return { ...state, windows: state.windows.map((w) => (w.instance === instance && w.kind === 'detail' ? { ...w, tab } : w)) }
}

export function setDirty(state: DockState, instance: number, dirty: boolean): DockState {
  if (!state.windows.some((w) => w.instance === instance && w.kind === 'detail' && w.dirty !== dirty)) return state
  return { ...state, windows: state.windows.map((w) => (w.instance === instance && w.kind === 'detail' ? { ...w, dirty } : w)) }
}

/** The windows drawn on screen, two at most: one maximized, or one in the Dock and one in the Split. */
export interface Placed {
  dock?: DockWindow
  split?: DockWindow
  maximized?: DockWindow
}

/** A window of another cluster is never drawn. `room`: the screen has room for the Split. */
export function placed(state: DockState, selected: string, room: boolean): Placed {
  const here = (instance: number | undefined) => state.windows.find((w) => w.instance === instance && w.cluster === selected && !w.minimized)
  const maximized = here(state.maximized)
  if (maximized) return { maximized }
  if (room) return { dock: here(state.activeDock), split: here(state.activeSplit) }
  // one box for both places: the window last brought forward, and only where that one is another cluster's the others
  const front = state.windows.find((w) => w.instance === state.active)
  return { dock: front?.cluster === selected ? here(front.instance) : here(state.activeDock) ?? here(state.activeSplit) }
}

/** A terminal's own status as the Taskbar reads it. */
export function terminalStatus(status: 'connecting' | 'starting' | 'connected' | 'error' | 'closed'): TerminalStatus {
  return status === 'connected' ? 'connected' : status === 'closed' || status === 'error' ? 'ended' : 'connecting'
}
