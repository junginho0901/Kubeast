import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import i18next from 'i18next'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// A window of one object writes to the cluster it opened on: the request names that cluster, and nothing is sent once
// another one is selected. The first two parts read the sources, so a write added later cannot go without it.

await vi.hoisted(async () => (await import('@/testing/fakeDom')).installFakeDom())

const screen = vi.hoisted(() => ({ cluster: 'a' }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: screen.cluster }) }))
vi.mock('@/services/auth', async (original) => ({ ...await original<typeof import('@/services/auth')>(), handleUnauthorized: () => {} }))

import { api } from '@/services/api'
import { client } from '@/services/api/client'
import { setCurrentClusterRef } from '@/services/clusterRef'
import { useWindowWrite } from './useWindowWrite'

const sources = (files: Record<string, unknown>) =>
  Object.entries(files as Record<string, string>).filter(([path]) => !path.includes('.test.'))

/** Every api method that writes, with the address it writes to and the parameters it takes. */
const writes = sources(import.meta.glob('../../services/api/*.ts', { query: '?raw', import: 'default', eager: true }))
  .flatMap(([file, source]) => {
    const methods = [...source.matchAll(/^ {2}(\w+): (?:async )?\((.*)\)(?::.*)? => [{(]?/gm)]
    return methods.flatMap((m, i) => {
      const body = source.slice(m.index, methods[i + 1]?.index).split(/\n {2}\},?\n/)[0]
      const sent = /client\.(?:post|put|patch|delete)(?:<[^(]*>)?\(\s*[`'](\/[^`']*)/.exec(body)
      return sent ? [{ file, name: m[1], url: sent[1], params: m[2].split(/,\s*/).filter(Boolean) }] : []
    })
  })
const clusterWrites = writes.filter((w) => w.url.startsWith('/cluster/') || w.url.startsWith('/helm/'))
const namesCluster = (w: (typeof writes)[number]) => w.params[w.params.length - 1] === 'cluster?: string'

// Writes to a target cluster that no window of one object sends: each is made by a page, which the cluster key remounts.
const NOT_FROM_A_WINDOW = [
  'createNamespace', 'createResourcesFromYaml', 'signoffHygiene',
  'diff', 'rollback', 'upgradeValues', 'test', 'uninstall',
]

const drawer = sources({
  ...import.meta.glob('./**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }),
  ...import.meta.glob('../ResourceDetailDrawer.tsx', { query: '?raw', import: 'default', eager: true }),
})

/** The arguments of the call whose "(" is at `open`, split at the top level. */
function argumentsAt(source: string, open: number): string[] {
  const args: string[] = []
  let depth = 0
  let from = open + 1
  for (let i = open; i < source.length; i++) {
    if ('([{'.includes(source[i])) depth++
    else if (')]}'.includes(source[i])) depth--
    else if (source[i] === ',' && depth === 1) {
      args.push(source.slice(from, i))
      from = i + 1
    }
    if (depth === 0) {
      args.push(source.slice(from, i))
      break
    }
  }
  return args.map((a) => a.trim()).filter(Boolean)
}

/** Whether the character at `at` stands inside the parentheses of a send(…) call. */
function insideSend(source: string, at: number): boolean {
  return [...source.matchAll(/\bsend(?:<[^(]*>)?\(/g)].some((m) => {
    const open = m.index + m[0].length - 1
    let depth = 0
    for (let i = open; i < source.length; i++) {
      if (source[i] === '(') depth++
      else if (source[i] === ')' && --depth === 0) return at > open && at < i
    }
    return false
  })
}

const writeNames = new Set(writes.map((w) => w.name))
const calls = drawer.flatMap(([file, source]) =>
  [...source.matchAll(/\b(?:\w*[aA]pi\.(\w+)|(?<!function )(removePod))\(/g)]
    .filter((m) => writeNames.has(m[1]) || m[2])
    .map((m) => ({ file, name: m[1] ?? m[2], args: argumentsAt(source, m.index + m[0].length - 1), sent: insideSend(source, m.index) })),
)

describe('the writes of a detail window', () => {
  it('name the window cluster, each one of them', () => {
    expect(calls.length).toBeGreaterThan(55)
    expect(calls.filter((c) => c.args[c.args.length - 1] !== 'cluster').map((c) => `${c.file}: ${c.name}`)).toEqual([])
  })

  it('are each made inside a send of useWindowWrite', () => {
    // removePod is how a pod is removed: its two calls take the cluster it is given, and its own callers are held here
    const own = calls.filter((c) => c.file !== './podRemoval.ts')
    expect(own.filter((c) => !c.sent).map((c) => `${c.file}: ${c.name}`)).toEqual([])
    const source = new Map(drawer)
    expect([...new Set(own.map((c) => c.file))].filter((f) => !source.get(f)!.includes('const send = useWindowWrite()'))).toEqual([])
  })

  it('go through the api, never the client or fetch by itself', () => {
    expect(drawer.filter(([, s]) => /\bclient\.(post|put|patch|delete|request)\b|\bfetch\(/.test(s)).map(([f]) => f)).toEqual([])
  })
})

describe('a write to a target cluster', () => {
  it('is found in the api sources', () => {
    expect(clusterWrites.length).toBeGreaterThan(65)
  })

  it('takes the cluster as its last argument, or is listed as sent by a page only', () => {
    expect(clusterWrites.filter((w) => !namesCluster(w) && !NOT_FROM_A_WINDOW.includes(w.name)).map((w) => w.name)).toEqual([])
    expect(calls.filter((c) => NOT_FROM_A_WINDOW.includes(c.name))).toEqual([])
  })

  const asSent = client.defaults.adapter
  const sent: Array<{ cluster?: string }> = []
  beforeEach(() => {
    sent.length = 0
    client.defaults.adapter = async (config) => {
      sent.push({ cluster: (config.params as { cluster?: string } | undefined)?.cluster })
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config }
    }
  })
  afterEach(() => {
    client.defaults.adapter = asSent
    setCurrentClusterRef('')
  })

  it('goes to the cluster it names, whatever the screen has selected', async () => {
    setCurrentClusterRef('b')
    const named = clusterWrites.filter(namesCluster)
    for (const w of named) {
      const write = (api as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[w.name]
      await write(...w.params.slice(0, -1).map(() => 'Deployment'), 'a')
      expect(sent.at(-1), w.name).toEqual({ cluster: 'a' })
    }
    expect(sent).toHaveLength(named.length)
  })
})

describe('useWindowWrite', () => {
  function windowOn(opened: string) {
    screen.cluster = opened
    setCurrentClusterRef(opened)
    let send!: ReturnType<typeof useWindowWrite>
    function Probe() {
      send = useWindowWrite()
      return null
    }
    const root = createRoot(document.createElement('div'))
    flushSync(() => root.render(createElement(Probe)))
    return { send, root, rerender: () => flushSync(() => root.render(createElement(Probe))), latest: () => send }
  }
  afterEach(() => setCurrentClusterRef(''))
  beforeAll(async () => { await i18next.init({ lng: 'en', resources: {} }) })

  it('sends with the cluster the window opened on', async () => {
    const write = vi.fn(async (cluster?: string) => cluster)
    const w = windowOn('a')
    await expect(w.send(write)).resolves.toBe('a')
    w.root.unmount()
  })

  it('sends nothing once another cluster is selected, also after the window renders again', async () => {
    const write = vi.fn(async () => {})
    const w = windowOn('a')
    screen.cluster = 'b'
    setCurrentClusterRef('b')
    w.rerender()
    await expect(w.latest()(write)).rejects.toThrow('The cluster was changed.')
    expect(write).not.toHaveBeenCalled()
    w.root.unmount()
  })

  it('sends nothing from a window opened with none selected once one is', async () => {
    const write = vi.fn(async () => {})
    const w = windowOn('')
    setCurrentClusterRef('b')
    await expect(w.send(write)).rejects.toThrow('The cluster was changed.')
    expect(write).not.toHaveBeenCalled()
    w.root.unmount()
  })

  it('names no cluster for a window opened with none selected', async () => {
    const write = vi.fn(async (cluster?: string) => cluster)
    const w = windowOn('')
    await expect(w.send(write)).resolves.toBeUndefined()
    expect(write).toHaveBeenCalledWith(undefined)
    w.root.unmount()
  })
})
