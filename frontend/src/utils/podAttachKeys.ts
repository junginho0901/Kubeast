/*
 * Keys an Attach window does not hand to the program as they come. The container's terminal runs the kernel's line
 * discipline with its default settings (Linux n_tty, termios c_cc), and these control characters act on the program
 * or on its output there, whatever the program wants:
 *
 *   Ctrl-C  0x03  VINTR   SIGINT to the foreground process group (ends most programs)
 *   Ctrl-\  0x1c  VQUIT   SIGQUIT (ends the program, often with a core dump)
 *   Ctrl-Z  0x1a  VSUSP   SIGTSTP (stops the program; nobody is there to continue it)
 *   Ctrl-D  0x04  VEOF    end of input on an empty line (a shell or a reader ends)
 *   Ctrl-S  0x13  VSTOP   stops the terminal's output with IXON on: the program sleeps at its next write and stays so
 *                         after the window closes, until someone sends Ctrl-Q
 *
 * Not listed, with the reason: Ctrl-Q (VSTART) lets a stopped output run again, so it is sent; Ctrl-V, Ctrl-W,
 * Ctrl-U, Ctrl-R edit the line only; VDISCARD (Ctrl-O) and VDSUSP (Ctrl-Y) are not implemented by Linux's n_tty. A
 * program that put the terminal in raw mode reads these as plain keys; the window cannot know, so it holds them all.
 * What the window cannot hold back is what the person means: the second press of a held key, and any line a program
 * reads as a command (a shell that is the program runs what is typed in it).
 */
const HELD: Record<string, string> = { '\x03': 'Ctrl-C', '\x04': 'Ctrl-D', '\x1c': 'Ctrl-\\', '\x1a': 'Ctrl-Z' }
/** Never sent, pressed once or twice: a stopped terminal output outlives the window that stopped it. */
const NEVER: Record<string, string> = { '\x13': 'Ctrl-S' }

/** How long the second press of a held key counts as the person meaning it. */
export const ATTACH_HOLD_MS = 3000

export interface AttachKeyResult {
  /** What goes to the program; empty when nothing does. */
  send: string
  /** The key kept back for a second press, to tell the person. */
  held: string | null
  /** The key that is never sent, to tell the person. */
  dropped: string | null
}

/**
 * Makes the filter an Attach window runs its typed data through. One press of a held key is kept back and told; the
 * same key again within ATTACH_HOLD_MS is sent. A key repeating because it is kept down (repeat) is never the second
 * press. Ctrl-S is never sent. A held or never-sent character inside pasted text (more than one character at once) is
 * dropped, so a paste cannot stop or freeze the program.
 */
export function createAttachKeys(now: () => number = Date.now) {
  const pending = new Map<string, number>()
  return (data: string, repeat = false): AttachKeyResult => {
    if (data.length === 1 && NEVER[data]) return { send: '', held: null, dropped: NEVER[data] }
    if (data.length === 1 && HELD[data]) {
      if (repeat) return { send: '', held: null, dropped: null }
      const at = pending.get(data)
      if (at !== undefined && now() - at <= ATTACH_HOLD_MS) {
        pending.delete(data)
        return { send: data, held: null, dropped: null }
      }
      pending.set(data, now())
      return { send: '', held: HELD[data], dropped: null }
    }
    let send = data
    for (const key of [...Object.keys(HELD), ...Object.keys(NEVER)]) send = send.split(key).join('')
    return { send, held: null, dropped: null }
  }
}
