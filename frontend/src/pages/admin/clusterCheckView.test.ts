import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { CheckSection } from '@/services/api/clusters'
import ko from '@/i18n/locales/ko.json'
import { answerAge, canCheck, clusterToCheck, docsBase, docUrl, fixKind, KNOWN_ROW_IDS, orderedSections, rowTitle, runAgainWait, SECTION_IDS, sectionTitle, stateView, summarize } from './clusterCheckView'

const sections: CheckSection[] = [
  { id: 'switches', rows: [{ id: 'switch_cost', state: 'off', detail: 'features.cost.enabled is off' }] },
  { id: 'connection', rows: [{ id: 'api_server', state: 'ok', detail: 'v1.31 at https://x' }, { id: 'credential_identity', state: 'warn', detail: 'd' }] },
  { id: 'rbac', rows: [{ id: 'viewer_reads', state: 'missing', detail: 'd' }, { id: 'shared_read_checks', state: 'manual', detail: 'd' }, { id: 'admin_all', state: 'unchecked', detail: 'd' }] },
  { id: 'later', rows: [] },
]

describe('the state of a row', () => {
  it('has a tone, an icon and a word for every state the server sends', () => {
    expect(stateView('ok')).toMatchObject({ tone: 'good', icon: 'ok', label: 'OK' })
    expect(stateView('warn')).toMatchObject({ tone: 'attention', icon: 'warn' })
    expect(stateView('missing')).toMatchObject({ tone: 'bad', icon: 'missing' })
    expect(stateView('off')).toMatchObject({ tone: 'muted', icon: 'off' })
    expect(stateView('unchecked')).toMatchObject({ tone: 'attention', icon: 'unchecked' })
    expect(stateView('manual')).toMatchObject({ tone: 'muted', icon: 'manual' })
  })

  it('reads a state it does not know as not checked, never as a pass', () => {
    expect(stateView('surprise').icon).toBe('unchecked')
    expect(stateView('surprise').tone).not.toBe('good')
  })
})

describe('the sections', () => {
  it('keep the server order for the known ones and put an unknown one last', () => {
    const list: CheckSection[] = [{ id: 'later', rows: [] }, { id: 'stores', rows: [] }, { id: 'connection', rows: [] }, { id: 'rbac', rows: [] }]
    expect(orderedSections(list).map((s) => s.id)).toEqual(['connection', 'rbac', 'stores', 'later'])
  })

  it('count what needs a fix apart from what could not be decided', () => {
    const s = summarize(sections)
    expect(s.counts).toMatchObject({ ok: 1, warn: 1, missing: 1, off: 1, manual: 1, unchecked: 1 })
    expect(s.attention).toBe(2)
    expect(s.open).toBe(2)
    expect(summarize(undefined).attention).toBe(0)
  })
})

describe('the title of a row', () => {
  it('is the row\'s own for a known id, the store for a viewer_proxy row and the switch for a switch row', () => {
    expect(rowTitle({ id: 'api_server' }).label).toBe('API server')
    expect(rowTitle({ id: 'viewer_proxy_loki', store: 'loki' })).toMatchObject({ label: 'Read proxy to {{store}}', vars: { store: 'Loki' } })
    expect(rowTitle({ id: 'viewer_proxy_future', store: 'future' }).vars).toEqual({ store: 'future' })
    expect(rowTitle({ id: 'switch_callgraph' }).vars).toEqual({ name: 'callgraph' })
  })

  it('is the id itself for one this screen does not know', () => {
    expect(rowTitle({ id: 'new_row' })).toEqual({ key: '', label: 'new_row' })
    expect(sectionTitle('new_section')).toEqual({ key: '', label: 'new_section' })
  })

  it('has a Korean entry for every known row, section and state, and the screen names stay English', () => {
    const check = (ko as unknown as { cluster: { check: Record<string, Record<string, string> | string> } }).cluster.check
    for (const id of KNOWN_ROW_IDS) expect((check.row as Record<string, string>)[id], id).toBeTruthy()
    for (const id of SECTION_IDS) expect((check.section as Record<string, string>)[id], id).toBeTruthy()
    for (const s of ['ok', 'warn', 'missing', 'off', 'unchecked', 'manual']) expect((check.state as Record<string, string>)[s], s).toBeTruthy()
    expect((check.row as Record<string, string>).viewer_proxy).toContain('{{store}}')
    expect((check.row as Record<string, string>).switch).toContain('{{name}}')
    expect(check.title).toBe('Connection check')
    expect((ko as unknown as { cluster: { admin: { check: string } } }).cluster.admin.check).toBe('Check')
  })
})

