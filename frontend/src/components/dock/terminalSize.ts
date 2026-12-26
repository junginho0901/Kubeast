// The shell draws to the size its terminal has (vi, top, a long command line): the server says on channel 4 that it takes
// sizes (remote_shell's shellSizes), and from then each new one goes as a binary frame of five bytes. Keys go as text, so
// the two never mix; a server that says nothing is sent nothing.

const SIZES = 4
// a dragged line changes the size at every frame: the size it stops at is sent
export const SIZE_SETTLE_MS = 200

interface Sized {
  cols: number
  rows: number
  onResize(listener: () => void): { dispose(): void }
}

export function sizeSender(ws: WebSocket, term: Sized) {
  let told = false
  let sent = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  const send = () => {
    if (!told || ws.readyState !== WebSocket.OPEN) return
    const { cols, rows } = term
    if (!(cols > 0 && rows > 0) || `${cols}x${rows}` === sent) return
    sent = `${cols}x${rows}`
    ws.send(new Uint8Array([SIZES, cols >> 8, cols & 255, rows >> 8, rows & 255]))
  }
  const watch = term.onResize(() => {
    clearTimeout(timer)
    timer = setTimeout(send, SIZE_SETTLE_MS)
  })
  return {
    /** True for the server's frame that asks for sizes, which is no output. */
    heard(data: unknown): boolean {
      if (typeof data === 'string' || new Uint8Array(data as ArrayBuffer)[0] !== SIZES) return false
      told = true
      send()
      return true
    },
    stop() {
      clearTimeout(timer)
      watch.dispose()
    },
  }
}
