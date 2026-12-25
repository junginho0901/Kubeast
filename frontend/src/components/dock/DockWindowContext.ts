import { createContext, type ReactNode } from 'react'
import type { YamlDraft } from './dockModel'

/** What a detail drawn in a Dock window is given; null in the drawer. Its writes name `cluster`. */
export interface DockWindowFrame {
  instance: number
  cluster: string
  /** The tab it was on, the YAML tab where something is edited. */
  tab: string
  setTab: (tab: string) => void
  /** Read as the editor is drawn: what was being edited when the window was last away. */
  draft: () => YamlDraft | undefined
  setDraft: (draft: YamlDraft | null) => void
  /** The window's own buttons, drawn in the header. */
  actions: ReactNode
}

export const DockWindowContext = createContext<DockWindowFrame | null>(null)