describe('the page of a fix', () => {
  const fix = { doc: 'target-stack.md#loki-and-collector', doc_ko: 'target-stack.md#loki-and-collector-ko' }
  it('is the English page, or the Korean one when the console is Korean and the server named it', () => {
    expect(docUrl(fix, 'en')).toBe('https://github.com/junginho0901/Kubeast/blob/main/docs/target-stack.md#loki-and-collector')
    expect(docUrl(fix, 'ko')).toContain('/docs/ko/target-stack.md#')
    expect(docUrl(fix, 'ko-KR')).toContain('/docs/ko/')
    expect(docUrl({ doc: fix.doc }, 'ko')).toContain('/docs/target-stack.md')
    expect(docUrl({}, 'en')).toBeNull()
    expect(docUrl({ doc: fix.doc, doc_ko: fix.doc_ko }, undefined)).toContain('/docs/target-stack.md')
  })

  it('is at the tag of the release this console is, and at main for a build that does not know its tag', () => {
    const tag = (v: string | undefined) => docsBase(v)
    expect(tag('v0.9.0')).toBe('https://github.com/junginho0901/Kubeast/blob/v0.9.0/docs/')
    expect(tag('0.9.0')).toBe('https://github.com/junginho0901/Kubeast/blob/v0.9.0/docs/')
    expect(tag('0.10.0-rc.1')).toBe('https://github.com/junginho0901/Kubeast/blob/v0.10.0-rc.1/docs/')
    for (const unknown of [undefined, '', 'main', 'refs/heads/x', 'v0.9', '0.9.0/../../x', 'dev']) {
      expect(tag(unknown), String(unknown)).toBe('https://github.com/junginho0901/Kubeast/blob/main/docs/')
    }
    expect(docUrl(fix, 'en', docsBase('v0.9.0'))).toBe('https://github.com/junginho0901/Kubeast/blob/v0.9.0/docs/target-stack.md#loki-and-collector')
    expect(docUrl(fix, 'ko', docsBase('v0.9.0'))).toContain('/blob/v0.9.0/docs/ko/target-stack.md#')
    // the build of the tests has no tag: the link a window draws is main's
    expect(docUrl(fix, 'en')).toContain('/blob/main/docs/')
  })

  it('finds the cluster a CLI registration made once the list holds it', () => {
    const list = [{ id: 'a' }, { id: 'b' }]
    expect(clusterToCheck('b', list)).toBe(list[1])
    expect(clusterToCheck('c', list)).toBeNull()
    expect(clusterToCheck(null, list)).toBeNull()
  })

  it('names the kind of a fix, a command for one it does not know', () => {
    expect(fixKind('yaml').label).toMatch(/YAML/)
    expect(fixKind('values').label).toMatch(/values/)
    expect(fixKind('whatever').label).toMatch(/command/)
  })
})

describe('Run again', () => {
  const at = Date.parse('2026-12-14T10:00:00Z')
  it('waits until the answer stops standing, counting whole seconds up, and opens when it has', () => {
    expect(runAgainWait('2026-12-14T10:00:30Z', at)).toBe(30)
    expect(runAgainWait('2026-12-14T10:00:30Z', at + 29_500)).toBe(1)
    expect(runAgainWait('2026-12-14T10:00:30Z', at + 30_000)).toBe(0)
    expect(runAgainWait('2026-12-14T10:00:30Z', at + 99_000)).toBe(0)
  })

  it('never shuts for longer than an answer stands, whatever this browser\'s clock says', () => {
    // a clock five minutes late reads the server's time as 330 seconds away
    expect(runAgainWait('2026-12-14T10:00:30Z', at - 300_000)).toBe(30)
    expect(runAgainWait('2026-12-14T11:00:00Z', at)).toBe(30)
  })

  it('is open when the time cannot be read or is missing', () => {
    expect(runAgainWait('not a time', at)).toBe(0)
    expect(runAgainWait(undefined, at)).toBe(0)
  })

  it('tells the age of an answer', () => {
    expect(answerAge('2026-12-14T09:59:50Z', at)).toBe(10)
    expect(answerAge('2026-12-14T10:00:05Z', at)).toBe(0)
    expect(answerAge('x', at)).toBeNull()
  })
})

describe('who sees Check', () => {
  const holds = (...keys: string[]) => (p: string) => keys.includes(p)
  it('shows for registering or editing clusters, as the route asks', () => {
    expect(canCheck(holds('admin.clusters.create'))).toBe(true)
    expect(canCheck(holds('admin.clusters.update'))).toBe(true)
    expect(canCheck(holds('admin.clusters.list'))).toBe(false)
    expect(canCheck(holds())).toBe(false)
  })
})

describe('the plain-language rule for the window', () => {
  it('keeps a Korean word out of the sources of the screen (ko.json aside)', () => {
    for (const f of ['ClusterCheck.tsx', 'clusterCheckView.ts']) {
      const src = readFileSync(join(process.cwd(), 'src/pages/admin', f), 'utf8')
      expect(/[\u{AC00}-\u{D7A3}]/u.test(src), f).toBe(false)
    }
  })
})
