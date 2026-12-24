// When a log box follows its newest line: only while it is at its end, stopped by the person scrolling up. Shared by the
// dashboards' tail view and the console's log view.

/** Whether a scroll box is at its end (within `slack` px): new lines follow only while it is. */
export const atEnd = (box: { scrollTop: number; scrollHeight: number; clientHeight: number }, slack = 24): boolean =>
  box.scrollHeight - box.scrollTop - box.clientHeight <= slack

/** What a person did to the box that stops the follow: scrolling up, a key that goes up, a touch drag, a press on the bar. */
export type TailInput = { kind: 'wheel'; deltaY: number } | { kind: 'key'; key: string } | { kind: 'touch' } | { kind: 'bar' }

/** Whether a person's input stops the follow. A scroll event is no input: the box scrolls itself as lines come. */
export const pausesFollow = (e: TailInput): boolean =>
  e.kind === 'wheel' ? e.deltaY < 0 : e.kind === 'key' ? ['ArrowUp', 'PageUp', 'Home'].includes(e.key) : true

/** Whether a person's input pushes the box down, which with the box at its end starts the follow again. */
export const resumesFollow = (e: TailInput): boolean =>
  e.kind === 'wheel' ? e.deltaY > 0 : e.kind === 'key' && ['ArrowDown', 'PageDown', 'End'].includes(e.key)
