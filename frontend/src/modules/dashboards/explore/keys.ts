// The keys of Explore's query box, as one rule the box and its tests share. Enter runs the query and Shift+Enter adds a
// line, as the console's chat inputs take them; Ctrl or Cmd+Enter runs it whatever is open. While suggestions show,
// the arrows move through them, Enter or Tab takes one and Escape closes them, going no further (a window or the
// floating chat under the box keeps its own Escape); Alt+Down or Ctrl+Space opens them. Nothing is taken while an
// input method is composing, so a Korean syllable's Enter only ends the syllable.

export interface BoxKeyState {
  open: boolean
  active: number
  count: number
}

export interface KeyPress {
  key: string
  shiftKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  // KeyboardEvent.isComposing, and keyCode 229, which Safari gives the Enter that ends a composition
  isComposing?: boolean
  keyCode?: number
}

export type BoxAction = 'none' | 'run' | 'accept' | 'close' | 'open' | 'move'

export interface KeyOutcome {
  action: BoxAction
  // the option shown as active after the key
  active: number
  // the key's own effect (a line, a caret move, the focus moving on) is kept from happening
  prevent: boolean
  // the key goes no further up the page
  stop: boolean
}

export function boxKey(state: BoxKeyState, e: KeyPress): KeyOutcome {
  const none: KeyOutcome = { action: 'none', active: state.active, prevent: false, stop: false }
  // the composing rule of the chat inputs (hooks/useChatTextarea)
  if (e.isComposing || e.key === 'Process' || e.keyCode === 229) return none
  const command = !!(e.ctrlKey || e.metaKey)
  if (e.key === 'Enter' && command) return { action: 'run', active: state.active, prevent: true, stop: false }
  const listed = state.open && state.count > 0
  if (state.open && e.key === 'Escape') return { action: 'close', active: state.active, prevent: true, stop: true }
  if (listed) {
    if (e.key === 'ArrowDown' && !e.altKey) return { action: 'move', active: (state.active + 1) % state.count, prevent: true, stop: false }
    if (e.key === 'ArrowUp') return { action: 'move', active: (state.active - 1 + state.count) % state.count, prevent: true, stop: false }
    if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !command && !e.altKey) return { action: 'accept', active: state.active, prevent: true, stop: false }
  }
  if ((e.key === 'ArrowDown' && e.altKey) || (e.key === ' ' && e.ctrlKey)) return { action: 'open', active: 0, prevent: true, stop: false }
  if (e.key === 'Enter' && !e.shiftKey && !e.altKey) return { action: 'run', active: state.active, prevent: true, stop: false }
  return none
}
