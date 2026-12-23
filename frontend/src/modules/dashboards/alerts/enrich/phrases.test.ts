import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import en from '../../locales/en.json'
import ko from '../../locales/ko.json'
import { ENRICH_KINDS } from './kinds'
import { jobFact, nodeFact, podFact } from './facts'
import { actionKey, alertPhrases, containerOf, goneLine, meaningKey, stateLine, type StateFacts } from './phrases'

const catalog = (c: unknown, key: string): unknown => key.split('.').reduce<unknown>((o, p) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[p] : undefined), c)
const text = (c: unknown, key: string) => catalog(c, key) as string

const pod = (containers: unknown[]) => podFact({ name: 'api-1', node_name: 'n1', containers })
const crashing = { name: 'app', restart_count: 12, state: { waiting: { reason: 'CrashLoopBackOff' } }, last_state: { terminated: { exit_code: 1, reason: 'Error' } } }
const oomed = { name: 'app', restart_count: 3, state: { running: {} }, last_state: { terminated: { exit_code: 137, reason: 'OOMKilled' } }, resources: { limits: { memory: '256Mi' } } }
const pulling = { name: 'app', restart_count: 0, state: { waiting: { reason: 'ImagePullBackOff', message: 'x' } } }

const scenes: [string, StateFacts, string][] = [
  ['crash loop with a last end', { kind: 'crashLoop', pod: pod([crashing]), containerLabel: '' }, 'dashboards.alertEnrich.state.crashLoopExit'],
  ['crash loop with no last end', { kind: 'crashLoop', pod: pod([{ ...crashing, last_state: {} }]), containerLabel: '' }, 'dashboards.alertEnrich.state.crashLoop'],
  ['crash loop already running again', { kind: 'crashLoop', pod: pod([{ name: 'app', restart_count: 2, state: { running: {} } }]), containerLabel: 'app' }, 'dashboards.alertEnrich.state.crashLoopNow'],
  ['OOM with a limit', { kind: 'oom', pod: pod([oomed]), containerLabel: '' }, 'dashboards.alertEnrich.state.oomLimit'],
  ['OOM with no limit', { kind: 'oom', pod: pod([{ ...oomed, resources: {} }]), containerLabel: '' }, 'dashboards.alertEnrich.state.oom'],
  ['OOM that is not there now', { kind: 'oom', pod: pod([{ name: 'app', restart_count: 1, state: { running: {} } }]), containerLabel: '' }, 'dashboards.alertEnrich.state.oomNone'],
  ['image pull', { kind: 'imagePull', pod: pod([pulling]), containerLabel: '' }, 'dashboards.alertEnrich.state.imagePull'],
  ['image pull that is over', { kind: 'imagePull', pod: pod([{ name: 'app', state: { running: {} } }]), containerLabel: '' }, 'dashboards.alertEnrich.state.imagePullNone'],
  ['node not ready', { kind: 'notReady', node: nodeFact({ name: 'n1', status: 'NotReady', conditions: [{ type: 'Ready', status: 'False', reason: 'KubeletNotReady' }] }) }, 'dashboards.alertEnrich.state.nodeNotReady'],
  ['node ready again', { kind: 'notReady', node: nodeFact({ name: 'n1', status: 'Ready', conditions: [{ type: 'Ready', status: 'True' }] }) }, 'dashboards.alertEnrich.state.nodeReady'],
  ['Job failed with its condition', { kind: 'jobFailed', job: jobFact({ name: 'j', failed: 4, conditions: [{ type: 'Failed', status: 'True', reason: 'BackoffLimitExceeded' }] }) }, 'dashboards.alertEnrich.state.jobFailedWhy'],
  ['Job failed pods only', { kind: 'jobFailed', job: jobFact({ name: 'j', failed: 2, active: 0, succeeded: 0, backoff_limit: 6 }) }, 'dashboards.alertEnrich.state.jobFailed'],
  ['Job that is not failed', { kind: 'jobFailed', job: jobFact({ name: 'j', failed: 1, active: 1 }) }, 'dashboards.alertEnrich.state.jobNone'],
]

