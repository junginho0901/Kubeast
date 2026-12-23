// The size and the keys of the query editor (QueryEditor.tsx), kept apart from monaco so they can be held by tests.

export const LINE_HEIGHT = 20
export const PAD = 5
// a box grows a line at a time to this many lines, then scrolls inside
export const MAX_LINES = 8
// the box's border takes the 2 px that make one line 32 px high
export const BORDER = 2

/** The editor's height for a content height monaco reports: at least `minLines` lines, at most `MAX_LINES`. */
export function editorHeight(contentHeight: number, minLines: 1 | 2): number {
  const lo = PAD * 2 + LINE_HEIGHT * minLines
  const hi = PAD * 2 + LINE_HEIGHT * MAX_LINES
  return Math.min(hi, Math.max(lo, Math.round(contentHeight)))
}

/** The whole box's height with its border: 32 for one line, 52 for two, 172 at eight. */
export const boxHeight = (editor: number): number => editor + BORDER

/**
 * Whether Enter runs the query: not while an input method composes (Hangul's last syllable ends with the Enter that
 * would run it), and not while the suggestion list is open (Enter takes the pick then).
 */
export function enterRuns(s: { composing: boolean; suggestVisible: boolean }): boolean {
  return !s.composing && !s.suggestVisible
}

/** What the keys call: the editor's own actions, so a key reaches the box that has the focus and no other. */
export interface QueryKeyActions {
  run: () => void
  suggest: () => void
  newline: () => void
  composing: () => boolean
}

interface KeyHost {
  addAction: (a: {
    id: string; label: string; keybindings: number[]; keybindingContext?: string; run: () => void
  }) => { dispose: () => void }
}
interface KeyCodes {
  KeyCode: { Enter: number; DownArrow: number; Space: number }
  KeyMod: { Shift: number; CtrlCmd: number; Alt: number; WinCtrl: number }
}

/**
 * Binds the box's keys as actions of this editor (`addAction` puts the editor's id in the key's condition and gives back
 * a disposable; `addCommand` binds a key for every editor on the page and cannot be taken back). Dispose the result when
 * the box unmounts.
 */
export function bindQueryKeys(editor: KeyHost, m: KeyCodes, a: QueryKeyActions): { dispose: () => void } {
  const { KeyCode: K, KeyMod: M } = m
  const parts = [
    // Enter takes the pick while the suggestion list is open, and a composing syllable's Enter is the IME's
    editor.addAction({ id: 'kubeast.query.run', label: 'Run the query', keybindings: [K.Enter], keybindingContext: '!suggestWidgetVisible', run: () => { if (enterRuns({ composing: a.composing(), suggestVisible: false })) a.run() } }),
    editor.addAction({ id: 'kubeast.query.newline', label: 'Add a line', keybindings: [M.Shift | K.Enter], run: a.newline }),
    editor.addAction({ id: 'kubeast.query.runKey', label: 'Run the query (Ctrl/Cmd+Enter)', keybindings: [M.CtrlCmd | K.Enter], run: a.run }),
    editor.addAction({ id: 'kubeast.query.suggest', label: 'Show suggestions', keybindings: [M.Alt | K.DownArrow, M.WinCtrl | K.Space, M.CtrlCmd | K.Space], run: a.suggest }),
  ]
  return { dispose: () => parts.forEach((p) => p.dispose()) }
}

/** The keys the editor binds, as [name, what it does]: the keys sentence of the box says the same. */
export const KEY_MAP = [
  ['Enter', 'run'],
  ['Shift+Enter', 'newline'],
  ['Ctrl/Cmd+Enter', 'run'],
  ['Ctrl+Space', 'suggest'],
  ['Alt+Down', 'suggest'],
] as const
