import { describe, expect, it } from 'vitest'

import { clustersLeft, emptyForm, fieldsOf, formOfRule, pairsText, parsePairs, changedByOther, eventsForbidden, warningOf, withKind } from './model'

describe('the engine rule form', () => {
  it('counts Warning events for a new rule, and keeps what a saved rule holds', () => {
    expect(fieldsOf({ ...emptyForm(), kind: 'event', name: 'e' }).event_match?.types).toEqual(['Warning'])
    const saved = formOfRule({ kind: 'event', name: 'e', event_match: {}, labels: {}, annotations: {}, severity: '', store_name: '', expr: '' } as unknown as Parameters<typeof formOfRule>[0])
    expect(fieldsOf(saved).event_match?.types).toEqual([])
  })

  it('knows a refusal for want of an event rule permission', () => {
    expect(eventsForbidden({ response: { data: { code: 'events_forbidden' } } })).toBe(true)
    expect([eventsForbidden({ response: { data: { code: 'other' } } }), eventsForbidden(null)]).toEqual([false, false])
  })

  it('moves the default "for" with the kind, and keeps a written one', () => {
    const event = withKind(emptyForm(), 'event')
    expect([event.kind, event.forS, withKind(event, 'metric').forS]).toEqual(['event', 0, 300])
    expect(withKind({ ...emptyForm(), forS: 600 }, 'event').forS).toBe(600)
    expect(withKind(event, 'event').forS).toBe(0)
  })

  it('sends no event field with a metric rule', () => {
    const body = fieldsOf({ ...emptyForm(), name: ' a ', expr: ' up == 0 ', labels: 'team=sre\n' })
    expect(body).toMatchObject({ name: 'a', expr: 'up == 0', labels: { team: 'sre' }, enabled: true })
    expect(Object.keys(body)).not.toContain('event_match')
    expect(Object.keys(body)).not.toContain('window_s')
    expect(Object.keys(body)).not.toContain('group_by')
  })

  it('sends an event rule without an expression or a store', () => {
    const body = fieldsOf({ ...emptyForm(), kind: 'event', name: 'b', expr: 'up', storeName: 'x', noData: 'alerting', reasons: 'BackOff, FailedMount', include: 'prod' })
    expect(body).toMatchObject({ expr: '', store_name: '', no_data_state: 'ok', window_s: 600, threshold: 1, group_by: ['namespace', 'reason'] })
    expect(body.event_match).toMatchObject({ reasons: ['BackOff', 'FailedMount'], namespaces: { include: ['prod'], exclude: [] } })
  })

  it('tells a line that is no pair apart', () => {
    expect(parsePairs('a=1\nnope\n=2\nb=x=y')).toEqual({ pairs: { a: '1', b: 'x=y' }, bad: ['nope', '=2'] })
  })

  it('writes a saved rule back as it was', () => {
    const saved = {
      id: 'r1', cluster_id: 'c1', version: 3, owner_user_id: 'u', created_at: '', updated_at: '', kind: 'metric' as const, name: 'n', store_name: 's', expr: 'up',
      for_s: 0, keep_firing_for_s: 60, interval_s: 120, labels: { a: '1' }, annotations: {}, severity: '', no_data_state: 'nodata', error_state: 'ok', enabled: false,
    }
    const { id: _id, cluster_id: _c, version: _v, owner_user_id: _o, created_at: _a, updated_at: _u, ...fields } = saved
    expect(fieldsOf(formOfRule(saved))).toEqual(fields)
  })

  it('keeps only the failed clusters for another press', () => {
    expect(clustersLeft([{ cluster_id: 'a', status: 'created', warnings: [] }, { cluster_id: 'b', status: 'failed', warnings: [] }])).toEqual(['b'])
  })

  it('reads the warnings', () => {
    expect(warningOf('same_name_inbox:2026-01-02T03:04:05Z')).toEqual({ key: 'alertEngine.warning.sameNameInbox', values: { time: '2026-01-02T03:04:05Z' } })
    expect(warningOf('partial answer')).toEqual({ text: 'partial answer' })
  })

  it('writes an annotation of several lines back as it was', () => {
    const annotations = { description: 'CPU high\nVALUE = {{ $value }}', path: 'C:\\new', pad: '  x ' }
    const text = pairsText(annotations)
    expect(text.split('\n')).toHaveLength(3)
    expect(parsePairs(text)).toEqual({ pairs: annotations, bad: [] })
    expect(fieldsOf({ ...emptyForm(), annotations: text }).annotations).toEqual(annotations)
  })

  it('has words for a selector that matches nothing, and for a store that did not say', () => {
    expect(warningOf('no_match:up{job="a:b"}')).toEqual({ key: 'alertEngine.warning.noMatch', values: { selector: 'up{job="a:b"}' } })
    expect(warningOf('no_series')).toEqual({ key: 'alertEngine.warning.noSeries', values: {} })
  })

  it('has words for a cluster no contact point takes', () => {
    expect(warningOf('no_receiver')).toEqual({ key: 'alertEngine.warning.noReceiver', values: {} })
  })

  it('has words for the warnings of an event rule and of an unasked store', () => {
    expect(warningOf('series_events')).toEqual({ key: 'alertEngine.warning.seriesEvents', values: {} })
    expect(warningOf('events_incomplete')).toEqual({ key: 'alertEngine.warning.eventsIncomplete', values: {} })
    expect(warningOf('engine_access_unchecked')).toEqual({ key: 'alertEngine.warning.engineAccess', values: {} })
  })

  it('tells a save refused for another change from other refusals', () => {
    const refused = (detail: string, status = 409) => ({ response: { status, data: { detail } } })
    expect(changedByOther(refused('the alert rule changed'))).toBe(true)
    expect(changedByOther(refused('a rule of that name exists'))).toBe(false)
    expect(changedByOther(refused('the contact point changed', 500))).toBe(false)
  })
})
