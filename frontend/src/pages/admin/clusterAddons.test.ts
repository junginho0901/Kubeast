import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { addonCell, addonSearchText } from './accessReviewView'
import { addonRefusalText } from './clusterAccessRefusal'
import { ADDONS, DASHBOARD_WRITE, addonList, addonNames, addonsAfterSave, addonsToSend, askBeforeGrantSave, roleHolds, roleLacksNeeded } from '@/utils/clusterAddons'

const tr = (_: string, fallback: string, o?: Record<string, unknown>) => fallback.replace('{{addon}}', String(o?.addon ?? ''))

describe('the addons the screens know', () => {
  it('are the server\'s, id and keys', () => {
    const go = readFileSync('../services/auth-service-go/internal/model/addons.go', 'utf8')
    const consts = new Map([...go.matchAll(/const (Addon\w+) = "([^"]+)"/g)].map((m) => [m[1], m[2]]))
    const map = go.slice(go.indexOf('var addonKeys'), go.indexOf('// AddonKeys is'))
    const server = [...map.matchAll(/(Addon\w+): \{([^}]*)\}/g)].map((m) => ({ id: consts.get(m[1]), keys: [...m[2].matchAll(/"([^"]+)"/g)].map((k) => k[1]) }))
    expect(server).toEqual(ADDONS.map((a) => ({ id: a.id, keys: a.keys })))
  })
})

describe('a stored list', () => {
  it('reads null, [] and no field as none', () => {
    for (const none of [null, [], undefined]) {
      expect(addonList(none)).toEqual([])
      expect(addonNames(none)).toBe('')
    }
  })

  it('is sent back with known names only', () => {
    expect(addonsToSend(['later-addon'], DASHBOARD_WRITE, true)).toEqual([DASHBOARD_WRITE])
    expect(addonsToSend([DASHBOARD_WRITE, 'later-addon'], DASHBOARD_WRITE, false)).toEqual([])
    expect(addonsToSend([DASHBOARD_WRITE, 'later-addon'], '', false)).toEqual([DASHBOARD_WRITE])
  })

  it('after a role save says what the answer says, and nothing of an answer without the field', () => {
    expect(addonsAfterSave([], [DASHBOARD_WRITE])).toEqual({ stays: [DASHBOARD_WRITE] })
    expect(addonsAfterSave([DASHBOARD_WRITE], [])).toEqual({ gone: [DASHBOARD_WRITE] })
    expect(addonsAfterSave([DASHBOARD_WRITE], undefined)).toBeNull()
    expect(addonsAfterSave([], [])).toBeNull()
  })
})

describe('what a role gives', () => {
  const [addon] = ADDONS
  it('holds an addon only with every key, wildcards read', () => {
    expect(roleHolds(['resource.*.*', 'ai.tool.*'], addon)).toBe(true)
    expect(roleHolds(['resource.dashboard.write'], addon)).toBe(false)
    expect(roleHolds(undefined, addon)).toBe(false)
  })

  it('lacks the read only when its permissions are known', () => {
    expect(roleLacksNeeded(['resource.pod.read'], addon)).toBe(true)
    expect(roleLacksNeeded(['resource.*.read'], addon)).toBe(false)
    expect(roleLacksNeeded(undefined, addon)).toBe(false)
  })
})

describe('before a grant save', () => {
  const ask = async (grant: Parameters<typeof askBeforeGrantSave>[2], namespaces?: string[], answer = false) => {
    const confirm = vi.fn(async (_: { message?: string }) => answer)
    const send = await askBeforeGrantSave(confirm, tr, grant, namespaces)
    return { send, message: confirm.mock.calls[0]?.[0].message }
  }

  it('asks nothing without a stored addon, or for a permanent grant on the whole cluster', async () => {
    expect(await ask(undefined, ['a'])).toEqual({ send: true, message: undefined })
    expect(await ask({ addons: null, expires_at: '2027-01-01T00:00:00Z' })).toEqual({ send: true, message: undefined })
    expect(await ask({ addons: [DASHBOARD_WRITE] }, [])).toEqual({ send: true, message: undefined })
  })

  it('asks before limiting to namespaces and before making a temporary grant permanent, and keeps the answer', async () => {
    const limit = await ask({ addons: [DASHBOARD_WRITE] }, ['a'])
    expect(limit.send).toBe(false)
    expect(limit.message).toContain('removes Dashboard write')
    const temporary = await ask({ addons: [DASHBOARD_WRITE], expires_at: '2027-01-01T00:00:00Z' }, undefined, true)
    expect(temporary.send).toBe(true)
    expect(temporary.message).toContain('temporary grant permanent')
  })

  it('says a limited temporary grant becomes permanent too', async () => {
    const both = await ask({ addons: [DASHBOARD_WRITE], expires_at: '2027-01-01T00:00:00Z' }, ['a'])
    expect(both.message).toContain('removes Dashboard write')
    expect(both.message).toContain('temporary grant permanent')
  })
})

describe('a refused addon change', () => {
  it('says the server\'s reason and the keys it names', () => {
    const err = { response: { data: { detail: 'You cannot add what you do not hold on the whole cluster', missing: ['a', 'b'] } } }
    expect(addonRefusalText(err)).toBe('You cannot add what you do not hold on the whole cluster (a, b)')
    expect(addonRefusalText({ response: { data: { detail: 'The grant is limited to namespaces' } } })).toBe('The grant is limited to namespaces')
    expect(addonRefusalText(null)).toBeNull()
  })
})

describe('the access review\'s addons', () => {
  it('reads a row signed off before addons, and says a limited grant\'s has no effect', () => {
    expect(addonCell({}, 'no effect')).toBe('-')
    expect(addonCell({ addons: [] }, 'no effect')).toBe('-')
    expect(addonCell({ addons: [DASHBOARD_WRITE] }, 'no effect')).toBe('Dashboard write')
    expect(addonCell({ addons: [DASHBOARD_WRITE], namespaces: ['a'] }, 'no effect')).toBe('Dashboard write (no effect)')
  })

  it('are found by id and by name', () => {
    expect(addonSearchText([DASHBOARD_WRITE])).toBe('dashboard-write Dashboard write')
    expect(addonSearchText(undefined)).toBe('')
  })
})
