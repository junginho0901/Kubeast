import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { BADGE_CLASS, conditionTone, type Tone } from '@/components/ui/badgeTone'
import { StatusBadge } from '@/components/ui/Badge'
import { statusBadgeTone as pvcColor } from '@/pages/storage/pvcs/pvcHelpers'
import { podStatusTone } from '@/pages/workloads/pods/podHelpers'
import { getDaemonSetStatusColor } from '@/pages/workloads/daemonsets/daemonSetHelpers'
import { getDeploymentStatusColor } from '@/pages/workloads/deployments/deploymentHelpers'
import { getJobStatusColor } from '@/pages/workloads/jobs/jobHelpers'
import { getStatusColor as podColor } from '@/pages/workloads/pods/podHelpers'
import { getReplicaSetStatusColor } from '@/pages/workloads/replicasets/replicaSetHelpers'
import { getStatusColor as statefulSetColor } from '@/pages/workloads/statefulsets/statefulSetHelpers'
import { statusBadgeTone as pvColor } from '@/pages/storage/pvs/pvHelpers'
import { statusBadgeTone as attachmentColor } from '@/pages/storage/volumeattachments/volumeAttachmentHelpers'
import { podWindowBadge } from '@/pages/dashboard/modals/podWindowBadge'
import { investigationTone } from '@/utils/investigationFormat'
import { outcomeBadge, stateBadge } from '@/utils/investigationResult'
import { nodeStatusBadge } from '@/utils/nodeStatus'

// What each status helper answered when it answered a badge class, word by word: the colour's meaning stays.
const OLD = (fn: (status: string) => Tone) => (status: string): string => BADGE_CLASS[fn(status)]
type Table = Record<'badge-success' | 'badge-warning' | 'badge-error' | 'badge-info' | 'badge-neutral', string[]>
const table = (t: Partial<Table>) => Object.entries(t).flatMap(([cls, words]) => words.map((word) => [word, cls]))

const cases: [string, (status: string) => string, Partial<Table>][] = [
  ['pods', OLD(podColor), {
    'badge-success': ['Running', 'Succeeded', 'Completed'],
    'badge-error': ['Error', 'Init:Error', 'Failed', 'CrashLoopBackOff', 'OOMKilled', 'ErrImagePull', 'Signal:9', 'ExitCode:2'],
    'badge-warning': ['Unknown', 'ContainerStatusUnknown', 'Pending', 'Init:0/1', 'Init:Signal:9', 'ContainerCreating', 'NotReady', 'Terminating', 'SchedulingGated'],
    'badge-info': ['ExitCode:0', ''],
  }],
  ['deployments', OLD(getDeploymentStatusColor), {
    'badge-error': ['Unavailable', 'Failed'], 'badge-success': ['Healthy', 'Available'], 'badge-warning': ['Degraded', 'Progressing'], 'badge-info': ['Idle', ''],
  }],
  ['daemonSets', OLD(getDaemonSetStatusColor), {
    'badge-success': ['Healthy'], 'badge-warning': ['Degraded'], 'badge-neutral': ['Idle'], 'badge-error': ['Unavailable', 'Error', 'Failed'], 'badge-info': ['Unknown', ''],
  }],
  ['replicaSets', OLD(getReplicaSetStatusColor), {
    'badge-success': ['Healthy'], 'badge-warning': ['Degraded'], 'badge-neutral': ['Idle'], 'badge-error': ['Unavailable', 'Error', 'Failed'], 'badge-info': ['Unknown', ''],
  }],
  ['statefulSets', OLD(statefulSetColor), {
    'badge-success': ['Healthy'], 'badge-warning': ['Degraded'], 'badge-neutral': ['Idle'], 'badge-error': ['Unavailable', 'Error', 'Failed'], 'badge-info': ['Unknown', ''],
  }],
  ['jobs', OLD(getJobStatusColor), {
    'badge-success': ['Complete', 'Succeeded', 'SuccessCriteriaMet', 'Running'], 'badge-warning': ['Pending', 'Suspended', 'Terminating'], 'badge-error': ['Failed', 'FailureTarget', 'Error'], 'badge-info': ['Unknown', ''],
  }],
  ['persistentVolumes', OLD(pvColor), {
    'badge-success': ['Bound', 'Available'], 'badge-warning': ['Released', 'Pending'], 'badge-error': ['Failed'], 'badge-info': ['Unknown', ''],
  }],
  ['volumeAttachments', OLD(attachmentColor), {
    'badge-success': ['attached'], 'badge-warning': ['detached'], 'badge-error': ['error'], 'badge-info': ['unknown', ''],
  }],
  ['node parts', OLD(nodeStatusBadge), {
    'badge-success': ['Ready'], 'badge-warning': ['SchedulingDisabled'], 'badge-error': ['NotReady', 'Unknown'], 'badge-info': ['Other', ''],
  }],
  ['pods window', OLD((status) => podWindowBadge({ status, ready: '1/1' }).badge), {
    'badge-success': ['Running'], 'badge-error': ['Error'], 'badge-warning': ['Pending', 'Unknown'],
  }],
  ['investigation runs', OLD((status) => investigationTone[status]), {
    'badge-neutral': ['queued'], 'badge-info': ['running'], 'badge-success': ['done'], 'badge-error': ['failed'], 'badge-warning': ['skipped'],
  }],
  ['hypotheses', OLD((state) => stateBadge[state as keyof typeof stateBadge]), {
    'badge-error': ['cause'], 'badge-warning': ['symptom', 'open'], 'badge-info': ['blocked'], 'badge-neutral': ['ruled_out'],
  }],
  ['outcomes', OLD((outcome) => outcomeBadge[outcome as keyof typeof outcomeBadge]), {
    'badge-error': ['cause_found'], 'badge-success': ['no_fault'], 'badge-warning': ['cannot_tell'],
  }],
]

