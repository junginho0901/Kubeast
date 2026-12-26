import { createContext, useContext } from 'react'
import type { LogSettings } from '@/components/logs/logKeep'
import type { DetailSpec, DockPlace, DockState, LogsSpec, TerminalSpec, TerminalStatus, YamlDraft } from './dockModel'

export interface DockApi {
  /** Opens a terminal window on `cluster`, which the button took as it was pressed. False where it was refused. */
  openTerminal: (cluster: string, spec: TerminalSpec, options?: { keepDrawer?: boolean }) => boolean
  /** The same for a log window, set as the view it is pinned from. */
  openLogs: (cluster: string, spec: LogsSpec, settings: LogSettings) => boolean
  /** The same for the details of one object, pinned on `tab` with what is being edited. */
  openDetail: (cluster: string, spec: DetailSpec, tab: string, draft: YamlDraft | null) => boolean
}

export const DockContext = createContext<DockApi>({ openTerminal: () => false, openLogs: () => false, openDetail: () => false })

export function useDock(): DockApi {
  return useContext(DockContext)
}

export interface DockStore {
  state: DockState
  /** the window last asked for, new or already open: a new object each time, so that it takes the focus again */
  opened: { instance: number } | null
  sayOpenedBehind: () => void
  restore: (instance: number) => void
  minimize: (instance: number) => void
  close: (instance: number) => void
  move: (instance: number, place: DockPlace) => void
  maximize: (instance: number) => void
  setStatus: (instance: number, status: TerminalStatus) => void
  setTab: (instance: number, tab: string) => void
  draftOf: (instance: number) => YamlDraft | undefined
  setDraft: (instance: number, draft: YamlDraft | null) => void
}

export const DockStoreContext = createContext<DockStore | null>(null)
