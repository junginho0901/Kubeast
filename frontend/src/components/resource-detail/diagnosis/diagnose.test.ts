import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, describe, expect, it } from 'vitest'
import en from '../../../i18n/locales/en.json'
import { PageContextProvider } from '@/components/PageContextProvider'
import { diagnosePod, diagnosisTitle, diagnoseWorkload, diagnosisLayer, fillFact, labelSelectorText, MAX_ITEMS, type Diagnosis } from './diagnose'
import DiagnosisSection from './DiagnosisSection'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', ns: ['translation', 'detail'], defaultNS: 'translation', resources: { en: { translation: en, detail: {} } }, interpolation: { escapeValue: false } })
})
const section = (diagnosis: Diagnosis | undefined) =>
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(MemoryRouter, null, createElement(PageContextProvider, null, createElement(DiagnosisSection, { diagnosis, namespace: 'ns' })))))

const NOW = Date.parse('2026-12-20T10:00:00Z')
const pod = (extra: Record<string, unknown> = {}) => ({
  phase: 'Running',
  status: 'Running',
  containers: [{ name: 'app', image: 'repo/app:1', ready: true, restart_count: 0, state: { running: { started_at: '2026-12-20T09:00:00Z' } }, last_state: {}, resources: { limits: { memory: '256Mi' } } }],
  init_containers: [],
  conditions: [{ type: 'PodScheduled', status: 'True' }, { type: 'Ready', status: 'True' }],
  events: [],
  ...extra,
})
const codes = (d: Diagnosis) => d.items.map((i) => i.code)
const one = (d: Diagnosis, code: string) => d.items.find((i) => i.code === code)