describe('the one line about an object\'s state', () => {
  it.each(scenes)('says %s with its own sentence', (_name, facts, key) => {
    expect(stateLine(facts).key).toBe(key)
  })

  it('carries the numbers and names of the sentence', () => {
    expect(stateLine(scenes[0][1]).params).toMatchObject({ pod: 'api-1', container: 'app', restarts: 12, code: 1, lastReason: 'Error' })
    expect(stateLine(scenes[3][1]).params).toMatchObject({ code: 137, restarts: 3, limit: '256Mi' })
    expect(stateLine(scenes[8][1]).params).toMatchObject({ node: 'n1', status: 'NotReady', type: 'Ready', value: 'False', reason: 'KubeletNotReady' })
  })

  it('picks the container the kind is about, the labeled one first', () => {
    const p = pod([{ name: 'a', state: { waiting: { reason: 'CrashLoopBackOff' } } }, { name: 'b', state: { waiting: { reason: 'CrashLoopBackOff' } } }])
    expect(containerOf('crashLoop', p, 'b')?.name).toBe('b')
    expect(containerOf('crashLoop', p, '')?.name).toBe('a')
    expect(containerOf('oom', p, '')).toBeNull()
  })

  it('says a pod, node or Job that is gone is gone', () => {
    expect(goneLine('pod', 'api-1')).toEqual({ key: 'dashboards.alertEnrich.state.gone.pod', params: { name: 'api-1' } })
  })
})

describe('the words of an alert', () => {
  const t = (lng: unknown) => (key: string, options?: Record<string, unknown>) =>
    text(lng, key).replace(/\{\{(\w+)\}\}/g, (_m, name: string) => String(options?.[name] ?? `{{${name}}}`))

  it('has a meaning and a first thing to do in both languages for each of the five kinds', () => {
    for (const kind of ENRICH_KINDS) {
      for (const lng of [en, ko]) {
        expect(typeof catalog(lng, meaningKey(kind)), `${kind} meaning`).toBe('string')
        expect(typeof catalog(lng, actionKey(kind)), `${kind} action`).toBe('string')
      }
    }
  })

  it('fills the state sentence with the object\'s numbers, in English and in Korean, with nothing left open', () => {
    for (const [name, facts] of scenes) {
      for (const lng of [en, ko]) {
        const phrases = alertPhrases(t(lng), facts.kind, stateLine(facts))
        expect(phrases.state, name).not.toBeNull()
        expect(phrases.state, name).not.toMatch(/\{\{/)
      }
    }
    expect(alertPhrases(t(en), 'oom', null).state).toBeNull()
  })

  it('names the same placeholders in English and Korean for every entry', () => {
    const walk = (o: unknown, path: string, out: [string, string][]) => {
      if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) walk(v, `${path}.${k}`, out)
      else out.push([path, String(o)])
    }
    const english: [string, string][] = []
    walk((en as { dashboards: { alertEnrich: unknown } }).dashboards.alertEnrich, 'dashboards.alertEnrich', english)
    expect(english.length).toBeGreaterThan(40)
    const names = (s: string) => [...s.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort()
    for (const [key, value] of english) {
      const korean = catalog(ko, key)
      expect(typeof korean, key).toBe('string')
      expect(names(korean as string), key).toEqual(names(value))
    }
  })

  it('has every key the panel\'s files write, in both languages', () => {
    const files = readdirSync(__dirname).filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.'))
    const missing: string[] = []
    for (const f of files) {
      const src = readFileSync(join(__dirname, f), 'utf8')
      for (const m of src.matchAll(/`\$\{P\}\.([\w.]+)`/g)) {
        for (const [lng, c] of [['en', en], ['ko', ko]] as const) if (typeof catalog(c, `dashboards.alertEnrich.${m[1]}`) !== 'string') missing.push(`${lng}:${m[1]} (${f})`)
      }
    }
    expect(missing).toEqual([])
  })
})
