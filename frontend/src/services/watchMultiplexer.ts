import { getCurrentClusterID } from './clusterRef'
import { liveSessionEnded, onSessionChange, SESSION_ENDED_CLOSE_CODE } from './auth'
import { clearWatchProblem, recordWatchFrame, setSocketDown } from './watchProblemStore'

type ClientMessage = {
  type: 'REQUEST' | 'CLOSE'
  clusterId: string
  path: string
  query: string
  userId?: string
  // the client missed what happened before this watch: the server answers one RESYNC once it is on
  resync?: boolean
  // the list's first rows come over this socket (services/firstRows): RESYNC{rows}, ROWS and ROWS_END, or ROWS_NONE
  rows?: boolean
}

type ServerMessage = {
  // the cluster its REQUEST named; a server older than this field leaves it out
  clusterId?: string
  path: string
  query: string
  // the turn of a list's first rows, counted from 1 on each socket; ROWS_NONE of a list off the shared watch has none
  n?: number
} & (
  | { type: 'DATA'; data: any }
  | { type: 'ERROR'; error: { message?: string; reason?: string; limit_scope?: string } }
  | { type: 'COMPLETE' }
  // the watch started over and cannot say what was deleted meanwhile: read the list again; with rows, turn n's rows come
  | { type: 'RESYNC'; data?: { rows?: boolean } }
  // what a watch of changes covers changed (notify=1 in its query)
  | { type: 'CHANGED' }
  // turn n's first rows: the body of the list's read
  | { type: 'ROWS'; data: unknown }
  // turn n's first rows are all there: count of them
  | { type: 'ROWS_END'; data: { count: number } }
  // no first rows for turn n: read the list
  | { type: 'ROWS_NONE'; data: { reason: string } }
)

// The frame a server sends first and then on a beat to a socket that asks (alive=1); no listener gets it.
type AliveMessage = { type: 'ALIVE'; everyMs?: number }

type Listener = (msg: ServerMessage) => void

