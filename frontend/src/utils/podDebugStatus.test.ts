import { describe, expect, it } from 'vitest'
import type { TFunction } from 'i18next'
import { debugButtonShown, debugDrawn, debugNoImageNoteShown, debugRunsAs, podDebugStatusLines } from './podDebugStatus'

const t = ((key: string, o?: { defaultValue?: string; [k: string]: unknown }) =>
  (o?.defaultValue ?? key).replace(/\{\{(\w+)\}\}/g, (_, n) => String(o?.[n] ?? ''))) as unknown as TFunction

describe('the lines of a debug container socket', () => {
  it('says the container stays when the image cannot be pulled', () => {
    const lines = podDebugStatusLines({ type: 'status', status: 'waiting', reason: 'ImagePullBackOff', message: 'back-off' }, t)
    expect(lines[0]).toBe('Waiting: ImagePullBackOff — back-off')
    expect(lines.join(' ')).toContain('stays in the pod')
  })
  it('says nothing was added when the policy refused, with the cluster words after it', () => {
    const lines = podDebugStatusLines({ type: 'status', status: 'refused', message: 'violates PodSecurity "restricted:latest"' }, t)
    expect(lines[0]).toBe("The namespace's policy refused the container. Nothing was added.")
    expect(lines[1]).toContain('PodSecurity')
  })
  it('gives the missing right in the cluster words', () => {
    const lines = podDebugStatusLines({ type: 'status', status: 'failed', message: 'User "u" cannot patch resource "pods/ephemeralcontainers"' }, t)
    expect(lines[0]).toContain('cannot patch resource "pods/ephemeralcontainers"')
  })
  it('says the container is already there when the audit log fails after it was added, and not when before', () => {
    const after = podDebugStatusLines({ type: 'status', status: 'audit-unavailable', reason: 'added' }, t)
    expect(after.join(' ')).toContain('already in the pod')
    expect(after.join(' ')).toContain('stays in the pod')
    expect(podDebugStatusLines({ type: 'status', status: 'audit-unavailable' }, t).join(' ')).not.toContain('stays')
  })
  it('shows an unknown status as it came', () => {
    expect(podDebugStatusLines({ type: 'status', status: 'odd', reason: 'x' }, t)).toEqual(['odd: x'])
  })
})

describe('what the drawer draws of debug containers', () => {
  it('draws nothing while the chart leaves podDebug off or says nothing of it', () => {
    expect(debugDrawn(undefined)).toBe(false)
    expect(debugDrawn({})).toBe(false)
    expect(debugDrawn({ podDebug: { enabled: false } })).toBe(false)
    expect(debugDrawn({ podDebug: { enabled: true } })).toBe(true)
  })
  it('says which user the pod names for the target, none when it names none or root', () => {
    const cs = [{ name: 'app', run_as_user: 1000 }, { name: 'side' }, { name: 'root', run_as_user: 0 }]
    expect(debugRunsAs(cs, 'app')).toBe(1000)
    expect(debugRunsAs(cs, 'side')).toBeNull()
    expect(debugRunsAs(cs, 'root')).toBeNull()
    expect(debugRunsAs(undefined, 'app')).toBeNull()
  })
  it('shows the button only to a person who may, on a running pod with a container and an image', () => {
    const base = { canDebug: true, phase: 'Running', containers: 1, images: 1 }
    expect(debugButtonShown(base)).toBe(true)
    expect(debugButtonShown({ ...base, canDebug: false })).toBe(false)
    expect(debugButtonShown({ ...base, phase: 'Succeeded' })).toBe(false)
    expect(debugButtonShown({ ...base, containers: 0 })).toBe(false)
    expect(debugButtonShown({ ...base, images: 0 })).toBe(false)
  })
  it('says why there is no button only to a person who could debug the pod when no image is allowed', () => {
    const base = { canDebug: true, phase: 'Running', containers: 1, images: 0 }
    expect(debugNoImageNoteShown(base)).toBe(true)
    expect(debugNoImageNoteShown({ ...base, images: 2 })).toBe(false)
    expect(debugNoImageNoteShown({ ...base, canDebug: false })).toBe(false)
    expect(debugNoImageNoteShown({ ...base, phase: 'Succeeded' })).toBe(false)
    expect(debugNoImageNoteShown({ ...base, containers: 0 })).toBe(false)
  })
})
