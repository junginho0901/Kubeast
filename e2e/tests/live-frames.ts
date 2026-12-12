import type { Page, WebSocket } from '@playwright/test'

// The live list socket (/api/v1/cluster/wsMultiplexer) as the specs read it, with the shared watch on or off
// (features.sharedWatch). A list that joins the server's shared watch is sent a RESYNC first and none of the objects
// already there; with sharedWatch.firstRows a list whose read goes through rowsFirst asks for its first rows (a REQUEST
// with rows) and gets them as ROWS and ROWS_END, with no GET of the list. Off, a watch of its own sends every object as a
// change (DATA) first, and every list is read by GET.

export type LiveFrame = {
  type?: string
  clusterId?: string
  path?: string
  query?: string
  n?: number
  rows?: boolean
  data?: unknown
  error?: { message?: string; reason?: string }
}

export function frameOf(payload: string | Buffer): LiveFrame | undefined {
  try {
    const frame = JSON.parse(String(payload))
    return frame && typeof frame === 'object' ? (frame as LiveFrame) : undefined
  } catch {
    return undefined
  }
}

// The kind a watch path ends in: /apis/apps/v1/namespaces/a/deployments is deployments.
export const kindOf = (path?: string) => (path ?? '').split('?')[0].split('/').pop() ?? ''

// The console watches PersistentVolumes as /api/v1/pvs; every other list's watch path ends in its kind.
const WATCHED_AS: Record<string, string> = { persistentvolumes: 'pvs' }

// Whether a frame received says the watch of a list of the kind `plural` is on: a change (DATA), the RESYNC that a list
// joining the shared watch starts with, or its first rows (ROWS, ROWS_END). An ERROR, an ALIVE or a ROWS_NONE does not.
export function watchIsOn(plural: string) {
  const kinds = [plural, WATCHED_AS[plural]].filter(Boolean)
  return (frame: { payload: string | Buffer }) => {
    const f = frameOf(frame.payload)
    return !!f && ['DATA', 'RESYNC', 'ROWS', 'ROWS_END'].includes(f.type ?? '') && kinds.includes(kindOf(f.path))
  }
}

// Whether a live list socket the page opens after this call carries, within `timeout`, a frame that watchIsOn(plural)
// takes. Called before the page opens the screen: it listens from each socket's start, so a lone RESYNC is not missed.
export function watchTurnsOn(page: Page, plural: string, timeout = 30_000): Promise<boolean> {
  const on = watchIsOn(plural)
  return new Promise((resolve) => {
    let done = false
    const end = (result: boolean) => {
      if (done) return
      done = true
      clearTimeout(timer)
      page.off('websocket', seen)
      resolve(result)
    }
    const seen = (ws: WebSocket) => {
      if (/wsMultiplexer/.test(ws.url())) ws.on('framereceived', (f) => { if (on(f)) end(true) })
    }
    const timer = setTimeout(() => end(false), timeout)
    page.on('websocket', seen)
  })
}

// The lists whose watch path `takes` holds read themselves by GET in this page whatever features.sharedWatch.firstRows
// says, for a spec that answers that GET in the browser (a 503, a 403): their REQUEST that asks for first rows is answered
// here with ROWS_NONE of no turn, which has the screen read the list at once, and goes no further, so the server follows
// nothing for them in this page. A REQUEST without rows (the switch off, or a list opened before the features answer)
// and every other frame go on as they were. Routed before the page opens its socket.
export async function readsByGet(page: Page, takes: (path: string) => boolean) {
  await page.routeWebSocket(/\/wsMultiplexer/, (ws) => {
    const server = ws.connectToServer()
    const answered = new Set<string>()
    ws.onMessage((message) => {
      const msg = frameOf(message)
      const key = `${msg?.clusterId}\n${msg?.path}?${msg?.query}`
      if (msg?.type === 'REQUEST' && msg.rows === true && takes(msg.path ?? '')) {
        answered.add(key)
        ws.send(JSON.stringify({ type: 'ROWS_NONE', clusterId: msg.clusterId, path: msg.path, query: msg.query, data: { reason: 'off' } }))
        return
      }
      // the server never had that watch
      if (msg?.type === 'CLOSE' && answered.delete(key)) return
      server.send(message)
    })
  })
}

// A page whose lists come from the list API alone, with no live update: each live list socket it opens is closed at
// once, so a list reads itself at once (on a socket that opens and says nothing, a list that asked for its first rows
// waits a while for a first frame), and the page opens another now and then, closed the same way.
export const closeLiveSockets = (page: Page) => page.routeWebSocket(/\/wsMultiplexer/, (ws) => ws.close())
