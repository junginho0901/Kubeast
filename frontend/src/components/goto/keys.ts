// Ctrl+K (⌘K on a Mac) opens the Go to window. The key is matched by its place (`code`), so a Korean input source opens
// it too. Where the key is somebody else's it is left alone: the Monaco editor (Ctrl/⌘+K is the first key of its chords),
// a terminal's Ctrl+K (the shell's "delete to the end of the line"; a Mac's ⌘K is not the shell's, so it opens), a window
// that is open, the narrow menu, the kiosk, a key an input method is composing or another handler took, a held key.

export type GoToKey = Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'repeat' | 'defaultPrevented'>

type Target = { closest?: (selector: string) => unknown } | null

export type GoToContext = {
  mac: boolean
  // whether the window is allowed on this screen now (not the kiosk, not the narrow menu open, a person signed in)
  enabled: boolean
  // another window (a dialog the page holds open) is on screen
  windowOpen: boolean
  // the window itself is already open
  open: boolean
  target: Target
}

export function inMonaco(target: Target): boolean {
  return !!target?.closest?.('.monaco-editor')
}

export function inTerminal(target: Target): boolean {
  return !!target?.closest?.('.xterm')
}

/** Whether this keydown opens the window. */
export function opensGoTo(e: GoToKey, ctx: GoToContext): boolean {
  if (e.code !== 'KeyK' || e.isComposing || e.defaultPrevented || e.repeat) return false
  if (e.altKey || e.shiftKey) return false
  if (ctx.mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return false
  if (!ctx.enabled || ctx.open || ctx.windowOpen) return false
  if (inMonaco(ctx.target)) return false
  if (!ctx.mac && inTerminal(ctx.target)) return false
  return true
}
