// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import type { ObsSources } from '@/utils/obsSources'
import type { Grants } from './access'
import type { Panel } from './model'
import { addDashboardsStrings } from './strings'
import { copyName } from './structure'
import { copyToOpens, kioskHides, panelBox, pictureOffered, ruleSeedOf, type MenuIn } from './viewWiring'
import RuleDraftMenuItem from './alerts/RuleDraftMenuItem'

let sources: Record<string, string> = { prometheus: 'on', ai: 'on' }
let crd: 'on' | 'off' | 'unknown' = 'on'
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({ sources }) as unknown as ObsSources }))
vi.mock('./alerts/useRuleCrd', () => ({ useRuleCrd: () => crd }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const READ = 'resource.dashboard.read'
const WRITE = 'resource.dashboard.write'
const writer: Grants = { permissions_matrix: { c1: [READ, WRITE] } }
const limited: Grants = { permissions_matrix: { c1: [READ, WRITE] }, cluster_namespaces: { c1: ['web'] } }
const reader: Grants = { permissions_matrix: { c1: [READ] } }
const promPanel: Panel = { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', store: 'prometheus', expr: 'rate(c[1m])' }] }
const logsPanel: Panel = { kind: 'logs', title: 'L', queries: [{ refId: 'A', store: 'loki', expr: '{a="b"}' }] }
const at = (p: Partial<MenuIn> = {}): MenuIn => ({ panel: promPanel, large: false, editing: false, cluster: 'c1', me: writer, ...p })

describe('the alert rule line of the panel menu', () => {
  it('starts a draft for a PromQL panel on the view, and for nothing else', () => {
    expect(ruleSeedOf(at())?.expr).toBe('rate(c[1m])')
    expect(ruleSeedOf(at({ panel: logsPanel }))).toBeNull()
    expect(ruleSeedOf(at({ panel: undefined }))).toBeNull()
    expect(ruleSeedOf(at({ large: true }))).toBeNull()
    expect(ruleSeedOf(at({ editing: true }))).toBeNull()
    expect(ruleSeedOf(at({ cluster: '' }))).toBeNull()
  })
  it('is off while the grants are unknown and for a grant limited to namespaces', () => {
    expect(ruleSeedOf(at({ me: undefined }))).toBeNull()
    expect(ruleSeedOf(at({ me: limited }))).toBeNull()
    expect(ruleSeedOf(at({ me: reader }))?.expr).toBe('rate(c[1m])')
  })
  const draw = () => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(I18nextProvider, { i18n }, createElement(RuleDraftMenuItem, { cluster: 'c1', className: 'x', onOpen: () => undefined }))))
  it('draws the line only when Prometheus, the AI chat and the rule kind are all there', () => {
    sources = { prometheus: 'on', ai: 'on' }
    crd = 'on'
    expect(draw()).toContain('panel-menu-rule-draft')
    sources = { prometheus: 'off', ai: 'on' }
    expect(draw()).toBe('')
    sources = { prometheus: 'on', ai: 'off' }
    expect(draw()).toBe('')
    sources = { prometheus: 'on', ai: 'on' }
    crd = 'off'
    expect(draw()).toBe('')
    crd = 'unknown'
    expect(draw()).toBe('')
  })
})

describe('copy to another dashboard, pictures and the kiosk', () => {
  it('opens the window of targets only where the person may change some dashboard', () => {
    expect(copyToOpens(at())).toBe(true)
    expect(copyToOpens(at({ me: reader }))).toBe(false)
    expect(copyToOpens(at({ me: limited }))).toBe(false)
    expect(copyToOpens(at({ me: undefined }))).toBe(false)
    expect(copyToOpens(at({ editing: true }))).toBe(false)
    expect(copyToOpens(at({ large: true }))).toBe(false)
  })
  it('offers a picture of a panel of the view, not in the edit mode, a large window or for no panel', () => {
    expect(pictureOffered(at())).toBe(true)
    expect(pictureOffered(at({ editing: true }))).toBe(false)
    expect(pictureOffered(at({ large: true }))).toBe(false)
    expect(pictureOffered(at({ panel: undefined }))).toBe(false)
  })
  it('hides the head only for a kiosk address that is not being edited', () => {
    expect(kioskHides('kiosk=1', false)).toBe(true)
    expect(kioskHides('?kiosk', false)).toBe(true)
    expect(kioskHides('kiosk=0', false)).toBe(false)
    expect(kioskHides('from=now-1h', false)).toBe(false)
    expect(kioskHides('kiosk=1', true)).toBe(false)
  })
  it('finds a panel box by the name it carries', () => {
    const boxes = [{ dataset: { panel: 'a' } }, { dataset: { panel: 'b"x' } }]
    const root = { querySelectorAll: () => boxes } as unknown as ParentNode
    expect(panelBox(root, 'b"x')).toBe(boxes[1])
    expect(panelBox(root, 'c')).toBeNull()
  })

  it('finds each copy of a repeated panel by the name the copy carries, and the page asks for that name', () => {
    const over = [{ variable: 'pod', value: 'a' }]
    const boxes = [{ dataset: { panel: copyName('cpu', over) } }, { dataset: { panel: copyName('cpu', [{ variable: 'pod', value: 'b' }]) } }]
    const root = { querySelectorAll: () => boxes } as unknown as ParentNode
    expect(panelBox(root, 'cpu')).toBeNull()
    expect(panelBox(root, copyName('cpu', over))).toBe(boxes[0])
    const page = readFileSync(join(__dirname, 'DashboardViewPage.tsx'), 'utf8')
    expect(page).toContain('actions={actionsFor(name, large, copyName(name, overs))}')
    expect(page).toContain('panelBox(document, box)')
  })
})

describe('what the view page calls', () => {
  const src = readFileSync(join(__dirname, 'DashboardViewPage.tsx'), 'utf8')
  it('asks the wiring functions for every item and the playlist run is held while editing', () => {
    expect(src).toContain('ruleSeedOf(')
    expect(src).toContain('copyToOpens(at)')
    expect(src).toContain('pictureOffered(at)')
    expect(src).toContain('usePlaylistRun(d.metadata.id ?? \'\', editing || preview)')
    expect(src).toContain('kioskHides(params.toString(), editing)')
    expect(src).toContain('on={alertLaneOn(spec)}')
  })
  it('reads nothing for the rule line outside an open menu', () => {
    expect(src).not.toContain('useRuleCrd')
    expect(src).not.toContain('useObsSources')
  })
})

describe('the health strip of the panel frame', () => {
  const frame = readFileSync(join(__dirname, 'PanelFrame.tsx'), 'utf8')
  it('is offered only where the analyses are, drawn only when turned on, and adds no read', () => {
    expect(frame).toContain('const healthOffer = canAnalyse && healthOffered(')
    expect(frame).toContain("thresholdsShownOf(customOf(panel)) !== 'off')")
    expect(frame).toContain('healthOffer && healthOn ? healthSegments(')
    expect(frame).toContain('{healthOffer && healthOn && healthSegs.length > 0 && (')
    expect(frame).toContain('...(healthOffer ? { health:')
    expect(frame).not.toMatch(/healthSegments[\s\S]{0,80}(Api|fetch|useQuery)/)
  })
})

describe('an AI draft that is not saved', () => {
  const src = readFileSync(join(__dirname, 'DashboardViewPage.tsx'), 'utf8')
  it('offers no rule draft and no copy window, and the page turns off the alert lane and the playlist for it', () => {
    expect(ruleSeedOf(at({ preview: true }))).toBeNull()
    expect(ruleSeedOf(at({ preview: false }))?.expr).toBe('rate(c[1m])')
    expect(copyToOpens(at({ preview: true }))).toBe(false)
    expect(copyToOpens(at({ preview: false }))).toBe(true)
    expect(src).toContain('const at = { panel: spec.panels[name], large, editing, preview, cluster, me: me.data }')
    expect(src).toContain("usePlaylistRun(d.metadata.id ?? '', editing || preview)")
    expect(src).toContain('{resolved && !editing && !preview && <AlertLaneStrip')
  })
})
