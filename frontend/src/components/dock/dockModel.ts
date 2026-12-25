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

/** A YAML being edited: the text, and the text Edit was pressed on (its resourceVersion goes with a save). */
export type YamlDraft = { text: string; opened: string }

interface Base {
  /** The same target on the same cluster gives the same id. */
  id: string
  /** The React key: a window opened again gets a new one. */
  instance: number
  /** The cluster the window opened on; never empty, never changed. */
  cluster: string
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
  active?: number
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
  const made = make({ id, instance, cluster, minimized: false })
  if (!same) {
    if (state.windows.length >= MAX_WINDOWS) return { state, refused: 'tooMany' }
    if (made.kind === 'terminal' && state.windows.filter((w) => w.kind === 'terminal').length >= MAX_TERMINALS) return { state, refused: 'tooManyTerminals' }
  }
  return {
    state: {
      // added at the end or put where the ended one was: React never moves a mounted window
      windows: same ? state.windows.map((w) => (w === same ? made : w)) : [...state.windows, made],
      active: instance,
      nextInstance: instance + 1,
    },
  }
}

export function restore(state: DockState, instance: number): DockState {
  return {
    ...state,
    active: instance,
    windows: state.windows.map((w) => (w.instance === instance && w.minimized ? { ...w, minimized: false } : w)),
  }
}

export function minimize(state: DockState, instance: number): DockState {
  return { ...state, windows: state.windows.map((w) => (w.instance === instance ? { ...w, minimized: true } : w)) }
}

export function closeWindows(state: DockState, gone: (w: DockWindow) => boolean): DockState {
  const windows = state.windows.filter((w) => !gone(w))
  if (windows.length === state.windows.length) return state
  const active = windows.some((w) => w.instance === state.active) ? state.active : windows[windows.length - 1]?.instance
  return { ...state, windows, active }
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

/** Whether the window is drawn on screen: a window of another cluster never is. */
export function isShown(state: DockState, w: DockWindow, selected: string): boolean {
  return w.cluster === selected && !w.minimized && state.active === w.instance
}

/** A terminal's own status as the Taskbar reads it. */
export function terminalStatus(status: 'connecting' | 'starting' | 'connected' | 'error' | 'closed'): TerminalStatus {
  return status === 'connected' ? 'connected' : status === 'closed' || status === 'error' ? 'ended' : 'connecting'
}
