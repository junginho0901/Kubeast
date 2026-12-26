import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SIZE_SETTLE_MS, sizeSender } from './terminalSize'

const sent: number[][] = []
const socket = { readyState: 1, send: (data: Uint8Array) => { sent.push([...data]) } }
let resized: () => void = () => {}
let watching = true
const term = { cols: 80, rows: 24, onResize: (listener: () => void) => { resized = listener; return { dispose: () => { watching = false } } } }
const size = (cols: number, rows: number) => {
  Object.assign(term, { cols, rows })
  resized()
}
const frame = (...bytes: number[]) => new Uint8Array(bytes).buffer
const make = () => sizeSender(socket as unknown as WebSocket, term)

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', { OPEN: 1 })
  sent.length = 0
  watching = true
  Object.assign(socket, { readyState: 1 })
  Object.assign(term, { cols: 80, rows: 24 })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the size a terminal sends', () => {
  it('sends nothing to a server that never asked', () => {
    make()
    size(100, 30)
    vi.advanceTimersByTime(SIZE_SETTLE_MS * 2)
    expect(sent).toEqual([])
  })

  it('sends the size it has once asked, then the one a run of changes stops at, each once', () => {
    const sender = make()
    expect(sender.heard('text')).toBe(false)
    expect(sender.heard(frame(1, 65))).toBe(false)
    expect(sender.heard(frame(4))).toBe(true)
    expect(sent).toEqual([[4, 0, 80, 0, 24]])
    for (let cols = 90; cols <= 300; cols += 10) {
      size(cols, 30)
      vi.advanceTimersByTime(16)
    }
    expect(sent).toHaveLength(1)
    vi.advanceTimersByTime(SIZE_SETTLE_MS)
    expect(sent.at(-1)).toEqual([4, 1, 44, 0, 30])
    size(300, 30)
    vi.advanceTimersByTime(SIZE_SETTLE_MS)
    expect(sent).toHaveLength(2)
  })

  it('sends nothing on a closed socket or after it stops', () => {
    const sender = make()
    sender.heard(frame(4))
    socket.readyState = 3
    size(100, 30)
    vi.advanceTimersByTime(SIZE_SETTLE_MS)
    socket.readyState = 1
    size(120, 30)
    sender.stop()
    vi.advanceTimersByTime(SIZE_SETTLE_MS)
    expect(sent).toHaveLength(1)
    expect(watching).toBe(false)
  })
})