describe('the tone of a status', () => {
  it.each(cases)('%s', (_name, of, expected) => {
    for (const [status, cls] of table(expected)) expect(of(status), status).toBe(cls)
  })

  it('a deployment with none available, and a pod running but not ready', () => {
    expect(BADGE_CLASS[getDeploymentStatusColor('Progressing', { replicas: 2, available_replicas: 0 })]).toBe('badge-error')
    expect(BADGE_CLASS[podWindowBadge({ status: 'Running', ready: '0/1' }).badge]).toBe('badge-warning')
  })
})

describe('a drawer draws a status in the colour its list does', () => {
  const drawer = (status: string, ready?: string) =>
    /badge-\w+/.exec(renderToStaticMarkup(createElement(StatusBadge, { status, tone: podStatusTone({ status, ready }) })))?.[0]

  it.each(['Running', 'OOMKilled', 'ImagePullBackOff', 'ErrImagePull', 'ContainerCreating', 'Init:0/1', 'SchedulingGated', 'NotReady', 'Unknown'])('a pod %s', (status) => {
    expect(drawer(status)).toBe(BADGE_CLASS[podColor(status)])
  })

  it('a Running pod short of its containers is amber in both', () => {
    expect(drawer('Running', '1/2')).toBe('badge-warning')
  })

  it('every drawer badge is given its kind\'s colour', () => {
    const root = join(__dirname, '../components/resource-detail')
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'))
    const bare = files.flatMap((f) =>
      (readFileSync(join(root, f), 'utf8').match(/<StatusBadge [^\n]*/g) ?? []).filter((tag) => !tag.includes(' tone={')).map((tag) => `${f}: ${tag}`))
    expect(bare).toEqual([])
  })
})