describe('Pod findings come from the describe answer and nothing else', () => {
  it('says nothing for a healthy Pod, for no answer and for a normal start', () => {
    expect(diagnosePod(pod(), { now: NOW })).toEqual({ items: [], omitted: 0 })
    expect(diagnosePod(undefined, { now: NOW }).items).toEqual([])
    const creating = pod({ containers: [{ name: 'app', ready: false, state: { waiting: { reason: 'ContainerCreating' } } }], init_containers: [{ name: 'i', state: { waiting: { reason: 'PodInitializing' } } }] })
    expect(codes(diagnosePod(creating, { now: NOW }))).toEqual([])
  })

  it('waiting: the reason and the message as written, the previous logs for CrashLoopBackOff only', () => {
    const d = diagnosePod(pod({ containers: [{ name: 'app', ready: false, restart_count: 3, state: { waiting: { reason: 'CrashLoopBackOff', message: 'back-off 5m0s restarting failed container' } } }] }), { now: NOW })
    const w = one(d, 'waiting')!
    expect(w).toMatchObject({ severity: 'critical', container: 'app', reason: 'CrashLoopBackOff', message: 'back-off 5m0s restarting failed container' })
    expect(w.actions).toContainEqual({ kind: 'logs', container: 'app', previous: true })
    const other = diagnosePod(pod({ containers: [{ name: 'app', ready: false, state: { waiting: { reason: 'CreateContainerConfigError', message: 'secret "x" not found' } } }] }), { now: NOW })
    expect(one(other, 'waiting')!.actions).toEqual([{ kind: 'container', container: 'app' }])
  })

  it('image: the image and the pull Secrets, a Secret link for each', () => {
    const d = diagnosePod(pod({ image_pull_secrets: ['regcred'], containers: [{ name: 'app', image: 'repo/app:1', ready: false, state: { waiting: { reason: 'ImagePullBackOff', message: 'Back-off pulling image' } } }] }), { now: NOW })
    const i = one(d, 'image')!
    expect(codes(d)).toEqual(['image'])
    expect(i.facts.map(fillFact)).toEqual(['Image repo/app:1', 'Image pull Secrets regcred'])
    expect(i.actions).toEqual([{ kind: 'secret', name: 'regcred' }])
    const none = diagnosePod(pod({ image_pull_secrets: [], containers: [{ name: 'app', image: 'x', state: { waiting: { reason: 'ErrImagePull' } } }] }), { now: NOW })
    expect(one(none, 'image')!.facts.map(fillFact)).toContain('The Pod names no image pull Secret')
  })

  it('last_exit: OOMKilled names the memory limit; a clean exit and a Pod that never restarted say nothing', () => {
    const oom = { name: 'app', ready: true, restart_count: 2, state: { running: {} }, last_state: { terminated: { reason: 'OOMKilled', exit_code: 137, finished_at: '2026-12-20T09:30:00Z' } }, resources: { limits: { memory: '256Mi' } } }
    const d = diagnosePod(pod({ containers: [oom] }), { now: NOW })
    expect(one(d, 'last_exit')).toMatchObject({ severity: 'info', reason: 'OOMKilled' })
    expect(one(d, 'last_exit')!.facts.map(fillFact)).toEqual(['Exit code 137', 'Ended 2026-12-20T09:30:00Z', 'Restarts: 2', 'Memory limit 256Mi'])
    const notReady = diagnosePod(pod({ containers: [{ ...oom, ready: false }] }), { now: NOW })
    expect(one(notReady, 'last_exit')!.severity).toBe('warning')
    const noLimit = diagnosePod(pod({ containers: [{ ...oom, resources: {} }] }), { now: NOW })
    expect(one(noLimit, 'last_exit')!.facts.map(fillFact)).toContain('The container sets no memory limit')
    const clean = { ...oom, last_state: { terminated: { reason: 'Completed', exit_code: 0 } } }
    expect(codes(diagnosePod(pod({ containers: [clean] }), { now: NOW }))).toEqual([])
    expect(codes(diagnosePod(pod({ containers: [{ ...oom, restart_count: 0 }] }), { now: NOW }))).toEqual([])
  })

  it('unscheduled: the scheduler message as written with what the Pod itself asked for', () => {
    const d = diagnosePod(pod({
      phase: 'Pending',
      conditions: [{ type: 'PodScheduled', status: 'False', reason: 'Unschedulable', message: '0/3 nodes are available: 3 Insufficient cpu.' }],
      node_selector: { disk: 'ssd' },
      volumes: [{ name: 'data', pvc: 'data-0' }, { name: 'x', persistentVolumeClaim: { claimName: 'data-0' } }],
    }), { now: NOW, spec: { affinity: { nodeAffinity: {} } } })
    const u = one(d, 'unscheduled')!
    expect(u).toMatchObject({ severity: 'critical', reason: 'Unschedulable', message: '0/3 nodes are available: 3 Insufficient cpu.' })
    expect(u.facts.map(fillFact)).toEqual(['Labels in the Pod\'s node selector: 1', 'The Pod has affinity rules', 'The Pod uses PVCs data-0'])
    expect(u.actions).toEqual([{ kind: 'pvc', name: 'data-0' }])
    expect(codes(diagnosePod(pod({ phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'True' }] }), { now: NOW }))).toEqual([])
  })

  it('not_ready: a running container that is not ready, with the newest Unhealthy event, which no warning line repeats', () => {
    const events = [
      { type: 'Warning', reason: 'Unhealthy', message: 'old probe', last_timestamp: '2026-12-20T08:00:00Z' },
      { type: 'Warning', reason: 'Unhealthy', message: 'Readiness probe failed: 503', last_timestamp: '2026-12-20T09:59:00Z' },
    ]
    const d = diagnosePod(pod({ containers: [{ name: 'app', ready: false, state: { running: {} } }], events }), { now: NOW })
    expect(one(d, 'not_ready')).toMatchObject({ container: 'app', reason: 'Unhealthy', message: 'Readiness probe failed: 503' })
    expect(d.items.filter((i) => i.code === 'warning_event').map((i) => i.message)).toEqual(['old probe'])
    expect(codes(diagnosePod(pod({ phase: 'Pending', containers: [{ name: 'app', ready: false, state: { running: {} } }] }), { now: NOW }))).not.toContain('not_ready')
  })

  it('failed: the reason and message of an evicted Pod, the node to look at', () => {
    const d = diagnosePod(pod({ phase: 'Failed', status: 'Evicted', status_reason: 'Evicted', status_message: 'The node was low on memory.', node_name: 'n1' }), { now: NOW })
    expect(one(d, 'failed')).toMatchObject({ severity: 'critical', reason: 'Evicted', message: 'The node was low on memory.', actions: [{ kind: 'node', name: 'n1' }] })
    expect(one(d, 'failed')!.facts.map(fillFact)).toEqual(['Status Evicted'])
  })

  it('terminating: only past its deletion time, with its finalizers', () => {
    const past = diagnosePod(pod({ deletion_timestamp: '2026-12-20T09:50:00Z', finalizers: ['example.com/hold'] }), { now: NOW })
    expect(one(past, 'terminating')!.facts.map(fillFact)).toEqual(['Past its deletion time for 10m', 'Finalizers example.com/hold'])
    expect(codes(diagnosePod(pod({ deletion_timestamp: '2026-12-20T10:00:30Z' }), { now: NOW }))).toEqual([])
  })

  it('terminating: a deletion time only seconds old by a fast browser clock is not a stuck pod', () => {
    expect(codes(diagnosePod(pod({ deletion_timestamp: '2026-12-20T09:59:40Z' }), { now: NOW }))).toEqual([])
    expect(codes(diagnosePod(pod({ deletion_timestamp: '2026-12-20T09:58:00Z' }), { now: NOW }))).toEqual(['terminating'])
  })

  it('a FailedScheduling event is not a second line beside the PodScheduled condition that says the same', () => {
    const d = diagnosePod(pod({
      phase: 'Pending',
      conditions: [{ type: 'PodScheduled', status: 'False', reason: 'Unschedulable', message: '0/3 nodes are available' }],
      events: [{ type: 'Warning', reason: 'FailedScheduling', message: '0/3 nodes are available', last_timestamp: '2026-12-20T09:59:00Z' }],
    }), { now: NOW })
    expect(codes(d)).toEqual(['unscheduled'])
  })

  it('an Unhealthy event goes on the container its field path names, not on the first container that is not ready', () => {
    const containers = [{ name: 'app', ready: false, state: { running: {} } }, { name: 'istio-proxy', ready: false, state: { running: {} } }]
    const events = [{ type: 'Warning', reason: 'Unhealthy', message: 'Readiness probe failed: 15021', field_path: 'spec.containers{istio-proxy}', last_timestamp: '2026-12-20T09:59:00Z' }]
    const d = diagnosePod(pod({ containers, events }), { now: NOW })
    const rows = d.items.filter((i) => i.code === 'not_ready')
    expect(rows.find((i) => i.container === 'app')!.message).toBeUndefined()
    expect(rows.find((i) => i.container === 'istio-proxy')!.message).toBe('Readiness probe failed: 15021')
    expect(codes(d)).not.toContain('warning_event')
  })

  it('an Unhealthy event that names no container, with two containers not ready, goes on neither and stays a warning line', () => {
    const containers = [{ name: 'app', ready: false, state: { running: {} } }, { name: 'istio-proxy', ready: false, state: { running: {} } }]
    const events = [{ type: 'Warning', reason: 'Unhealthy', message: 'Readiness probe failed', last_timestamp: '2026-12-20T09:59:00Z' }]
    const d = diagnosePod(pod({ containers, events }), { now: NOW })
    expect(d.items.filter((i) => i.code === 'not_ready').every((i) => i.message === undefined)).toBe(true)
    expect(d.items.filter((i) => i.code === 'warning_event').map((i) => i.message)).toEqual(['Readiness probe failed'])
  })

  it('warning_event: the newest three Warnings, with their count; Normal events are not findings', () => {
    const events = [
      { type: 'Normal', reason: 'Pulled', message: 'ok', last_timestamp: '2026-12-20T09:59:00Z' },
      ...[1, 2, 3, 4].map((n) => ({ type: 'Warning', reason: `R${n}`, message: `m${n}`, count: n, last_timestamp: `2026-12-20T09:0${n}:00Z` })),
    ]
    const d = diagnosePod(pod({ events }), { now: NOW })
    expect(d.items.map((i) => i.reason)).toEqual(['R4', 'R3', 'R2'])
    expect(d.items[0].facts.map(fillFact)).toEqual(['Seen 4×', 'Last 2026-12-20T09:04:00Z'])
  })
})

