import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import dashboardsEn from '../locales/en.json'
import dashboardsKo from '../locales/ko.json'
import ConnectionsBar from './ConnectionsBar'
import ZonesView from './ZonesView'
import type { Conn, ConnEnd, ConnSet } from './connections'
import type { Connections } from './useConnections'

vi.mock('../strings', () => ({}))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: { ...en, dashboards: (dashboardsEn as { dashboards: unknown }).dashboards } } }, interpolation: { escapeValue: false } })
})

const end = (over: Partial<ConnEnd>): ConnEnd => ({ namespace: 'shop', pod: '', workload: '', label: '', ip: '', node: '', az: '', outside: false, where: 'pod', ...over })
const conn = (own: Partial<ConnEnd>, peer: Partial<ConnEnd>, over: Partial<Conn> = {}): Conn => ({ own: end({ pod: 'web-1', ...own }), peer: end({ pod: 'api-1', ...peer }), weight: 1, dir: 'out', ...over })
const set = (conns: Conn[], over: Partial<ConnSet> = {}): ConnSet => ({ source: 'hubble', conns, unit: 'connections', truncated: false, redacted: false, skipped: 0, ...over })
const base = (over: Partial<Connections>): Connections => ({ availability: { state: 'ready', sources: ['hubble'] }, source: 'hubble', setSource: () => undefined, ask: () => undefined, pending: false, set: null, zoneMap: null, failure: null, pick: null, setPick: () => undefined, ...over })
const draw = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, el))

describe('the button that reads connections', () => {
  it('gives a reason and no button where connections by pod are not read', () => {
    for (const [state, text] of [['none', 'are not read in this cluster'], ['calico', 'Calico names a set of pods'], ['permission', 'resource.networkflow.read']] as const) {
      const html = draw(createElement(ConnectionsBar, { conn: base({ availability: { state } }) }))
      expect(html).toContain(text)
      expect(html).not.toContain('app-map-conn-ask')
    }
    expect(draw(createElement(ConnectionsBar, { conn: base({ availability: { state: 'unknown' } }) }))).toBe('')
  })

  it('says each read is audited and reads nothing by itself', () => {
    const html = draw(createElement(ConnectionsBar, { conn: base({}) }))
    expect(html).toContain('Show connections')
    expect(html).toContain('recorded in the audit log')
    expect(html).not.toContain('app-map-conn-count')
  })

  it('says the per-minute limit with its reason, apart from a refusal and a failure', () => {
    const html = (kind: 'limited' | 'refused' | 'failed') => draw(createElement(ConnectionsBar, { conn: base({ failure: { kind, reason: 'too many network flow reads: 20 per minute' } }) }))
    expect(html('limited')).toContain('Too many connection reads for now: too many network flow reads: 20 per minute')
    expect(html('limited')).toContain('app-map-conn-limited')
    expect(html('refused')).toContain('You may not read connections here')
    expect(html('failed')).toContain('The connections could not be read')
  })

  it('says a Hubble answer is a sample, a cut one is cut and hidden peers are hidden', () => {
    const html = draw(createElement(ConnectionsBar, { conn: base({ set: set([conn({}, {})], { truncated: true, redacted: true }) }) }))
    for (const id of ['app-map-conn-sample', 'app-map-conn-cut', 'app-map-conn-redacted']) expect(html).toContain(id)
  })
})