describe('a condition is coloured by which way its name points', () => {
  it.each([
    [['Failed', 'FailureTarget', 'InvalidSpec', 'ReplicaFailure', 'MemoryPressure', 'DiskPressure', 'NetworkUnavailable', 'NamespaceDeletionContentFailure'], 'critical', 'positive'],
    [['Ready', 'Available', 'Progressing', 'PodScheduled', 'ContainersReady', 'Established', 'Accepted', 'ScalingActive'], 'positive', 'critical'],
    [['Suspended', 'DisruptionTarget', 'FileSystemResizePending', 'NamespaceContentRemaining'], 'warning', 'neutral'],
    [['SomethingOfMyOwn', 'constructor', 'Launched', 'Registered', 'InfrastructureReady'], 'neutral', 'critical'],
  ] as [string[], Tone, Tone][])('%s', (types, whenTrue, whenFalse) => {
    for (const type of types) expect([type, conditionTone(type, 'True'), conditionTone(type, 'False')]).toEqual([type, whenTrue, whenFalse])
  })

  it('ScalingLimited True is amber: a limit, not a failure', () => {
    expect([conditionTone('ScalingLimited', 'True'), conditionTone('ScalingLimited', 'False')]).toEqual(['warning', 'positive'])
  })

  it('a documented reason that is no failure is not red, any other False stays', () => {
    expect(conditionTone('Ready', 'False', 'PodCompleted')).toBe('neutral')
    expect(conditionTone('ContainersReady', 'False', 'PodCompleted')).toBe('neutral')
    expect(conditionTone('Ready', 'False', 'ContainersNotReady')).toBe('critical')
    expect(conditionTone('DisruptionAllowed', 'False', 'InsufficientPods')).toBe('warning')
    expect(conditionTone('DisruptionAllowed', 'False', 'SyncFailed')).toBe('critical')
    expect(conditionTone('Launched', 'Unknown')).toBe('warning')
  })

  it.each([['Paused', 'warning', 'neutral'], ['Fallback', 'warning', 'neutral'], ['Active', 'positive', 'neutral']] as [string, Tone, Tone][])('%s is normally False', (type, whenTrue, whenFalse) => {
    expect([conditionTone(type, 'True'), conditionTone(type, 'False')]).toEqual([whenTrue, whenFalse])
  })

  it('a finished pod has no sandbox to be ready', () => {
    expect(conditionTone('PodReadyToStartContainers', 'False', undefined, 'Succeeded')).toBe('neutral')
    expect(conditionTone('PodReadyToStartContainers', 'False', undefined, 'Running')).toBe('critical')
  })

  it('Unknown is amber for a known name', () => {
    expect(conditionTone('Ready', 'Unknown')).toBe('warning')
  })
})

describe('information stays blue under an accent, at 4.5:1', () => {
  const src = join(__dirname, '..')
  const theme = readFileSync(join(src, 'ui-theme.css'), 'utf8')
  const seed = readFileSync(join(src, '../node_modules/@seed-design/css/base.css'), 'utf8')
  const palette = (name: string) => [...seed.matchAll(new RegExp(`--seed-color-palette-${name}:\\s*#([0-9a-f]{3,6})`, 'g'))].map((m) => `#${m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1]}`)
  const luminance = (hex: string) =>
    [0, 2, 4].map((i) => parseInt(hex.slice(i + 1, i + 3), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0)
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (hi + 0.05) / (lo + 0.05)
  }
  // base.css holds the light palette first, then the dark one
  const grounds = [[palette('gray-00')[0], palette('gray-200')[0]], [palette('gray-00')[1], palette('gray-200')[1]]]

  it.each([['light', 0], ['dark', 1]] as const)('%s words', (mode, i) => {
    const step = (token: string) => {
      const rule = mode === 'light' ? /\[data-color-mode='light'\] \{\s*--color-fg-informative:[^}]*\}/ : /\[data-color-mode\] \{\s*--color-fg-informative:[^}]*\}/
      return new RegExp(`${token}: var\\(--seed-color-palette-(blue-\\d+)\\)`).exec(rule.exec(theme)![0])![1]
    }
    for (const token of ['--color-fg-informative', '--color-fg-informative-contrast']) {
      for (const ground of grounds[i]) expect(contrast(palette(step(token))[i], ground)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('white on the filled badge', () => {
    const fill = /badge-solid\.badge-info \{\s*background-color: (#[0-9a-f]{6})/.exec(theme)![1]
    expect(contrast('#ffffff', fill)).toBeGreaterThanOrEqual(4.5)
  })
})

describe('a pod whose state is not known is amber in the list and the drawer', () => {
  it.each(['Unknown', 'ContainerStatusUnknown', 'Init:ContainerStatusUnknown'])('%s', (status) => {
    expect([podColor(status), podStatusTone({ status })]).toEqual(['warning', 'warning'])
  })
})

it('a claim with no status yet is grey', () => {
  expect(['-', '', undefined].map(pvcColor)).toEqual(['neutral', 'neutral', 'neutral'])
})