describe('what could not be read is said and is never read as fine', () => {
  it('an events read that failed is a line of its own, with or without other findings, and not an empty answer', () => {
    const d = diagnosePod(pod({ events: undefined, events_error: 'forbidden: cannot list events' }), { now: NOW })
    expect(d.items).toEqual([])
    expect(d.eventsError).toBe('forbidden: cannot list events')
    expect(diagnosisLayer(d)).toEqual({ diagnosis: [], diagnosis_notes: ['Could not read the events: forbidden: cannot list events'] })
    const html = section(d)
    expect(html).toContain('diagnosis-events-error')
    expect(html).toContain('forbidden: cannot list events')
  })

  it('a Pod whose events were not part of the answer gets no event findings and no claim', () => {
    expect(diagnosePod(pod({ events: undefined }), { now: NOW })).toEqual({ items: [], omitted: 0 })
    expect(section(diagnosePod(pod(), { now: NOW }))).toBe('')
    expect(section(undefined)).toBe('')
    expect(diagnosisLayer(diagnosePod(pod(), { now: NOW }))).toBeUndefined()
  })

  it('draws the cluster\'s words as written under a title that does not say anything is fine', () => {
    const html = section(diagnosePod(pod({ containers: [{ name: 'app', ready: false, state: { waiting: { reason: 'CrashLoopBackOff', message: 'back-off <5m> restarting' } } }] }), { now: NOW }))
    expect(html).toContain('What is wrong')
    expect(html).toContain('Container waiting · app · CrashLoopBackOff')
    expect(html).toContain('back-off &lt;5m&gt; restarting')
    expect(html).not.toMatch(/no problem|nothing is wrong|all good/i)
  })

  it('keeps eight, the worst first, and counts the rest', () => {
    const containers = Array.from({ length: 10 }, (_, i) => ({ name: `c${i}`, ready: false, state: { waiting: { reason: i < 2 ? 'Odd' : 'CrashLoopBackOff', message: 'm' } } }))
    const d = diagnosePod(pod({ containers }), { now: NOW })
    expect(d.items).toHaveLength(MAX_ITEMS)
    expect(d.omitted).toBe(2)
    expect(d.items.every((i) => i.severity === 'critical')).toBe(true)
    expect(section(d)).toContain('2 more not shown')
    expect(diagnosisLayer(d)!.diagnosis_notes).toEqual(['2 more findings not listed'])
  })
})

