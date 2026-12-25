// Ctrl+backtick, on a Mac too, moves the focus between the page, the Dock and the Split.

type Key = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'defaultPrevented'>

export const DOCK_CYCLE_KEY = 'Ctrl+`'

/** Matched by the key's place (`code`), so another input source moves too. */
export function isDockCycleKey(e: Key): boolean {
  return e.code === 'Backquote' && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.isComposing && !e.defaultPrevented
}

export type DockRegion = 'page' | 'dock' | 'split'

/** The region after `from`. A maximized window covers the page, which is then left out. */
export function nextRegion(from: DockRegion, split: boolean, maximized: boolean): DockRegion {
  const order: DockRegion[] = maximized ? ['dock', 'split'] : split ? ['page', 'dock', 'split'] : ['page', 'dock']
  return order[(order.indexOf(from) + 1) % order.length]
}