describe('the Zones and nodes tab', () => {
  const zoned = set([conn({ az: 'a', node: 'n1' }, { az: 'b', node: 'n2' }), conn({ pod: 'web-2', az: 'a', node: 'n1' }, { pod: 'api-2', az: 'a', node: 'n3' })])
  it('says how many connections crossed, marks the crossing one and lists both in words', () => {
    const html = draw(createElement(ZonesView, { conn: base({ set: zoned }), dir: 'out', setDir: () => undefined }))
    expect(html).toContain('1 of the 2 connections with both zones known crossed zones')
    expect(html).toContain('data-crossed="true"')
    expect(html).toContain('data-crossed="false"')
    expect(html).toContain('web-1 → shop/api-1: crosses zones')
    expect(html).toContain('A sample')
  })

  it('does not say a connection crosses when the nodes could not be read, and says why', () => {
    const unzoned = set([conn({ node: 'n1' }, { node: 'n2' })])
    const html = draw(createElement(ZonesView, { conn: base({ set: unzoned, zoneMap: { zones: null, refused: true, failed: '' } }), dir: 'out', setDir: () => undefined }))
    expect(html).toContain('Zones show only where you may read the nodes')
    expect(html).toContain('No connection has both zones known')
    expect(html).not.toContain('data-crossed="true"')
    expect(html).toContain('data-crossed="unknown"')
  })

  it('says bytes for Network Flow Monitor and that it names no direction', () => {
    const nfm = set([conn({ az: 'a', node: 'i-1' }, { az: 'b', node: 'i-2' }, { weight: 380, dir: '' }), conn({ pod: 'web-2', az: 'a', node: 'i-1' }, { pod: 'api-2', az: 'a', node: 'i-3' }, { weight: 620, dir: '' })], { source: 'nfm', unit: 'bytes' })
    const html = draw(createElement(ZonesView, { conn: base({ set: nfm }), dir: 'out', setDir: () => undefined }))
    expect(html).toContain('38% of the counted bytes crossed zones')
    expect(html).toContain('does not say which way the bytes went')
    expect(html).not.toContain('app-map-zones-dir-out')
  })

  it('says how much was read without both zones, beside the share of what has them', () => {
    const rows = [conn({ az: 'a' }, { az: 'b' }, { weight: 1024, dir: '' }), conn({ pod: 'web-2', az: 'a' }, { pod: 'api-2' }, { weight: 3072, dir: '' })]
    const nfm = draw(createElement(ZonesView, { conn: base({ set: set(rows, { source: 'nfm', unit: 'bytes' }) }), dir: 'out', setDir: () => undefined }))
    expect(nfm).toContain('100% of the counted bytes crossed zones')
    expect(nfm).toContain('Zone not known, counted neither way: 3.0 KB of the 4.0 KB read.')
    const hubble = draw(createElement(ZonesView, { conn: base({ set: set([conn({ az: 'a' }, { az: 'b' }), conn({}, {})]) }), dir: 'out', setDir: () => undefined }))
    expect(hubble).toContain('Zone not known, counted neither way: 1 of the 2 connections in this direction.')
  })

  it('says in Korean too that the unknown-zone count is of the direction shown', async () => {
    const korean = i18next.createInstance()
    await korean.use(initReactI18next).init({ lng: 'ko', resources: { ko: { translation: { ...ko, dashboards: (dashboardsKo as { dashboards: unknown }).dashboards } } }, interpolation: { escapeValue: false } })
    const view = createElement(ZonesView, { conn: base({ set: set([conn({ az: 'a' }, { az: 'b' }), conn({}, {}), conn({}, {}, { dir: 'in' })]) }), dir: 'out', setDir: () => undefined })
    expect(renderToStaticMarkup(createElement(I18nextProvider, { i18n: korean }, view))).toContain('영역을 알 수 없어 어느 쪽으로도 세지 않음: 이 방향의 연결 2개 가운데 1개.')
  })

  it('says a line that folds a row across zones and one within a zone crosses in part', () => {
    const peer = { pod: '', label: 'ops', namespace: 'ops' }
    const rows = [conn({ az: 'a' }, peer, { weight: 600, dir: '', crossZones: true }), conn({ az: 'a' }, peer, { weight: 500, dir: '', crossZones: false })]
    for (const order of [rows, [...rows].reverse()]) {
      const html = draw(createElement(ZonesView, { conn: base({ set: set(order, { source: 'nfm', unit: 'bytes' }) }), dir: 'out', setDir: () => undefined }))
      expect(html).toContain('web-1 → ops: partly crosses zones')
      expect(html).toContain('data-crossed="mixed"')
    }
  })

  it('is told to press the button before anything is read', () => {
    expect(draw(createElement(ZonesView, { conn: base({}), dir: 'out', setDir: () => undefined }))).toContain('app-map-zones-idle')
  })
})