describe('workload findings', () => {
  const dep = (extra: Record<string, unknown> = {}) => ({ conditions: [{ type: 'Available', status: 'True' }, { type: 'Progressing', status: 'True' }], events: [], ...extra })

  it('says nothing for a workload with every replica ready', () => {
    expect(diagnoseWorkload('Deployment', dep(), { replicas: { desired: 3, ready: 3 } })).toEqual({ items: [], omitted: 0 })
    expect(diagnoseWorkload('Deployment', dep(), { replicas: { desired: 0, ready: 0 } }).items).toEqual([])
    expect(diagnoseWorkload('Deployment', undefined, { replicas: { desired: 3, ready: 0 } }).items).toEqual([])
  })

  it('rollout: a stalled Progressing or ReplicaFailure, the cluster words as written', () => {
    const d = diagnoseWorkload('Deployment', dep({ conditions: [{ type: 'Progressing', status: 'False', reason: 'ProgressDeadlineExceeded', message: 'ReplicaSet "x" has timed out progressing.' }, { type: 'ReplicaFailure', status: 'True', reason: 'FailedCreate', message: 'quota exceeded' }] }), { replicas: null })
    expect(d.items.map((i) => [i.code, i.reason, i.message])).toEqual([
      ['rollout', 'ProgressDeadlineExceeded', 'ReplicaSet "x" has timed out progressing.'],
      ['rollout', 'FailedCreate', 'quota exceeded'],
    ])
    expect(codes(diagnoseWorkload('Deployment', dep({ conditions: [{ type: 'ReplicaFailure', status: 'False' }] }), { replicas: null }))).toEqual([])
  })

  it('unavailable: the count with up to three Pods; a Pod list that failed is said and the count stays', () => {
    const pods = [1, 2, 3, 4].map((n) => ({ name: `p${n}`, status: 'CrashLoopBackOff' }))
    const d = diagnoseWorkload('Deployment', dep(), { replicas: { desired: 5, ready: 3 }, pods })
    expect(one(d, 'unavailable')).toMatchObject({ severity: 'warning' })
    expect(one(d, 'unavailable')!.facts.map(fillFact)).toEqual(['3 of 5 ready', 'Pod p1 is CrashLoopBackOff', 'Pod p2 is CrashLoopBackOff', 'Pod p3 is CrashLoopBackOff'])
    expect(one(d, 'unavailable')!.actions).toHaveLength(3)
    const failed = diagnoseWorkload('Deployment', dep(), { replicas: { desired: 5, ready: 0 }, pods: null, podsError: 'forbidden: cannot list pods' })
    expect(one(failed, 'unavailable')!.severity).toBe('critical')
    expect(one(failed, 'unavailable')!.facts.map(fillFact)).toEqual(['0 of 5 ready', 'The Pods could not be listed: forbidden: cannot list pods'])
    expect(failed.podsError).toBe('forbidden: cannot list pods')
    expect(codes(diagnoseWorkload('Job', dep(), { replicas: { desired: 3, ready: 0 } }))).toEqual([])
  })

  it('job_failed and paused', () => {
    const job = diagnoseWorkload('Job', { conditions: [{ type: 'Failed', status: 'True', reason: 'BackoffLimitExceeded', message: 'Job has reached the specified backoff limit' }] }, { replicas: null })
    expect(one(job, 'job_failed')).toMatchObject({ severity: 'critical', reason: 'BackoffLimitExceeded' })
    expect(codes(diagnoseWorkload('Job', { conditions: [{ type: 'Failed', status: 'False' }] }, { replicas: null }))).toEqual([])
    expect(one(diagnoseWorkload('Deployment', dep({ paused: true }), { replicas: null }), 'paused')!.severity).toBe('info')
    expect(codes(diagnoseWorkload('CronJob', { suspend: true }, { replicas: null }))).toEqual(['paused'])
    expect(codes(diagnoseWorkload('CronJob', { suspend: false }, { replicas: null }))).toEqual([])
  })

  it('warning events and a failed events read, as for a Pod', () => {
    const d = diagnoseWorkload('StatefulSet', dep({ events: [{ type: 'Warning', reason: 'FailedCreate', message: 'create Pod web-0 failed', count: 2, last_timestamp: '2026-12-20T09:00:00Z' }], events_error: undefined }), { replicas: null })
    expect(d.items.map((i) => i.reason)).toEqual(['FailedCreate'])
    expect(diagnoseWorkload('StatefulSet', dep({ events: undefined, events_error: 'timeout' }), { replicas: null }).eventsError).toBe('timeout')
  })
})

