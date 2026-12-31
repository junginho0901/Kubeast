import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AppMembers } from '@/services/api'
import { bulkScope } from '@/pages/useBulkList'
import { READING_LIMIT_MS, STILL_READING, untilRead } from '@/services/appReading'
import { appOptions, appWord, lookup, MAX_NAMES_LENGTH, nameChunks, tallyRows, type Tr } from '@/utils/appFilter'

import { LIST_KINDS, listAddress, podsAddress } from './applicationRows'

const tr: Tr = (_key, fallback) => fallback
const made = '2026-12-29T00:00:00Z'
const seconds = Date.parse(made) / 1000
const members: AppMembers = {
  apps: [{ key: 'shop/a', name: 'a', namespace: 'shop', source: 'helm', count: 1 }, { key: 'shop/b', name: 'b', namespace: 'shop', source: 'helm', count: 2 }],
  rows: { shop: { web: [0, seconds], other: [1, seconds], lone: [-1, seconds], dark: [-2, seconds] } },
  none: 1, not_read: 1, read_at: made,
}
const row = (name: string, created_at = made) => ({ name, namespace: 'shop', created_at })

describe('the application filter', () => {
  const rows = ['web', 'other', 'lone', 'dark', 'new'].map((n) => row(n))

  it('keeps the rows of the choice and none whose application is not known (F10)', () => {
    const names = (app: string) => tallyRows(rows, app, members, new Map()).rows.map((r) => r.name)
    expect(names('shop/a')).toEqual(['web'])
    expect(names('(none)')).toEqual(['lone'])
    expect(names('(not read)')).toEqual(['dark'])
    expect(names('shop/gone')).toEqual([])
  })

  it('takes an object made at another time for another object (F19)', () => {
    expect(lookup(members, new Map(), row('web', '2026-12-29T01:00:00Z'))).toBeUndefined()
    expect(lookup(members, new Map(), row('web'))?.app).toBe('shop/a')
  })

  it('splits names so that no request is over 4,000 characters (F6)', () => {
    const names = Array.from({ length: 50 }, (_, i) => `ns/${'x'.repeat(100)}${i}`)
    const chunks = nameChunks(names)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.every((c) => c.join(',').length <= MAX_NAMES_LENGTH)).toBe(true)
    expect(chunks.flat()).toEqual(names)
  })

  it('counts the rows of each choice and keeps the unknown apart', () => {
    const tally = tallyRows(rows, 'shop/a', members, new Map())
    expect(Object.fromEntries(tally.counts)).toEqual({ 'shop/a': 1, 'shop/b': 1, '(none)': 1, '(not read)': 1 })
    expect(tally.unknown.map((r) => r.name)).toEqual(['new'])
  })

  it('leaves out a choice with no object unless it is the chosen one', () => {
    const empty = { apps: [{ ...members.apps[0], count: 0 }], none: 0, not_read: 0 }
    expect(appOptions(empty, tr)).toEqual([])
    expect(appOptions(empty, tr, '(none)').map((o) => [o.value, o.count])).toEqual([['(none)', 0]])
  })

  it('writes the name of an Argo CD key, not its installation', () => {
    expect(appWord('argocd/web/east', tr)).toBe('web')
    expect(appWord('argocd/web/', tr)).toBe('web')
    expect(appWord('shop/a%2Fb', tr)).toBe('a/b')
  })

  it('puts the applications with most objects first, then what has none and what was not read', () => {
    expect(appOptions(members, tr).map((o) => [o.label, o.count])).toEqual([['b', 2], ['a', 1], ['No application', 1], ['Not read', 1]])
  })

  it('starts a new bulk choice with another application (F9)', () => {
    expect(bulkScope('', [], null, 'shop/a')).not.toBe(bulkScope('', [], null, 'shop/b'))
    expect(bulkScope('', [], null, '')).toBe(bulkScope('', []))
  })

  it('writes no namespaces past 20 in the link to the Pods (F22)', () => {
    expect(podsAddress('shop/a', ['x', 'y'])).toBe('/workloads/pods?namespace=x%2Cy&app=shop%2Fa')
    expect(podsAddress('shop/a', Array.from({ length: 21 }, (_, i) => `n${i}`))).toBe('/workloads/pods?app=shop%2Fa')
  })

  it('leads to a kind\'s list with the filter, a cluster kind with no namespace and no list for other kinds (F22)', () => {
    expect(listAddress('PersistentVolumeClaim', 'shop/a', ['shop'])).toBe('/storage?tab=pvcs&namespace=shop&app=shop%2Fa')
    expect(listAddress('ClusterRole', 'shop/a', ['shop'])).toBe('/security/clusterroles?app=shop%2Fa')
    expect(listAddress('Rollout', 'shop/a', ['shop'])).toBeUndefined()
    const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')
    const contract = read('src/modules/console/contract.ts')
    const go = read('../services/k8s-service-go/internal/k8s/app_members.go')
    const server = [...go.matchAll(/^\t"\w+":\s+\{[^}]*kind: "(\w+)"(, cluster: true)?/gm)]
    // every kind the server filters has a list to lead to, and there is no other
    expect([...LIST_KINDS].sort()).toEqual(server.map((m) => m[1]).sort())
    for (const [, kind, cluster] of server) {
      const to = listAddress(kind, 'x', ['shop'])!
      expect(contract, kind).toContain(`path: '${to.slice(1).split('?')[0]}'`)
      expect(to.includes('namespace='), kind).toBe(!cluster)
    }
  })
})

describe('a 202', () => {
  afterEach(() => vi.useRealTimers())

  it('is asked again until an answer, the repeats told as such (F20)', async () => {
    vi.useFakeTimers()
    const asked: boolean[] = []
    const answers = [{ reading: true }, { reading: false }]
    const read = untilRead(async (again) => { asked.push(again); return answers[asked.length - 1] }, (a) => a.reading)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await read).toEqual({ reading: false })
    expect(asked).toEqual([false, true])
  })

  it('ends with a failure when it goes on, and stops when the screen is left', async () => {
    vi.useFakeTimers()
    const forever = untilRead(async () => true, (a) => a).catch((e) => e)
    await vi.advanceTimersByTimeAsync(READING_LIMIT_MS + 2_000)
    expect((await forever).response.data.code).toBe(STILL_READING)
    const leave = new AbortController()
    let asked = 0
    const left = untilRead(async () => { asked += 1; return true }, (a) => a, leave.signal).catch((e) => e.name)
    await vi.advanceTimersByTimeAsync(100)
    leave.abort()
    expect(await left).toBe('AbortError')
    expect(asked).toBe(1)
  })
})