const getWsBase = () => {
  const raw = (import.meta.env.VITE_WS_URL || '').trim()
  if (raw) {
    return raw.replace(/^http/, 'ws')
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${window.location.host}`
}

const makeKey = (clusterId: string, path: string, query: string) => `${clusterId}\n${path}?${query}`

// How long a watch refused a place waits to ask again: doubling up to the cap, each wait somewhere between half and one
// and a half of that, since the tabs a full server refuses were refused together.
// How long a socket stays open before the reconnect waits start over (watchMultiplexer.steadyTimer).
export const STEADY_MS = 10_000
const REFUSED_WAIT_MS = 30_000
const REFUSED_WAIT_MAX_MS = 300_000
const refusedWait = (tries: number) => Math.min(REFUSED_WAIT_MS * 2 ** tries, REFUSED_WAIT_MAX_MS) * (0.5 + Math.random())

const tabHidden = () => typeof document !== 'undefined' && document?.visibilityState === 'hidden'

// A server that sends ALIVE frames sends one before anything else and then one every beat its frame names (everyMs, 10 s),
// or one with each ping (every 25 s) when it names none. A socket of such a server with no frame for ALIVE_BEATS beats
// (QUIET_MS for one that names none), or none within FIRST_FRAME_MS of opening, stopped carrying what the server sends
// (the upgrade answered and not a byte after it): it is let go and another opened. A socket whose first frame is something
// else is of a server that does not send them, and is not watched. A socket not open within OPEN_MS is let go whatever
// its server: the gateway answers a request its upstream does not within 75 s.
export const FIRST_FRAME_MS = 10_000
export const QUIET_MS = 60_000
export const ALIVE_BEATS = 3
export const OPEN_MS = 20_000
const QUIET_CLOSE_CODE = 4408
// Watches that no frame has reached for this long, over however many sockets, are said on the page to be stopped; a
// restart or a short break of the network is over well before.
export const DOWN_AFTER_MS = 30_000
// A socket that has carried no frame at all this long after it opened is silent (silent, onSilent). A server that sends
// ALIVE frames writes one right after the upgrade, before it reads a REQUEST or checks an access (k8s-service
// HandleWebSocket), so it comes right behind the open: 700 sockets opening at once after a restart had none wait
// FIRST_FRAME_MS for it. A socket with none by then has a server that is not answering on it (a proxy that took the
// upgrade and passes nothing on), and the lists that wait for their first rows on it read themselves (services/firstRows),
// well before their FIRST_FRAME_WAIT_MS. The socket is not let go for it: its server may be one that sends no ALIVE.
export const SILENT_OPEN_MS = 5_000

// How long a socket waits for its next frame once its server sent an ALIVE frame: ALIVE_BEATS of the beat that frame
// names, or QUIET_MS for a beat it does not name or that is outside 1 to 25 s.
const quietWait = (alive: AliveMessage) => {
  const every: unknown = alive.everyMs
  return typeof every === 'number' && every >= 1_000 && every <= 25_000 ? every * ALIVE_BEATS : QUIET_MS
}

class WebSocketMultiplexer {
  private socket: WebSocket | null = null
  private listeners = new Map<string, Set<Listener>>()
  // subscriptions: WS reconnect 시 어떤 (cluster, path, query) 들을 다시 REQUEST
  // 해야 하는지 알아야 하므로 ClientMessage 자체를 별도 보관. listeners 와 1:1.
  private subscriptions = new Map<string, ClientMessage>()
  private connecting: Promise<WebSocket> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectAttempts = 0
  // A socket that stays open STEADY_MS starts the waits over; one the server closes sooner (a check that fails on every
  // connection) keeps them growing, so it is not opened again every second.
  private steadyTimer: ReturnType<typeof setTimeout> | null = null
  private lastSessionEnd = 0
  // the watches the server refused a place, and how many times
  private refused = new Map<string, number>()
  private refusedTimer: ReturnType<typeof setTimeout> | null = null
  // the watches an earlier socket carried, or ended before it could
  private carried = new Set<string>()
  // the watches a frame has answered on this socket
  private answered = new Set<string>()
  // the watches whose last frame on this socket was an ERROR
  private refusedNow = new Set<string>()
  private closeListeners = new Set<() => void>()
  // whether the open socket has carried no frame for SILENT_OPEN_MS since it opened, and who is told when it has not
  private silentNow = false
  private silentTimer: ReturnType<typeof setTimeout> | null = null
  private silentListeners = new Set<() => void>()
  // whether the server of the last socket that had a frame sends ALIVE frames, and the wait for the next frame
  private serverSendsAlive = false
  private quietMs = QUIET_MS
  private quietTimer: ReturnType<typeof setTimeout> | null = null

  // since when the watches have had no socket that carries, and the wait to say so
  private downSince: number | null = null
  private downTimer: ReturnType<typeof setTimeout> | null = null

  // Counts from the first socket that did not carry, not from each one that follows it.
  private armDown() {
    if (this.downTimer || this.subscriptions.size === 0) return
    this.downSince ??= Date.now()
    this.downTimer = setTimeout(() => {
      this.downTimer = null
      setSocketDown(true)
    }, Math.max(0, this.downSince + DOWN_AFTER_MS - Date.now()))
  }

  private stopDown() {
    if (this.downTimer) clearTimeout(this.downTimer)
    this.downTimer = null
    setSocketDown(false)
  }

  private carrying() {
    this.downSince = null
    this.stopDown()
  }

  private getReconnectDelay(): number {
    // exponential backoff: 1s → 2s → 4s → 8s → 16s → 30s (max); a restart closes every socket at once, so each waits half of that to all of it.
    const base = 1000
    const max = 30000
    const ceiling = Math.min(base * Math.pow(2, this.reconnectAttempts), max)
    return ceiling / 2 + Math.random() * (ceiling / 2)
  }

  private stopSteadyTimer() {
    if (this.steadyTimer) clearTimeout(this.steadyTimer)
    this.steadyTimer = null
  }

  private stopQuietTimer() {
    if (this.quietTimer) clearTimeout(this.quietTimer)
    this.quietTimer = null
  }

  private stopSilentTimer() {
    if (this.silentTimer) clearTimeout(this.silentTimer)
    this.silentTimer = null
    this.silentNow = false
  }

  // Told once if socket, just open, carries no frame within SILENT_OPEN_MS.
  private waitForSilence(socket: WebSocket) {
    this.stopSilentTimer()
    this.silentTimer = setTimeout(() => {
      this.silentTimer = null
      if (this.socket !== socket) return
      this.silentNow = true
      this.silentListeners.forEach((listener) => listener())
    }, SILENT_OPEN_MS)
  }

  // Waits ms for socket's next step, its open and then each frame; none lets the socket go.
  private waitForFrame(socket: WebSocket, ms: number) {
    this.stopQuietTimer()
    this.quietTimer = setTimeout(() => {
      this.quietTimer = null
      if (this.socket === socket) this.letGoQuiet(socket)
    }, ms)
  }

  // Lets go of a socket that stopped carrying the server's frames: its close may never come, so this goes on as its
  // close would, and another socket opens after the wait.
  private letGoQuiet(socket: WebSocket) {
    socket.onclose = null
    socket.onmessage = null
    try {
      socket.close(QUIET_CLOSE_CODE, 'no frame')
    } catch {
      // closing already
    }
    this.socketEnded()
  }

  private socketEnded(code?: number) {
    this.socket = null
    this.connecting = null
    this.stopSteadyTimer()
    this.stopQuietTimer()
    this.stopSilentTimer()
    this.answered.clear()
    this.refusedNow.clear()
    // Every watch left had a gap, also one this socket never opened for: its list was read while nothing followed it.
    for (const key of this.subscriptions.keys()) this.carried.add(key)
    // a socket that ended with nothing to follow starts no count, and the next list starts its own
    if (this.subscriptions.size === 0) this.downSince = null
    this.armDown()
    this.closeListeners.forEach((listener) => listener())
    if (code === SESSION_ENDED_CLOSE_CODE) {
      const lastEnd = this.lastSessionEnd
      this.lastSessionEnd = Date.now()
      void liveSessionEnded(lastEnd).then((reopen) => {
        if (reopen) this.scheduleReconnect()
      })
      return
    }
    // with subscriptions left, it connects again after the backoff
    this.scheduleReconnect()
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return
    if (this.subscriptions.size === 0) return // 구독자 없으면 reconnect 불필요
    const delay = this.getReconnectDelay()
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.reconnectAttempts += 1
      this.connect().catch(() => {
        // connect 실패 → 다시 backoff
        this.scheduleReconnect()
      })
    }, delay)
  }

  // A frame goes to the cluster it names, so one still on its way when the screen moved to another cluster goes
  // nowhere. A server that does not name clusters yet (an upgrade under way) leaves only the path and query to go by.
  private dispatch(msg: ServerMessage) {
    if (msg.clusterId) {
      const key = makeKey(msg.clusterId, msg.path, msg.query)
      if (this.listeners.has(key)) this.noteFrame(key, msg)
      this.listeners.get(key)?.forEach((fn) => fn(msg))
      return
    }
    for (const [key, sub] of this.subscriptions) {
      if (sub.path === msg.path && sub.query === msg.query) {
        this.noteFrame(key, msg)
        this.listeners.get(key)?.forEach((fn) => fn(msg))
      }
    }
  }

  private noteFrame(key: string, msg: ServerMessage) {
    recordWatchFrame(key, msg)
    if (msg.type === 'ERROR') {
      this.answered.delete(key)
      this.refusedNow.add(key)
    } else {
      this.answered.add(key)
      this.refusedNow.delete(key)
    }
    if (msg.type === 'ERROR' && msg.error?.reason === 'limit') {
      this.refused.set(key, (this.refused.get(key) ?? -1) + 1)
      this.scheduleAskingRefused()
    } else {
      this.refused.delete(key)
    }
  }

  // Other refusals stay until the grant changes, and that ends the socket; a place may free up with nothing to say so.
  // A hidden tab takes no place from one somebody is looking at: it asks again soon after it shows.
  private scheduleAskingRefused() {
    if (this.refusedTimer || this.refused.size === 0) return
    this.refusedTimer = setTimeout(() => {
      this.refusedTimer = null
      if (tabHidden()) this.scheduleAskingRefused()
      else this.askRefused(this.refused.size)
    }, refusedWait(tabHidden() ? 0 : Math.max(...this.refused.values())))
  }

  // The answer is a frame: a refusal schedules the next time, a place ends it with the RESYNC this asks for.
  private askRefused(count: number) {
    if (this.socket?.readyState !== WebSocket.OPEN || tabHidden()) return
    for (const key of [...this.refused.keys()].slice(0, count)) {
      const msg = this.subscriptions.get(key)
      if (msg) this.socket.send(JSON.stringify({ ...msg, resync: true }))
    }
  }

  private forgetRefused() {
    this.refused.clear()
    if (this.refusedTimer) clearTimeout(this.refusedTimer)
    this.refusedTimer = null
  }

  // Whether this list is followed already, which a drawer on one of its objects can share.
  follows(clusterId: string, path: string, query: string): boolean {
    return this.subscriptions.has(makeKey(clusterId, path, query))
  }

  // Whether a frame has come on this socket: who joins such a watch hears nothing until something changes.
  answers(clusterId: string, path: string, query: string): boolean {
    return this.answered.has(makeKey(clusterId, path, query))
  }

  // Whether the last frame of this watch on this socket was an ERROR: who joins it hears nothing until the server answers
  // otherwise.
  refuses(clusterId: string, path: string, query: string): boolean {
    return this.refusedNow.has(makeKey(clusterId, path, query))
  }

  // Whether the open socket has carried no frame, ALIVE included, for SILENT_OPEN_MS since it opened.
  silent(): boolean {
    return this.silentNow
  }

  // Told when the open socket has carried no frame for SILENT_OPEN_MS since it opened.
  onSilent(listener: () => void): () => void {
    this.silentListeners.add(listener)
    return () => {
      this.silentListeners.delete(listener)
    }
  }

  private waitForOpen(socket: WebSocket): Promise<void> {
    if (socket.readyState === WebSocket.OPEN) return Promise.resolve()

    return new Promise<void>((resolve, reject) => {
      const handleOpen = () => {
        cleanup()
        resolve()
      }
      const handleError = () => {
        cleanup()
        reject(new Error('WebSocket connection failed'))
      }
      const handleClose = () => {
        cleanup()
        reject(new Error('WebSocket closed before open'))
      }
      const cleanup = () => {
        socket.removeEventListener('open', handleOpen)
        socket.removeEventListener('error', handleError)
        socket.removeEventListener('close', handleClose)
      }
      socket.addEventListener('open', handleOpen)
      socket.addEventListener('error', handleError)
      socket.addEventListener('close', handleClose)
    })
  }

  private async connect(): Promise<WebSocket> {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      return this.socket
    }

    if (this.socket && this.socket.readyState === WebSocket.CONNECTING) {
      await this.waitForOpen(this.socket)
      return this.socket
    }

    if (this.connecting) {
      return this.connecting
    }

    // The handshake is gated on ?cluster= like every REST call (k8s-service
    // ClusterMiddleware); without it the server checks the default cluster,
    // which a user with a grant on another cluster only cannot open. Each
    // REQUEST message still names its own clusterId and is gated again.
    const cid = getCurrentClusterID()
    const wsUrl = `${getWsBase()}/api/v1/cluster/wsMultiplexer?${cid ? `cluster=${encodeURIComponent(cid)}&` : ''}alive=1`
    const socket = new WebSocket(wsUrl)
    this.socket = socket
    this.waitForFrame(socket, OPEN_MS)
    this.armDown()

    // The first frame says whether this server sends ALIVE frames, and its beat; while it does, each frame waits for the next.
    let framed = false
    socket.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data) as ServerMessage | AliveMessage
        if (this.socket === socket) {
          this.carrying()
          if (!framed) {
            this.serverSendsAlive = msg.type === 'ALIVE'
            if (msg.type === 'ALIVE') this.quietMs = quietWait(msg)
            this.stopSilentTimer()
          }
          if (this.serverSendsAlive) this.waitForFrame(socket, this.quietMs)
          else this.stopQuietTimer()
        }
        framed = true
        if (msg.type !== 'ALIVE') this.dispatch(msg)
      } catch (err) {
        console.warn('watch multiplexer parse error', err)
      }
    }

    socket.onclose = (event) => this.socketEnded(event?.code)

    this.connecting = (async () => {
      await this.waitForOpen(socket)
      // open: a socket of a server that sent ALIVE frames before gets its first within FIRST_FRAME_MS, any other waits no more
      if (!framed && this.socket === socket) {
        if (this.serverSendsAlive) this.waitForFrame(socket, FIRST_FRAME_MS)
        else this.stopQuietTimer()
        this.waitForSilence(socket)
      }
      // 연결 성공: 기존 구독 전부 재전송, and the backoff counter starts over once the socket has stayed open.
      this.stopSteadyTimer()
      this.steadyTimer = setTimeout(() => {
        this.steadyTimer = null
        if (this.socket === socket) this.reconnectAttempts = 0
      }, STEADY_MS)
      // A watch that still cannot start says so again.
      for (const key of this.subscriptions.keys()) clearWatchProblem(key)
      this.forgetRefused()
      // A watch an earlier socket carried, or ended without, says it missed the gap, and the server answers a RESYNC once it is on: a list's
      // watch opens with the objects there are, not those deleted meanwhile, and a watch of changes opens with nothing.
      for (const [key, msg] of this.subscriptions) {
        try {
          socket.send(JSON.stringify(this.carried.has(key) ? { ...msg, resync: true } : msg))
          this.carried.add(key)
        } catch {
          // send 실패는 onclose 가 처리.
        }
      }
      return socket
    })()

    try {
      return await this.connecting
    } finally {
      this.connecting = null
    }
  }

  // Lets go of every watch and of the socket, with no reconnect: the socket stays the identity it opened as, so when the
  // person signed in changes the next subscription opens a socket of its own with the cookie the browser holds then.
  close() {
    for (const key of this.subscriptions.keys()) clearWatchProblem(key)
    this.listeners.clear()
    this.subscriptions.clear()
    this.carried.clear()
    this.answered.clear()
    this.refusedNow.clear()
    this.forgetRefused()
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    this.stopSteadyTimer()
    this.stopQuietTimer()
    this.stopSilentTimer()
    this.carrying()
    this.reconnectAttempts = 0
    this.lastSessionEnd = 0
    this.connecting = null
    const socket = this.socket
    this.socket = null
    if (!socket) return
    // its close event comes later and would reach the socket opened after it
    socket.onclose = null
    try {
      socket.close()
    } catch {
      // closing already
    }
    this.closeListeners.forEach((listener) => listener())
  }

  // Told each time the socket closes: its watches have stopped, and no frame says so.
  onSocketClosed(listener: () => void): () => void {
    this.closeListeners.add(listener)
    return () => {
      this.closeListeners.delete(listener)
    }
  }

  async subscribe(msg: ClientMessage, onMessage: Listener): Promise<() => void> {
    const key = makeKey(msg.clusterId, msg.path, msg.query)
    const set = this.listeners.get(key) || new Set()
    set.add(onMessage)
    this.listeners.set(key, set)

    const wasNewSubscription = !this.subscriptions.has(key)
    this.subscriptions.set(key, msg)
    if (this.downSince !== null) this.armDown()

    // connect() 가 새 socket 을 만들면 onopen 에서 모든 subscriptions 의
    // REQUEST 를 전송. 이미 OPEN 인 socket 에 새 subscription 이 추가되는
    // 경우만 여기서 직접 REQUEST 보냄 (dedup: 기존 subscription 은 무시).
    const wasOpenBefore = this.socket?.readyState === WebSocket.OPEN
    let socket: WebSocket
    try {
      socket = await this.connect()
      if (socket.readyState !== WebSocket.OPEN) {
        await this.waitForOpen(socket)
      }
    } catch {
      // let go of before its socket opened (unsubscribe, close): nothing waits for that socket
      if (!this.listeners.get(key)?.has(onMessage)) return () => undefined
      // The socket did not open (it failed, or was let go before its open): the watch stays and the next socket asks for
      // it, and its list hears the close (onSocketClosed). No rejection, which a caller that does not wait would leave
      // unhandled on the page.
      this.scheduleReconnect()
      return () => this.unsubscribe(msg, onMessage)
    }
    // dropped while connecting (unsubscribe ran first): nothing to ask for
    if (wasOpenBefore && wasNewSubscription && this.listeners.get(key)?.has(onMessage)) {
      socket.send(JSON.stringify(msg))
      this.carried.add(key)
    }

    return () => this.unsubscribe(msg, onMessage)
  }

  unsubscribe(msg: ClientMessage, onMessage: Listener) {
    const key = makeKey(msg.clusterId, msg.path, msg.query)
    const set = this.listeners.get(key)
    if (!set) return
    set.delete(onMessage)
    if (set.size > 0) return

    this.listeners.delete(key)
    clearWatchProblem(key)
    this.subscriptions.delete(key)
    this.carried.delete(key)
    this.answered.delete(key)
    this.refusedNow.delete(key)
    // nothing watched is nothing gone old; a list watched next says it again if nothing has come since
    if (this.subscriptions.size === 0) this.stopDown()
    const heldAPlace = !this.refused.delete(key)
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({ ...msg, type: 'CLOSE' }))
      // The place it held goes to a watch of this tab that was refused one.
      if (heldAPlace) this.askRefused(1)
    }
  }
}

export const watchMultiplexer = new WebSocketMultiplexer()
onSessionChange(() => watchMultiplexer.close())
export { WebSocketMultiplexer }
export type { ClientMessage, ServerMessage }
