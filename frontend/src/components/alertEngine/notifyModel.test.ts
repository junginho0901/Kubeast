import { describe, expect, it } from 'vitest'

import { contactFieldsOf, contactFormOf, matcherText, parseMatcher, routeFormOf, routeOf } from './notifyModel'

describe('contact point form', () => {
  it('sends the settings of its kind only, and no clusters with all clusters', () => {
    const form = { ...contactFormOf(), name: 'a', secretName: 's', chatId: '1', from: 'x@y.z', to: 'a@b.c', clusters: ['c1'] }
    expect(contactFieldsOf(form)).toEqual({ name: 'a', kind: 'slack', secret_name: 's', settings: {}, all_clusters: true, clusters: [], watchdog: false })
    expect(contactFieldsOf({ ...form, kind: 'email' }).settings).toEqual({ from: 'x@y.z', to: ['a@b.c'] })
    expect(contactFieldsOf({ ...form, kind: 'telegram', allClusters: false })).toMatchObject({ settings: { chatId: '1' }, clusters: ['c1'] })
  })
})

describe('policy tree', () => {
  it('writes a saved tree back as it was', () => {
    const tree = {
      contact_point: 'a', group_by: ['alertname'], group_wait_s: 0,
      routes: [{ matchers: [{ name: 'team', value: 'db.*', isRegex: true, isEqual: false }], contact_point: 'b', continue: true, repeat_interval_s: 3600 }],
    }
    expect(routeOf(routeFormOf(tree))).toEqual({ route: tree })
  })

  it('writes a value that has quotes or outer spaces of its own so that it reads back', () => {
    for (const value of ['"api"', ' api ', '""', 'a"b', '']) {
      const m = { name: 'n', value, isRegex: false, isEqual: true }
      expect(parseMatcher(matcherText(m))).toEqual(m)
    }
  })

  it('leaves the quotes of a written condition out of the value', () => {
    expect(parseMatcher('severity="critical"')?.value).toBe('critical')
    expect(parseMatcher('pod=~"api-.*"')?.value).toBe('api-.*')
    expect(parseMatcher('note=say "hi"')?.value).toBe('say "hi"')
  })

  it('reads the four operators and refuses a line that is none', () => {
    expect(['a=1', 'a!=1', 'a=~1', 'a!~1'].map((l) => parseMatcher(l))).toEqual([
      { name: 'a', value: '1', isRegex: false, isEqual: true }, { name: 'a', value: '1', isRegex: false, isEqual: false },
      { name: 'a', value: '1', isRegex: true, isEqual: true }, { name: 'a', value: '1', isRegex: true, isEqual: false },
    ])
    expect(routeOf({ ...routeFormOf(), routes: [{ ...routeFormOf(), matchers: 'oops' }] })).toEqual({ bad: 'oops' })
  })
})
