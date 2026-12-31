import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import i18next from 'i18next'
import { describe, expect, it } from 'vitest'

import ko from '@/i18n/locales/ko.json'

import type { AppObject, AppRow, ApplicationList } from '@/services/api'
import {
  APP_STATES, appAddress, dashWord, graphAddress, groupObjects, nothingRead, refreshEvery, rowLabels, sortRows, sourceText,
  reasonWords, statusHelp, unreadFor, STATUS_KINDS, type Tr,
} from './applicationRows'
import { stateCounts } from '@/pages/workloads/stateCards'

const tr: Tr = (_key, fallback, options) => fallback.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => String(options?.[name]))

const row = (key: string, more: Partial<AppRow> = {}): AppRow => ({
  key, name: key.split('/').pop()!, namespace: 'shop', source: 'helm', namespaces: ['shop'], status: 'healthy', stopped: [],
  workloads: { Deployment: 1 }, pods: { ready: 1, total: 1, error: 0, past_failed: 0 }, services: 0, ingresses: 0, pvcs: 0, ...more,
})

describe('applications rows', () => {
  it('names which one only where two of the answer share a name (D3)', () => {
    const rows = [row('shop/web'), row('pay/web', { namespace: 'pay' }), row('shop/api'),
      row('argocd/db/one', { name: 'db', source: 'argocd', installation: 'one' }), row('argocd/db/two', { name: 'db', source: 'argocd', installation: 'two' })]
    expect(rowLabels(rows)).toEqual({ 'shop/web': 'web (shop)', 'pay/web': 'web (pay)', 'shop/api': 'api', 'argocd/db/one': 'db (one)', 'argocd/db/two': 'db (two)' })
    expect(rowLabels([rows[0], rows[2]])).toEqual({ 'shop/web': 'web', 'shop/api': 'api' })
  })

  it('reads again by itself up to 2,000 objects only (D4)', () => {
    const list = (objects_read: number) => ({ objects_read }) as ApplicationList
    expect(refreshEvery(list(2000))).toBe(60_000)
    expect(refreshEvery(list(2001))).toBe(false)
    expect(refreshEvery(undefined)).toBe(false)
  })

  it('puts problems first, then not known, stopped, nothing, healthy, a failing pod first among equals (D7)', () => {
    const stopped = [{ kind: 'Deployment', namespace: 'shop', name: 'a', why: 'scaled_to_zero' as const }]
    const rows = [
      row('shop/fine'), row('shop/sick-pod', { pods: { ready: 0, total: 1, error: 1, past_failed: 0 } }),
      row('shop/nothing', { status: 'none' }), row('shop/stopped', { status: 'none', stopped }), row('shop/unknown', { status: 'unknown' }),
      row('shop/warn', { status: 'warning' }), row('shop/bad', { status: 'error' }),
    ]
    expect(sortRows(rows, rowLabels(rows), null, 'asc').map((r) => r.name)).toEqual(['bad', 'warn', 'unknown', 'stopped', 'nothing', 'sick-pod', 'fine'])
    expect(stateCounts(rows, APP_STATES)).toEqual({ error: 1, warning: 1, healthy: 2, nostatus: 3 })
  })

  it('says which of the three a "–" is (D7)', () => {
    const unknown = statusHelp({ status: 'unknown', stopped: [] }, [{ kind: 'StatefulSet', namespaces: ['jobs'] }], tr)
    const stopped = statusHelp({ status: 'none', stopped: [{ kind: 'Deployment', namespace: 'shop', name: 'web', why: 'scaled_to_zero' }] }, [], tr)
    const nothing = statusHelp({ status: 'none', stopped: [] }, [], tr)
    expect(unknown).toEqual(['Status not known: StatefulSet was not read in jobs.'])
    expect(stopped).toEqual(['Stopped.', 'Deployment web is scaled to 0.'])
    expect(nothing).toEqual(['Nothing here has a status.'])
  })

  it('words the two results a CronJob did not keep', () => {
    const help = (status: string) => statusHelp({ status: 'unknown', reason: { kind: 'CronJob', namespace: 'shop', name: 'backup', status } }, [], tr)
    expect(help('LastRunResultNotKept')).toEqual(['Status not known: The result of the last run of CronJob backup may not have been kept.'])
    expect(help('PreviousRunResultNotKept')).toEqual(['Status not known: The result of the run of CronJob backup before this one may not have been kept.'])
  })

  it('names the object whose owner was not read', () => {
    const reason = { kind: 'Job', namespace: 'shop', name: 'backup-1', status: 'CronJob was not read' }
    expect(statusHelp({ status: 'unknown', reason }, [], tr)).toEqual(['Status not known: The CronJob that owns Job backup-1 was not read.'])
    expect(reasonWords('CrashLoopBackOff', tr)).toBe('CrashLoopBackOff')
  })

  // every word the server makes up for a status has words of its own; Progressing and Unavailable read as list words
  it('has words for each of the server\'s own status words', () => {
    const go = readFileSync(resolve(process.cwd(), '../services/k8s-service-go/internal/k8s/applications_status.go'), 'utf8')
    const said = [...go.matchAll(/^\s*app(\w+)\s*=\s*"([^"]*(?:[A-Z]| )[^"]*)"/gm)].map((m) => ({ name: m[1], word: m[2] }))
    expect(said.length).toBeGreaterThanOrEqual(8)
    const asIs = ['Progressing', 'Unavailable']
    for (const { name, word } of said.filter((s) => !asIs.includes(s.word))) {
      const full = name === 'NotReadSuffix' ? `CronJob${word}` : word
      // an identity translator returns the English words, which differ from the server's
      expect(reasonWords(full, (key) => key), full).toContain('applications.reason.')
    }
  })

  // the screen keeps these kinds' notices in sight: the server's own, and ReplicaSet, which tells a Pod's owner
  it('takes the kinds a status is told from as the server does', () => {
    const go = readFileSync(resolve(process.cwd(), '../services/k8s-service-go/internal/k8s/applications_status.go'), 'utf8')
    const cases = /func appDecidesStatus[\s\S]*?case ([^:]+):/.exec(go)![1]
    const server = [...cases.matchAll(/"(\w+)"/g)].map((m) => m[1])
    expect([...STATUS_KINDS].sort()).toEqual([...server, 'ReplicaSet'].sort())
  })

  it('writes no namespaces in a link past 20 (D8)', () => {
    const many = Array.from({ length: 21 }, (_, i) => `ns${i}`)
    expect(graphAddress(many)).toBe('/cluster/resource-graph?group=app')
    expect(graphAddress(['a', 'b'])).toBe('/cluster/resource-graph?namespace=a%2Cb&group=app')
    expect(appAddress('shop/web', many)).toBe('/applications/view?app=shop%2Fweb')
  })

  it('has no count where a kind was refused in every namespace of the application', () => {
    // one namespace chosen, refused there
    expect(unreadFor([{ kind: 'Service', namespaces: ['jobs'] }], 'Service', ['jobs'])).toBe(true)
    // two granted, one refused: the application that is only there has none, one that is also elsewhere has its count
    expect(unreadFor([{ kind: 'Service', namespaces: ['jobs'] }], 'Service', ['shop'])).toBe(false)
    expect(unreadFor([{ kind: 'Service', namespaces: ['jobs'] }], 'Service', ['shop', 'jobs'])).toBe(false)
    expect(unreadFor([{ kind: 'Service' }], 'Service', ['shop'])).toBe(true)
  })

  it('says nothing was read where an empty answer read no kind that decides a status', () => {
    const kinds = ['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob', 'Job', 'Pod'].map((kind) => ({ kind, namespaces: ['shop'] }))
    const list = (kinds_not_read: { kind: string; namespaces?: string[] }[]) => ({ applications: [], kinds_not_read }) as unknown as ApplicationList
    expect(nothingRead(list(kinds), ['shop'])).toBe(true)
    expect(nothingRead(list(kinds.slice(1)), ['shop'])).toBe(false)
    // another chosen namespace was read
    expect(nothingRead(list(kinds), ['shop', 'empty'])).toBe(false)
    // nothing chosen: refused in some namespaces cannot be told to be refused in all; refused everywhere can
    expect(nothingRead(list(kinds), [])).toBe(false)
    expect(nothingRead(list(kinds.map((k) => ({ kind: k.kind }))), [])).toBe(true)
  })

  it('tells apart stopped objects of one name in two namespaces', () => {
    const stopped = ['shop', 'shop-jobs'].map((namespace) => ({ kind: 'Deployment', namespace, name: 'web', why: 'scaled_to_zero' as const }))
    expect(statusHelp({ status: 'none', stopped, namespaces: ['shop', 'shop-jobs'] }, [], tr).slice(1)).toEqual(['Deployment shop/web is scaled to 0.', 'Deployment shop-jobs/web is scaled to 0.'])
  })

  it('puts a word beside a "–" for not known and stopped, and names the source by the answer alone', () => {
    expect([dashWord({ status: 'unknown' }, tr), dashWord({ status: 'none', stopped: [{ kind: 'Job', namespace: 'a', name: 'b' }] }, tr), dashWord({ status: 'none', stopped: [] }, tr)]).toEqual(['Not known', 'Stopped', ''])
    expect(sourceText({ source: 'argocd', installation: 'one' }, tr)).toBe('Argo CD (one)')
    expect(sourceText({ source: 'helm', namespace: 'shop' }, tr)).toBe('Helm, release namespace shop')
  })

  it('words the reasons in Korean', async () => {
    const i18n = i18next.createInstance()
    await i18n.init({ lng: 'ko', resources: { ko: { translation: ko } }, interpolation: { escapeValue: false } })
    const kr: Tr = (key, fallback, options) => i18n.t(key, { defaultValue: fallback, ...options }) as string
    const reason = { kind: 'CronJob', namespace: 'shop', name: 'backup', status: 'LastRunNotSucceeded' }
    expect(statusHelp({ status: 'error', reason }, [], kr)).toEqual(['CronJob backup: 마지막 실행이 성공하지 않았습니다.'])
    expect(statusHelp({ status: 'unknown' }, [{ kind: 'ReplicaSet', namespaces: ['shop'] }], kr)).toEqual(['상태를 알 수 없음: shop에서 ReplicaSet 종류를 읽지 못했습니다.'])
  })

  it('keeps the server\'s order in a kind it cut and sorts a whole one by name', () => {
    const o = (kind: string, name: string, state?: AppObject['state']) => ({ kind, namespace: 'shop', name, state })
    const [pods, configuration] = groupObjects([
      o('Pod', 'z-failing', 'error'), o('Pod', 'a-evicted', 'error'), o('Pod', 'z-waiting', 'warning'), o('Pod', 'b-evicted', 'error'),
      o('Secret', 'b'), o('Secret', 'a'),
    ], { Pod: 300, Secret: 2 })
    expect(pods.objects.map((x) => x.name)).toEqual(['z-failing', 'a-evicted', 'z-waiting', 'b-evicted'])
    expect(configuration.objects.map((x) => x.name)).toEqual(['a', 'b'])
  })

  it('puts each kind in one of the six groups', () => {
    const o = (kind: string) => ({ kind, name: 'x' })
    const groups = groupObjects(['Secret', 'Pod', 'PriorityClass', 'PersistentVolume', 'HTTPRoute', 'Rollout'].map(o))
    expect(groups.map((g) => [g.id, g.objects.map((x) => x.kind)])).toEqual([
      ['workloads', ['Rollout']], ['pods', ['Pod']], ['network', ['HTTPRoute']], ['configuration', ['Secret']], ['storage', ['PersistentVolume']], ['access', ['PriorityClass']],
    ])
  })
})