describe('the selector of the Pods read', () => {
  it('writes labels and expressions as the API server reads them, and gives up on what it cannot write', () => {
    expect(labelSelectorText({ app: 'web' }, [{ key: 'tier', operator: 'In', values: ['a', 'b'] }, { key: 'x', operator: 'DoesNotExist' }])).toBe('app=web,tier in (a,b),!x')
    expect(labelSelectorText({}, undefined)).toBeUndefined()
    expect(labelSelectorText({ app: 'web' }, [{ key: 'k', operator: 'Gt', values: ['1'] }])).toBeUndefined()
  })
})

describe('the texts of the section', () => {
  const read = (lang: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../i18n/locales/${lang}.json`, import.meta.url)), 'utf8'))
  const source = readFileSync(fileURLToPath(new URL('./diagnose.ts', import.meta.url)), 'utf8')

  it('has every fact, code and action text in English and Korean', () => {
    const keys = [...source.matchAll(/fact\('(\w+)'/g)].map((m) => m[1])
    expect(keys.length).toBeGreaterThan(20)
    for (const lang of ['en', 'ko']) {
      const d = read(lang).diagnosis
      for (const k of keys) expect(d.fact[k], `${lang} fact ${k}`).toBeTruthy()
      for (const code of ['waiting', 'last_exit', 'image', 'unscheduled', 'not_ready', 'failed', 'terminating', 'rollout', 'unavailable', 'job_failed', 'paused', 'warning_event']) expect(d.code[code], `${lang} code ${code}`).toBeTruthy()
      for (const s of ['critical', 'warning', 'info']) expect(d.severity[s]).toBeTruthy()
      for (const a of ['logs', 'container', 'events']) expect(d.action[a]).toBeTruthy()
    }
  })

  it('gives each fact the same places in both languages and the English the code defaults to', () => {
    const en = read('en').diagnosis.fact as Record<string, string>
    const ko = read('ko').diagnosis.fact as Record<string, string>
    const places = (s: string) => [...s.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort().join(',')
    for (const [k, v] of Object.entries(en)) expect(places(ko[k]), k).toBe(places(v))
    for (const m of source.matchAll(/fact\('(\w+)', (?:'([^']*)'|"([^"]*)")/g)) expect(en[m[1]], m[1]).toBe(m[2] ?? m[3])
  })

  it('keeps no "을(를)" in Korean', () => {
    expect(JSON.stringify(read('ko').diagnosis)).not.toMatch(/을\(를\)|이\(가\)|은\(는\)/)
  })
})

describe('the floating chat is told the same findings', () => {
  it('gives the Pod layer and the workload layer one line per finding, in English, with the cluster words', async () => {
    const { workloadLayer } = await import('../workload-info/workloadLayer')
    const d = diagnoseWorkload('Deployment', { conditions: [{ type: 'Progressing', status: 'False', reason: 'ProgressDeadlineExceeded', message: 'timed out' }], events: [] }, { replicas: { desired: 2, ready: 1 }, pods: [{ name: 'web-1', status: 'Pending' }] })
    const layer = workloadLayer({ kind: 'Deployment', name: 'web', namespace: 'ns', describe: {}, spec: {}, status: {}, selector: {}, owned: { pods: [], podsEnabled: false, podsLoaded: false }, controllerZone: '', diagnosis: d })
    expect(layer.data.diagnosis).toEqual([
      { code: 'rollout', severity: 'critical', text: 'Rollout | ProgressDeadlineExceeded | timed out | Condition Progressing is False' },
      { code: 'unavailable', severity: 'warning', text: 'Not all replicas ready | 1 of 2 ready | Pod web-1 is Pending' },
    ])
    const without = workloadLayer({ kind: 'Deployment', name: 'web', namespace: 'ns', describe: {}, spec: {}, status: {}, selector: {}, owned: { pods: [], podsEnabled: false, podsLoaded: false }, controllerZone: '' })
    expect('diagnosis' in without.data).toBe(false)
  })

  it('has PodInfo and WorkloadInfo draw the section and hand the layer the same findings', () => {
    const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8')
    expect(read('../PodInfo.tsx')).toContain('...diagnosisLayer(diagnosis)')
    expect(read('../PodInfo.tsx')).toContain('<DiagnosisSection diagnosis={diagnosis}')
    expect(read('../WorkloadInfo.tsx')).toContain('<DiagnosisSection diagnosis={diagnosis}')
    expect(read('../workload-info/useWorkloadData.ts')).toContain('diagnosis,\n      owned:')
  })
})

describe('the title of the section', () => {
  it('is "What is wrong" for a warning or worse, and "Notes" for findings that are only information', () => {
    const healthyAgain = diagnosePod(pod({ containers: [{ name: 'app', ready: true, restart_count: 2, state: { running: {} }, last_state: { terminated: { exit_code: 1, reason: 'Error' } } }] }), { now: NOW })
    expect(healthyAgain.items.map((i) => i.severity)).toEqual(['info'])
    expect(section(healthyAgain)).toContain('Notes')
    expect(section(healthyAgain)).not.toContain('What is wrong')
    const broken = diagnosePod(pod({ phase: 'Failed', status: 'Evicted' }), { now: NOW })
    expect(section(broken)).toContain('What is wrong')
    expect(diagnosisTitle({ items: [] }).en).toBe('Notes')
  })
})
