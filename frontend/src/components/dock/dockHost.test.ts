import { afterEach, describe, expect, it, vi } from 'vitest'

// The Dock as drawn: one socket to a window however it is hidden or shown, the clusters' rules, and the session's end.

await vi.hoisted(async () => (await import('@/testing/fakeDom')).installFakeDom())

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80
    rows = 24
    options = {}
    loadAddon() {}
    open() {}
    write() {}
    writeln() {}
    focus() { term.focused++ }
    dispose() {}
    attachCustomKeyEventHandler() {}
    onData() { return { dispose() {} } }
    onResize() { return { dispose() {} } }
  },
}))
const term = vi.hoisted(() => ({ focused: 0 }))
const modal = vi.hoisted(() => ({ open: false }))
vi.mock('@/hooks/useModalStack', async (original) => ({ ...(await original<typeof import('@/hooks/useModalStack')>()), modalOpen: () => modal.open }))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }))
vi.mock('react-i18next', () => {
  const t = (key: string, o?: string | { defaultValue?: string; title?: string; cluster?: string }) =>
    (typeof o === 'string' ? o : o?.defaultValue?.replace('{{title}}', o.title ?? '').replace('{{cluster}}', o.cluster ?? '') ?? key)
  return { useTranslation: () => ({ t }) }
})
const session = vi.hoisted(() => ({ resets: [] as (() => void)[], holders: new Set<() => boolean>() }))
vi.mock('@/services/auth', () => ({ handleUnauthorized: () => {}, onSessionChange: (reset: () => void) => { session.resets.push(reset) }, holdsUnsaved: (any: () => boolean) => { session.holders.add(any); return () => { session.holders.delete(any) } } }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/utils/colorMode', () => ({ useColorMode: () => 'default', getColorMode: () => 'default', terminalContrast: () => 1 }))
const list = vi.hoisted(() => ({ data: undefined as { id: string; display_name: string }[] | undefined }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => list }))
vi.mock('@/components/PodDebugTerminal', () => ({ default: () => { throw new Error('boom') } }))
// the node shell stands for a window that can be drawn again: it throws while broken, and says connected once it draws
const nodeShell = vi.hoisted(() => ({ broken: false }))
vi.mock('@/components/NodeShellTerminal', async () => {
  const { useEffect } = await import('react')
  function NodeShell({ onStatus }: { onStatus?: (status: string) => void }) {
    useEffect(() => {
      if (!nodeShell.broken) onStatus?.('connected')
    }, []) // eslint-disable-line react-hooks/exhaustive-deps
    if (nodeShell.broken) throw new Error('boom')
    return null
  }
  return { default: NodeShell }
})
// the log view stands for itself: which are drawn, on which cluster and with what kept (its stream is logsResume.test.ts)
const logs = vi.hoisted(() => ({ live: 0, drawn: [] as { clusterId?: string; keep?: object }[] }))
vi.mock('@/components/logs/PodLogView', async () => {
  const { useEffect } = await import('react')
  function LogView({ clusterId, keep }: { clusterId?: string; keep?: object }) {
    useEffect(() => {
      logs.live++
      logs.drawn.push({ clusterId, keep })
      return () => { logs.live-- }
    }, []) // eslint-disable-line react-hooks/exhaustive-deps
    return null
  }
  return { default: LogView }
})
// close is called on its own, taken off the object: no `this`
const drawer = vi.hoisted(() => {
  const it = { target: null as object | null, closed: 0, close: (): void => { it.closed++ } }
  return it
})
vi.mock('@/components/ResourceDetailContext', async (original) => ({ ...(await original<typeof import('@/components/ResourceDetailContext')>()), useResourceDetail: () => drawer }))
// stands for the details of a window: which are drawn (each drawn one reads), and what it was given
const details = vi.hoisted(() => ({ live: 0, frame: null as null | import('./DockWindowContext').DockWindowFrame, target: null as null | object, close: null as null | (() => void) }))

import { act, createElement, Fragment, useContext, useEffect } from 'react'
import { ResourceDetailContext } from '@/components/ResourceDetailContext'
import { DockWindowContext } from './DockWindowContext'
import { createRoot, type Root } from 'react-dom/client'
import { SnackbarContext } from '@/components/ui/snackbarContext'
import { ClusterContext } from '@/contexts/ClusterContext'
import { ConfirmContext } from '@/services/confirm'
import { setCurrentClusterRef } from '@/services/clusterRef'
import { byTestId, FakeNode, propsOf, walk } from '@/testing/fakeDom'
import { useDock, type DockApi } from './DockContext'
import { DockHost } from './DockHost'
import { forgetNarrowQueryForTests, NARROW_QUERY } from '@/utils/narrowSidebar'
import { DockProvider } from './DockProvider'
import type { TerminalSpec } from './dockModel'

function Detail() {
  const frame = useContext(DockWindowContext)!
  const { target, close } = useContext(ResourceDetailContext)
  details.frame = frame
  details.target = target
  details.close = close
  useEffect(() => {
    details.live++
    return () => { details.live-- }
  }, [])
  return createElement(Fragment, null, frame.actions)
}

class Socket {
  static all: Socket[] = []
  static OPEN = 1
  static CONNECTING = 0
  readyState = 1
  binaryType = ''
  closed = false
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: ((event: { code: number; reason: string }) => void) | null = null
  constructor(public url: string) { Socket.all.push(this) }
  send() {}
  close() { this.closed = true }
}

// the focus, which the fake DOM has none of: the element last focused, and the page's main
const focus = { on: null as FakeNode | null }
const page = new FakeNode(1, 'MAIN', null)
Object.assign(FakeNode.prototype, {
  focus(this: FakeNode) { focus.on = this },
  contains(this: FakeNode, other: FakeNode) { return walk(this).includes(other) },
  closest(this: FakeNode, selector: string): FakeNode | null {
    if (this.getAttribute?.(selector.slice(1, -1)) != null) return this
    return (this.parentNode as (FakeNode & { closest?: (s: string) => FakeNode | null }) | null)?.closest?.(selector) ?? null
  },
  hasAttribute(this: FakeNode, name: string) { return this.getAttribute(name) !== null },
  querySelector(this: FakeNode, selector: string) {
    const window_ = /^\[data-dock-window="(\d+)"\]$/.exec(selector)
    return window_ ? walk(this).find((n) => n.getAttribute('data-dock-window') === window_[1]) ?? null : null
  },
  querySelectorAll(this: FakeNode, selector: string) {
    return selector === '[data-dock-tab]' ? walk(this).filter((n) => n.getAttribute('data-dock-tab') !== null) : []
  },
})
Object.assign(document, { querySelector: (selector: string) => (selector === 'main' ? page : null) })
// the Dock says its height to the page on the root element
Object.assign(document.documentElement, { style: { setProperty() {}, removeProperty() {} } })

let root: Root | null = null
let container: FakeNode
let api: DockApi
let selected = 'a'
let person = 'u1'
const asked: string[] = []
let kiosk = false
let path = '/pods'
// the switch question's answer
const yes: (o: { signal?: AbortSignal }) => Promise<boolean> = async () => true
let answer = yes
const said: string[] = []
const failed: string[] = []
const cleared: string[] = []
const snackbar = {
  show: (m: { message: unknown; tone?: string }) => (m.tone === 'critical' ? failed : said).push(String(m.message)),
  dismiss: () => {},
  clear: (key: string) => { cleared.push(key) },
}
function Opener() {
  api = useDock()
  return null
}

function draw() {
  setCurrentClusterRef(selected)
  act(() => root!.render(
    createElement(SnackbarContext.Provider, { value: snackbar },
      createElement(ConfirmContext.Provider, { value: async (o) => { asked.push(o.title); return answer(o) } },
        createElement(ClusterContext.Provider, { value: { currentCluster: selected, setCurrentCluster: (id: string) => { selected = id; draw() }, forgetCluster: () => {}, isSwitching: false } },
          createElement(DockProvider, { personId: person, kiosk, children: [createElement(Opener, { key: 'o' }), createElement(DockHost, { key: 'h', kiosk, detail: Detail, path })] }))))))
}

async function start() {
  vi.stubGlobal('WebSocket', Socket)
  Object.assign(window.location, { protocol: 'http:', host: 'kubeast.test' })
  list.data = [{ id: 'a', display_name: 'A' }, { id: 'b', display_name: 'B' }]
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  draw()
}

const shell = (pod: string): TerminalSpec => ({ mode: 'shell', namespace: 'ns', pod, container: 'c', command: '/bin/sh' })
// the body of a window is loaded on the first open
const open = async (cluster: string, spec: TerminalSpec) => {
  await act(async () => { api.openTerminal(cluster, spec) })
  await act(async () => { await import('./DockBody') })
  await act(async () => { await new Promise((done) => setTimeout(done, 0)) }) // the focus a new window takes
}
const tabs = () => walk(container).filter((n) => n.nodeName === 'BUTTON' && n.getAttribute('data-dock-tab') !== null)
const windows = () => walk(container).filter((n) => n.nodeName === 'SECTION')
const click = (node: FakeNode) => act(async () => { propsOf(node).onClick() })
const labelled = (label: string) => walk(container).find((n) => n.nodeName === 'BUTTON' && n.getAttribute('aria-label') === label)!

afterEach(() => {
  act(() => root?.unmount())
  root = null
  Socket.all = []
  asked.length = 0
  selected = 'a'
  person = 'u1'
  drawer.target = null
  drawer.closed = 0
  focus.on = null
  nodeShell.broken = false
  kiosk = false
  path = '/pods'
  answer = yes
  said.length = 0
  failed.length = 0
  cleared.length = 0
  modal.open = false
  logs.live = 0
  logs.drawn = []
  details.live = 0
  details.frame = null
  Object.assign(document, { activeElement: null })
  setCurrentClusterRef('')
  vi.unstubAllGlobals()
})

describe('the Dock', () => {
  it('keeps one socket through minimize, another cluster and back, and closes it with the window', async () => {
    await start()
    await open('a', shell('p'))
    await vi.waitFor(() => expect(Socket.all).toHaveLength(1))
    await click(labelled('Minimize'))
    expect(windows()[0].getAttribute('hidden')).not.toBeNull()
    await click(tabs()[0])
    selected = 'b'
    draw()
    expect(windows()[0].getAttribute('hidden')).not.toBeNull()
    await click(tabs()[0])
    expect(asked).toEqual(['Switch cluster?'])
    expect(selected).toBe('a')
    expect(windows()[0].getAttribute('hidden')).toBeNull()
    expect(Socket.all).toHaveLength(1)
    expect(Socket.all[0].closed).toBe(false)
    await click(labelled('Close Exec p / c (/bin/sh)'))
    expect(Socket.all[0].closed).toBe(true)
    expect(byTestId(container, 'dock')).toBeUndefined()
  })

  it('opens no socket for an empty cluster, one that moved on, or a fourth terminal', async () => {
    await start()
    await open('', shell('p'))
    await open('b', shell('p'))
    expect(Socket.all).toHaveLength(0)
    expect(failed).toContain('The cluster was changed.')
    for (const pod of ['p', 'q', 'r', 's']) await open('a', shell(pod))
    await vi.waitFor(() => expect(Socket.all).toHaveLength(3))
    expect(tabs()).toHaveLength(3)
    // a refusal stays until closed, so a close and the next open take it away
    cleared.length = 0
    await click(labelled('Close Exec p / c (/bin/sh)'))
    expect(cleared).toEqual(['dock'])
    cleared.length = 0
    await open('a', shell('s'))
    expect(tabs()).toHaveLength(3)
    expect(cleared).toEqual(['dock'])
  })

  it('closes the drawer it opened from, unless asked to keep it', async () => {
    await start()
    drawer.target = {}
    await act(async () => { api.openTerminal('a', shell('p'), { keepDrawer: true }) })
    expect(drawer.closed).toBe(0)
    await act(async () => { api.openTerminal('a', shell('q')) })
    expect(drawer.closed).toBe(1)
  })

  it.each(['a lost cluster', 'another person', 'a session reset'])('closes the window on %s', async (why) => {
    await start()
    await open('a', shell('p'))
    await vi.waitFor(() => expect(Socket.all).toHaveLength(1))
    if (why === 'a lost cluster') list.data = [{ id: 'b', display_name: 'B' }]
    if (why === 'another person') person = 'u2'
    if (why === 'a session reset') act(() => session.resets.forEach((r) => r()))
    draw()
    expect(tabs()).toHaveLength(0)
    expect(Socket.all[0].closed).toBe(true)
    expect(session.resets).toHaveLength(1)
    // a cluster that left the list is still called by its name
    if (why === 'a lost cluster') expect(failed).toContain('You no longer have access to A. Its windows were closed.')
  })

  it('keeps the other windows and the Taskbar when one throws while drawing, and Close there closes it alone', async () => {
    await start()
    await open('a', shell('p'))
    await vi.waitFor(() => expect(Socket.all).toHaveLength(1))
    drawer.target = {}
    await open('a', { mode: 'debug', namespace: 'ns', pod: 'q', target: 'c', image: 'i' })
    await vi.waitFor(() => expect(byTestId(windows()[1], 'screen-boundary-dock')).toBeDefined())
    expect(tabs()).toHaveLength(2)
    expect(Socket.all[0].closed).toBe(false)
    drawer.closed = 0
    // a debug window has no Retry, and its button says Disconnected
    expect(walk(windows()[1]).some((n) => n.nodeName === 'BUTTON' && n.textContent === 'Retry')).toBe(false)
    expect(tabs()[1].textContent).toContain('Disconnected')
    expect(tabs()[0].textContent).not.toContain('Disconnected')
    await click(walk(windows()[1]).find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Close')!)
    expect(windows()).toHaveLength(1)
    expect(tabs()).toHaveLength(1)
    expect(Socket.all[0].closed).toBe(false)
    expect(drawer.closed).toBe(0)
  })

  it('says Disconnected for a window that threw, until Retry draws it again', async () => {
    await start()
    nodeShell.broken = true
    await open('a', { mode: 'node', node: 'n', namespace: 'ns', image: 'i' })
    await vi.waitFor(() => expect(byTestId(windows()[0], 'screen-boundary-dock')).toBeDefined())
    expect(tabs()[0].textContent).toContain('Disconnected')
    nodeShell.broken = false
    await click(walk(windows()[0]).find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Retry')!)
    expect(byTestId(windows()[0], 'screen-boundary-dock')).toBeUndefined()
    expect(tabs()[0].textContent).not.toContain('Disconnected')
  })

  it('folds the window shown when its Taskbar button is pressed again, and keeps the focus on the button', async () => {
    await start()
    await open('a', shell('p'))
    await click(tabs()[0])
    expect(windows()[0].getAttribute('hidden')).not.toBeNull()
    expect(tabs()[0].getAttribute('aria-expanded')).toBe('false')
    expect(focus.on).toBe(tabs()[0])
    focus.on = null
    await click(tabs()[0])
    expect(windows()[0].getAttribute('hidden')).toBeNull()
    expect(focus.on).toBe(tabs()[0])
  })

  it('moves the focus to the Taskbar button on Minimize, on a close to the next button, and on the only one to the page', async () => {
    await start()
    await open('a', shell('p'))
    await open('a', shell('q'))
    await click(labelled('Minimize'))
    expect(focus.on).toBe(tabs()[0])
    const second = tabs()[1]
    await click(labelled('Close Exec p / c (/bin/sh)'))
    expect(focus.on).toBe(second)
    await click(labelled('Close Exec q / c (/bin/sh)'))
    expect(focus.on).toBe(page)
  })

  it('moves the focus to the button before when the last of the Taskbar is closed', async () => {
    await start()
    await open('a', shell('p'))
    await open('a', shell('q'))
    const first = tabs()[0]
    await click(labelled('Close Exec q / c (/bin/sh)'))
    expect(focus.on).toBe(first)
  })

  it('moves no focus for another cluster or a window the console closes', async () => {
    await start()
    await open('a', shell('p'))
    focus.on = null
    selected = 'b'
    draw()
    expect(focus.on).toBeNull()
    list.data = [{ id: 'b', display_name: 'B' }]
    draw()
    expect(tabs()).toHaveLength(0)
    expect(focus.on).toBeNull()
  })

  it('opens and reconnects a shell on the cluster it was opened on, whichever is on screen', async () => {
    await start()
    await open('a', shell('p'))
    await vi.waitFor(() => expect(Socket.all).toHaveLength(1))
    selected = 'b'
    draw()
    await act(async () => { Socket.all[0].onclose!({ code: 1001, reason: 'server_shutdown' }) })
    await click(walk(windows()[0]).find((n) => n.nodeName === 'BUTTON' && n.textContent.includes('Reconnect'))!)
    await vi.waitFor(() => expect(Socket.all).toHaveLength(2))
    expect(Socket.all.map((s) => new URL(s.url).searchParams.get('cluster'))).toEqual(['a', 'a'])
  })

  it('changes nothing when the switch of cluster is cancelled', async () => {
    await start()
    await open('a', shell('p'))
    selected = 'b'
    draw()
    answer = async () => false
    await click(tabs()[0])
    expect(asked).toEqual(['Switch cluster?'])
    expect(selected).toBe('b')
    expect(windows()[0].getAttribute('hidden')).not.toBeNull()
  })

  it('takes the switch question back when its window is closed and another stays', async () => {
    await start()
    await open('a', shell('p'))
    await open('a', shell('q'))
    selected = 'b'
    draw()
    let signal: AbortSignal | undefined
    answer = (o) => {
      signal = o.signal
      return new Promise<boolean>(() => {})
    }
    await click(tabs()[0])
    expect(signal!.aborted).toBe(false)
    await click(labelled('Close Exec p / c (/bin/sh)'))
    expect(tabs()).toHaveLength(1)
    expect(signal!.aborted).toBe(true)
    // the last window takes the Dock with it, and the question too
    await click(tabs()[0])
    expect(signal!.aborted).toBe(false)
    await click(labelled('Close Exec q / c (/bin/sh)'))
    expect(byTestId(container, 'dock')).toBeUndefined()
    expect(signal!.aborted).toBe(true)
  })

  it('takes the focus to a window asked for again, or says it opened behind a modal', async () => {
    await start()
    await open('a', shell('p'))
    await click(labelled('Minimize'))
    focus.on = null
    await open('a', shell('p'))
    expect(windows()).toHaveLength(1)
    expect(focus.on).toBe(windows()[0])
    modal.open = true
    focus.on = null
    await open('a', shell('p'))
    expect(focus.on).toBeNull()
    expect(said).toContain('Opened in Dock. Close this window to see it.')
  })

  it.each([['nothing', null, 1], ['something else on the page', page, 0]])('takes the focus as the shell connects only from %s', async (_name, at, times) => {
    await start()
    await open('a', shell('p'))
    await vi.waitFor(() => expect(Socket.all).toHaveLength(1))
    term.focused = 0
    Object.assign(document, { activeElement: at })
    await act(async () => { Socket.all[0].onmessage!({ data: 'x' }) })
    expect(term.focused).toBe(times)
  })

  it('refuses to open in the kiosk view before any socket is made, and keeps a window already open', async () => {
    await start()
    await open('a', shell('p'))
    await vi.waitFor(() => expect(Socket.all).toHaveLength(1))
    kiosk = true
    draw()
    let done: boolean | undefined
    await act(async () => { done = api.openTerminal('a', shell('q')) })
    expect(done).toBe(false)
    expect(Socket.all).toHaveLength(1)
    expect(Socket.all[0].closed).toBe(false)
    expect(windows()).toHaveLength(1)
    expect(failed).toContain('The kiosk view shows no terminal, so nothing was opened.')
    // the refusal goes with the view it was said in, and with the Dock's owner
    cleared.length = 0
    kiosk = false
    draw()
    expect(cleared).toEqual(['dock'])
    cleared.length = 0
    act(() => root!.unmount())
    root = null
    expect(cleared).toEqual(['dock'])
  })

  it('draws a log window only while it is shown, on its own cluster, with the same kept lines', async () => {
    await start()
    const settings = { mode: 'follow' as const, previous: false, lines: 100, since: 0, level: 'all' as const, find: '', stamps: true, wrap: true, json: false, chosen: [], again: 0 }
    await act(async () => { api.openLogs('a', { namespace: 'ns', pod: 'p', container: 'c' }, settings) })
    await act(async () => { await import('./DockBody') })
    await vi.waitFor(() => expect(logs.live).toBe(1))
    await click(labelled('Minimize'))
    expect(logs.live).toBe(0)
    await click(tabs()[0])
    expect(logs.live).toBe(1)
    selected = 'b'
    draw()
    expect(logs.live).toBe(0)
    await click(tabs()[0])
    expect(logs.live).toBe(1)
    expect(logs.drawn.map((d) => d.clusterId)).toEqual(['a', 'a', 'a'])
    expect(new Set(logs.drawn.map((d) => d.keep)).size).toBe(1)
    kiosk = true
    draw()
    expect(logs.live).toBe(0)
    let done: boolean | undefined
    await act(async () => { done = api.openLogs('a', { namespace: 'ns', pod: 'q', container: 'c' }, settings) })
    expect(done).toBe(false)
    expect(failed).toContain('The kiosk view shows no Dock, so nothing was opened.')
    kiosk = false
    draw()
    await click(labelled('Close Logs p / c'))
    expect(logs.live).toBe(0)
    expect(byTestId(container, 'dock')).toBeUndefined()
  })

  it('keeps the windows while the cluster list cannot be read', async () => {
    await start()
    await open('a', shell('p'))
    list.data = undefined
    draw()
    expect(tabs()).toHaveLength(1)
  })
})

describe('a detail window', () => {
  const pod = { kind: 'Pod', namespace: 'ns', name: 'p', param: 'Pod/ns/p', api: '' }
  const edit = { text: 'a: 2', opened: 'a: 1' }
  const pin = async (draft: typeof edit | null = null, tab = 'info') => {
    await act(async () => { api.openDetail('a', pod, tab, draft) })
    await act(async () => { await import('./DockBody') })
    await act(async () => { await new Promise((done) => setTimeout(done, 0)) })
  }
  // the listener the browser is asked through
  const unload = () => {
    const added = vi.spyOn(window, 'addEventListener')
    return () => {
      const handler = added.mock.calls.filter(([name]) => name === 'beforeunload').at(-1)![1] as (e: { preventDefault: () => void }) => void
      let held = false
      handler({ preventDefault: () => { held = true } })
      return held
    }
  }

  it('is drawn only while shown, on its own cluster, for the object it was pinned from', async () => {
    await start()
    await pin()
    await vi.waitFor(() => expect(details.live).toBe(1))
    expect(details.target).toEqual({ kind: 'Pod', namespace: 'ns', name: 'p' })
    expect(details.frame!.cluster).toBe('a')
    expect(tabs()[0].textContent).toBe('Pod p')
    await click(labelled('Minimize'))
    expect(details.live).toBe(0)
    await click(tabs()[0])
    expect(details.live).toBe(1)
    selected = 'b'
    draw()
    expect(details.live).toBe(0)
    await click(tabs()[0])
    expect(details.live).toBe(1)
    await act(async () => { details.close!() })
    expect(details.live).toBe(0)
    expect(byTestId(container, 'dock')).toBeUndefined()
    expect(asked).toEqual(['Switch cluster?'])
  })

  it('keeps what is edited through Minimize and another cluster, says so, and writes none of it to storage', async () => {
    const set = vi.fn()
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: set, removeItem: () => {} })
    const held = unload()
    await start()
    await pin(edit)
    await vi.waitFor(() => expect(details.live).toBe(1))
    expect(details.frame!.tab).toBe('yaml')
    expect(details.frame!.draft()).toEqual(edit)
    expect(tabs()[0].textContent).toContain('Unsaved YAML')
    expect(held()).toBe(true)
    await click(labelled('Minimize'))
    selected = 'b'
    draw()
    expect(tabs()[0].textContent).toContain('Unsaved YAML')
    await click(tabs()[0])
    expect(details.frame!.draft()).toEqual(edit)
    await act(async () => { details.frame!.setDraft(null) })
    expect(tabs()[0].textContent).not.toContain('Unsaved YAML')
    expect(held()).toBe(false)
    expect(set).not.toHaveBeenCalled()
  })

  it('asks before the Taskbar closes a window with an edit, and keeps it on Cancel', async () => {
    await start()
    await pin(edit)
    answer = async () => false
    await click(labelled('Close Pod p'))
    expect(asked).toEqual(['Unsaved YAML'])
    expect(tabs()).toHaveLength(1)
    answer = yes
    await click(labelled('Close Pod p'))
    expect(tabs()).toHaveLength(0)
  })

  it('closes the drawer it was pinned from, and tells a sign-out that an edit is unsaved', async () => {
    drawer.target = { kind: 'Pod' }
    await start()
    const closed = drawer.closed
    const unsaved = () => [...session.holders].some((any) => any())
    await pin(null, 'yaml')
    expect(drawer.closed).toBe(closed + 1)
    expect(unsaved()).toBe(false)
    await act(async () => { details.frame!.setDraft({ text: 'a: 2', opened: 'a: 1' }) })
    expect(unsaved()).toBe(true)
    drawer.target = null
  })

  it('empties every draft as the session ends, and asks nothing', async () => {
    const held = unload()
    await start()
    await pin(edit)
    act(() => session.resets.forEach((r) => r()))
    draw()
    expect(tabs()).toHaveLength(0)
    expect(held()).toBe(false)
    expect(asked).toEqual([])
  })

  it('brings a pinned object forward, takes a new edit into a window with none, and drops neither of two', async () => {
    await start()
    await pin()
    await pin(null, 'yaml')
    expect(tabs()).toHaveLength(1)
    await pin(edit)
    expect(tabs()).toHaveLength(1)
    expect(details.frame!.draft()).toEqual(edit)
    drawer.target = {}
    let done: boolean | undefined
    await act(async () => { done = api.openDetail('a', pod, 'yaml', { text: 'a: 3', opened: 'a: 1' }) })
    expect(done).toBe(false)
    expect(drawer.closed).toBe(0)
    expect(failed.at(-1)).toContain('already in the Dock with unsaved YAML')
    expect(details.frame!.draft()).toEqual(edit)
  })

  it('opens nothing in the kiosk view', async () => {
    await start()
    kiosk = true
    draw()
    await pin()
    expect(tabs()).toHaveLength(0)
    expect(failed).toContain('The kiosk view shows no Dock, so nothing was opened.')
  })
})

describe('the Split, Maximize and the sizes', () => {
  const screen = (width: number) => Object.assign(window, { innerWidth: width, innerHeight: 900 })
  const resize = (width: number) => {
    screen(width)
    act(() => resizes.forEach((r) => r()))
  }
  const resizes: (() => void)[] = []
  const places = () => windows().map((w) => (w.getAttribute('hidden') === null ? w.getAttribute('data-dock-place') : null))
  const separators = () => walk(container).filter((n) => n.getAttribute('role') === 'separator')
  const wide = async () => {
    resizes.length = 0
    screen(1600)
    vi.spyOn(window, 'addEventListener').mockImplementation(((name: string, listener: () => void) => {
      if (name === 'resize') resizes.push(listener)
      if (name === 'keydown') keys.push(listener as unknown as (e: object) => void)
      if (name === 'pointerdown') presses.push(listener as unknown as (e: object) => void)
    }) as typeof window.addEventListener)
    await start()
  }
  const keys: ((e: object) => void)[] = []
  const presses: ((e: object) => void)[] = []
  // the page's box and the sidebar, which a maximized window covers; `under` is what was inert as the page took the focus
  const covered = () => {
    const room = new FakeNode(1, 'DIV', null)
    const sidebar = new FakeNode(1, 'ASIDE', null)
    const under: boolean[] = []
    Object.assign(document, {
      querySelector: (selector: string) => (selector === 'main' ? page : selector === '.dock-room' ? room : null),
      getElementById: (id: string) => (id === 'app-sidebar' ? sidebar : null),
    })
    Object.assign(page, { focus: () => { under.push(room.getAttribute('inert') !== null); focus.on = page } })
    return { room, sidebar, under, inert: () => [room, sidebar].map((box) => box.getAttribute('inert') !== null) }
  }
  const logSettings = { mode: 'follow' as const, previous: false, lines: 100, since: 0, level: 'all' as const, find: '', stamps: true, wrap: true, json: false, chosen: [], again: 0 }
  const openLog = async (pod: string) => {
    await act(async () => { api.openLogs('a', { namespace: 'ns', pod, container: 'c' }, logSettings) })
    await act(async () => { await import('./DockBody') })
    await act(async () => { await new Promise((done) => setTimeout(done, 0)) })
  }
  const press = (i: number, label: string) => click(walk(windows()[i]).find((n) => n.nodeName === 'BUTTON' && n.getAttribute('aria-label') === label)!)
  afterEach(() => {
    keys.length = 0
    presses.length = 0
    Object.assign(window, { innerWidth: undefined, innerHeight: undefined, localStorage: undefined })
    Object.assign(document, { querySelector: (selector: string) => (selector === 'main' ? page : null), getElementById: undefined })
    delete (page as unknown as { focus?: unknown }).focus
    forgetNarrowQueryForTests()
  })

  it('keeps one socket to a shell through Split, Maximize, a narrow screen and back', async () => {
    await wide()
    await open('a', shell('p'))
    await open('a', shell('q'))
    await vi.waitFor(() => expect(Socket.all).toHaveLength(2))
    await press(0, 'Maximize')
    expect(places()).toEqual(['maximized', null])
    await press(0, 'Restore size')
    // the window last brought forward is the Dock's one
    await click(tabs()[1])
    if (windows()[1].getAttribute('hidden') !== null) await click(tabs()[1])
    await press(1, 'Move to Split')
    expect(places()).toEqual(['dock', 'split'])
    expect(separators()).toHaveLength(2)
    resize(900)
    expect(places().filter(Boolean)).toEqual(['dock'])
    expect(separators()).toHaveLength(1)
    resize(1600)
    expect(places()).toEqual(['dock', 'split'])
    expect(Socket.all).toHaveLength(2)
    expect(Socket.all.map((x) => x.closed)).toEqual([false, false])
  })

  it('reads two windows at most, one when maximized or on a narrow screen', async () => {
    await wide()
    for (const pod of ['p', 'q', 'r']) await openLog(pod)
    expect(logs.live).toBe(1)
    await press(2, 'Move to Split')
    expect(places()).toEqual([null, 'dock', 'split'])
    expect(logs.live).toBe(2)
    await press(1, 'Maximize')
    expect(logs.live).toBe(1)
    await press(1, 'Restore size')
    expect(logs.live).toBe(2)
    resize(900)
    expect(logs.live).toBe(1)
  })

  it('has no Split on a narrow screen: the button is off and does nothing', async () => {
    await wide()
    resize(900)
    await open('a', shell('p'))
    const move = walk(windows()[0]).find((n) => n.getAttribute('aria-label') === 'Move to Split')!
    expect(move.getAttribute('aria-disabled')).toBe('true')
    expect(move.getAttribute('title')).toBe('The screen is too narrow for the Split')
    await click(move)
    // nothing moved it either: a wider screen still draws it in the Dock
    resize(1600)
    expect(places()).toEqual(['dock'])
  })

  it('draws each arrow key step at once and keeps the size as the key is let go', async () => {
    const set = vi.fn()
    Object.assign(window, { localStorage: { getItem: () => null, setItem: set } })
    await wide()
    await open('a', shell('p'))
    const box = byTestId(container, 'dock')!
    Object.assign(box.style, { setProperty: (name: string, value: string) => { box.style[name] = value } })
    const line = () => separators()[0]
    expect(line().getAttribute('aria-valuenow')).toBe('320')
    await act(async () => { for (let i = 0; i < 2; i++) propsOf(line()).onKeyDown({ key: 'ArrowUp', preventDefault() {}, currentTarget: line() }) })
    expect(box.style['--dock-h']).toBe('352px')
    expect(set).not.toHaveBeenCalled()
    await act(async () => { propsOf(line()).onKeyUp({ currentTarget: line() }) })
    expect(set).toHaveBeenCalledTimes(1)
    expect(JSON.parse(set.mock.calls[0][1]).dockHeight).toBe(352)
    await act(async () => { propsOf(line()).onKeyDown({ key: 'End', preventDefault() {}, currentTarget: line() }); propsOf(line()).onBlur({ currentTarget: line() }) })
    expect(line().getAttribute('aria-valuenow')).toBe('675')
    Object.assign(window, { localStorage: undefined })
  })

  it('draws one size to a frame while the line is dragged, and keeps the last on release', async () => {
    const frames: (() => void)[] = []
    vi.stubGlobal('requestAnimationFrame', (draw: () => void) => frames.push(draw))
    vi.stubGlobal('cancelAnimationFrame', () => {})
    const set = vi.fn()
    Object.assign(window, { localStorage: { getItem: () => null, setItem: set } })
    await wide()
    await open('a', shell('p'))
    await press(0, 'Move to Split')
    const box = byTestId(container, 'dock')!
    Object.assign(box.style, { setProperty: (name: string, value: string) => { box.style[name] = value } })
    const line = separators()[0]
    const event = (clientX: number) => ({ button: 0, clientX, clientY: 0, pointerId: 1, currentTarget: line, preventDefault() {} })
    await act(async () => {
      propsOf(line).onPointerDown(event(1000))
      for (const x of [990, 960, 940]) propsOf(line).onPointerMove(event(x))
    })
    expect(frames).toHaveLength(1)
    act(() => frames[0]())
    expect(box.style['--dock-split']).toBe('540px')
    expect(set).not.toHaveBeenCalled()
    await act(async () => { propsOf(line).onPointerUp(event(940)) })
    expect(JSON.parse(set.mock.calls[0][1]).splitWidth).toBe(540)
    expect(line.getAttribute('aria-valuenow')).toBe('540')
    Object.assign(window, { localStorage: undefined })
  })

  it('gives the focus to the Taskbar button of a window a narrower screen takes away', async () => {
    await wide()
    await open('a', shell('p'))
    await open('a', shell('q'))
    await press(1, 'Move to Split')
    const inSplit = walk(windows()[1]).find((n) => n.getAttribute('aria-label') === 'Maximize')!
    // the window on the left is brought forward last, and the focus is then in the other
    await click(tabs()[0])
    if (windows()[0].getAttribute('hidden') !== null) await click(tabs()[0])
    act(() => propsOf(byTestId(container, 'dock')!).onFocus({ target: inSplit }))
    Object.assign(document, { activeElement: null })
    focus.on = null
    resize(900)
    expect(windows()[1].getAttribute('hidden')).not.toBeNull()
    expect(focus.on).toBe(tabs()[1])
  })

  it('moves between the page, the Dock and the Split on Ctrl+backtick', async () => {
    await wide()
    await open('a', shell('p'))
    await open('a', shell('q'))
    await press(1, 'Move to Split')
    const key = () => ({ code: 'Backquote', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, isComposing: false, defaultPrevented: false, repeat: false, preventDefault() {}, stopPropagation() {} })
    const go = () => act(() => {
      keys.forEach((k) => k(key()))
      Object.assign(document, { activeElement: focus.on })
    })
    Object.assign(document, { activeElement: null })
    go()
    expect(focus.on).toBe(windows()[0])
    go()
    expect(focus.on).toBe(windows()[1])
    go()
    expect(focus.on).toBe(page)
  })

  it('keeps the sidebar, the menu there, to the hand on a narrow screen', async () => {
    const { inert } = covered()
    forgetNarrowQueryForTests()
    const list = window.matchMedia
    Object.assign(window, { matchMedia: (query: string) => ({ matches: query === NARROW_QUERY, addEventListener() {}, removeEventListener() {} }) })
    await wide()
    resize(390)
    await open('a', shell('p'))
    await press(0, 'Maximize')
    expect(inert()).toEqual([true, false])
    Object.assign(window, { matchMedia: list })
  })

  it('covers the page and the sidebar, and gives way to another page', async () => {
    const { inert } = covered()
    await wide()
    await open('a', shell('p'))
    await press(0, 'Maximize')
    expect(inert()).toEqual([true, true])
    draw()
    expect(places()).toEqual(['maximized'])
    path = '/nodes'
    draw()
    expect(places()).toEqual(['dock'])
    expect(inert()).toEqual([false, false])
  })

  it('lifts what covered the page before the focus goes there from the last window closed', async () => {
    const { under } = covered()
    await wide()
    await open('a', shell('p'))
    await press(0, 'Maximize')
    await click(labelled('Close Exec p / c (/bin/sh)'))
    expect(under).toEqual([false])
  })

  const dragged = async () => {
    const frames: (() => void)[] = []
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run))
    vi.stubGlobal('cancelAnimationFrame', () => {})
    await wide()
    await open('a', shell('p'))
    const box = byTestId(container, 'dock')!
    Object.assign(box.style, { setProperty: (name: string, value: string) => { box.style[name] = value } })
    const line = separators()[0]
    const event = (clientY: number, type = 'pointerup') => ({ type, button: 0, clientX: 0, clientY, pointerId: 1, currentTarget: line, preventDefault() {} })
    return { frames, box, line, event }
  }

  it('leaves no size behind when a window goes while its line is dragged', async () => {
    const { frames, box, line, event } = await dragged()
    await open('a', shell('q'))
    await act(async () => {
      propsOf(line).onPointerDown(event(600))
      propsOf(line).onPointerMove(event(320))
    })
    act(() => frames[0]())
    expect(box.style['--dock-h']).toBe('600px')
    await click(labelled('Close Exec q / c (/bin/sh)'))
    expect(box.style['--dock-h']).toBe('320px')
  })

  it('goes to the largest size on a press without a drag, and back on the next', async () => {
    const set = vi.fn()
    Object.assign(window, { localStorage: { getItem: () => null, setItem: set } })
    const { line, event } = await dragged()
    const press_ = async (end = 'pointerup') => {
      await act(async () => { propsOf(line).onPointerDown(event(600)) })
      await act(async () => {
        propsOf(line).onPointerMove(event(598))
        propsOf(line).onPointerUp(event(598, end))
      })
    }
    await press_('pointercancel')
    expect(set).not.toHaveBeenCalled()
    await press_()
    expect(line.getAttribute('aria-valuenow')).toBe('675')
    await press_()
    expect(line.getAttribute('aria-valuenow')).toBe('320')
    expect(set.mock.calls.map((c) => JSON.parse(c[1]).dockHeight)).toEqual([675, 320])
  })

  it('takes a drag across the line for neither a press nor a new size', async () => {
    const set = vi.fn()
    Object.assign(window, { localStorage: { getItem: () => null, setItem: set } })
    const { line, event } = await dragged()
    await act(async () => { propsOf(line).onPointerDown(event(600)) })
    await act(async () => {
      propsOf(line).onPointerMove({ ...event(600), clientX: 100 })
      propsOf(line).onPointerUp({ ...event(600), clientX: 100 })
    })
    expect(line.getAttribute('aria-valuenow')).toBe('320')
    expect(set).not.toHaveBeenCalled()
  })

  it('takes no focus back after a press outside the Dock', async () => {
    await wide()
    await open('a', shell('p'))
    await open('a', shell('q'))
    await press(1, 'Move to Split')
    const inSplit = walk(windows()[1]).find((n) => n.getAttribute('aria-label') === 'Maximize')!
    act(() => propsOf(byTestId(container, 'dock')!).onFocus({ target: inSplit }))
    act(() => presses.forEach((p) => p({ target: page })))
    Object.assign(document, { activeElement: null })
    focus.on = null
    resize(900)
    expect(focus.on).toBeNull()
  })
})
