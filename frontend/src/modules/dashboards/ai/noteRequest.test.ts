import { beforeEach, describe, expect, it, vi } from 'vitest'

const post = vi.hoisted(() => vi.fn())
vi.mock('@/services/api/client', () => ({ client: { post } }))

import { fitNote, noteBody, noteText, NOTE_MAX_JSON, postNote, pressNote } from './noteRequest'

// The one-button AI helps: one request a press, over a note kept small, naming the cluster by the header alone.

beforeEach(() => post.mockReset())

describe('the note', () => {
  it('is cut from the end of its longest list until it fits, and says which list was cut', () => {
    const note = { query: 'up', patterns: Array.from({ length: 200 }, (_, i) => `pattern number ${i} ${'x'.repeat(40)}`), few: ['a', 'b'] }
    const fit = fitNote(note)
    expect(JSON.stringify(fit).length).toBeLessThanOrEqual(NOTE_MAX_JSON)
    expect(fit.patterns_cut).toBe(true)
    expect(fit.few).toEqual(['a', 'b'])
    expect((fit.patterns as string[])[0]).toBe('pattern number 0 ' + 'x'.repeat(40))
    expect(fitNote({ small: ['a'] })).toEqual({ small: ['a'] })
  })

  it('keeps a text to its limit', () => {
    expect(noteText('a'.repeat(5000))).toHaveLength(1200)
    expect(noteText('abc', 2)).toBe('ab')
  })
})

describe('the request of a press', () => {
  it('is the task and the note with no action, no cluster and no value, and a panel only when asked about one', () => {
    const body = noteBody({ task: 'explain_log_line', note: { line: 'x' }, dashboardId: 'd1', lang: 'en' })
    expect(body).toEqual({ task: 'explain_log_line', note: { line: 'x' }, actions: [], text: '', dashboard_id: 'd1', lang: 'en', facts: { time_zone: expect.any(String) } })
    expect(JSON.stringify(body)).not.toContain('cluster')
    const withPanel = noteBody({ task: 'suggest_title', note: {}, dashboardId: '', lang: 'ko', panel: { kind: 'stat', title: 'T'.repeat(300), unit: 's', queries: [{ refId: 'A', expr: 'up' }] }, time: { from: 'now-1h', to: 'now' } })
    expect(withPanel.panel).toEqual({ kind: 'stat', title: 'T'.repeat(200), unit: 's', queries: [{ ref_id: 'A', store: 'prometheus', expr: 'up', hidden: false }] })
    expect(withPanel.time).toEqual({ from: 'now-1h', to: 'now' })
  })

  it('goes once to the screen-assist route with the cluster in the header', async () => {
    post.mockResolvedValue({ data: { say: 'Text.', actions: [], ask: [], dropped: [], invalid: false } })
    const answer = await postNote(noteBody({ task: 'suggest_title', note: {}, dashboardId: '', lang: 'en' }), 'c1')
    expect(answer.say).toBe('Text.')
    expect(post).toHaveBeenCalledTimes(1)
    expect(post.mock.calls[0][0]).toBe('/ai/screen-assist')
    expect(post.mock.calls[0][2]).toMatchObject({ headers: { 'X-Cluster-Name': 'c1' } })
  })
})

describe('a note with a long text and no list', () => {
  it('is cut from the longest text until it fits, and says which text was cut', () => {
    const fit = fitNote({ query: 'x'.repeat(6000), rule_name: 'a:b:c', group: 'g' })
    expect(JSON.stringify(fit).length).toBeLessThanOrEqual(NOTE_MAX_JSON)
    expect(fit.query_cut).toBe(true)
    expect(fit.rule_name).toBe('a:b:c')
    // a text under the floor is never cut, whatever the limit
    expect(fitNote({ query: 'y'.repeat(150) }, 100)).toEqual({ query: 'y'.repeat(150) })
  })
})

describe('the press of a button', () => {
  const input = (over = {}) => ({ task: 'suggest_title' as const, note: { kind: 'stat' }, dashboardId: 'd9', lang: 'en', ...over })

  it('is one request when pressed twice at once: the second press finds the first one waiting and sends nothing', async () => {
    let release: (v: unknown) => void = () => undefined
    post.mockReturnValue(new Promise((r) => { release = r }))
    const lock = { current: false }
    const first = pressNote(lock, { input: input(), cluster: 'c2' })
    const second = await pressNote(lock, { input: input(), cluster: 'c2' })
    expect(second).toBeNull()
    release({ data: { say: 'A title', actions: [], ask: [], dropped: [], invalid: false, model: 'm' } })
    expect(await first).toMatchObject({ text: 'A title', model: 'm' })
    expect(post).toHaveBeenCalledTimes(1)
    expect(lock.current).toBe(false)
    // and the next press, when the first has ended, goes
    post.mockResolvedValue({ data: { say: 'Again', actions: [], ask: [], dropped: [], invalid: false } })
    expect(await pressNote(lock, { input: input(), cluster: 'c2' })).toMatchObject({ text: 'Again' })
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('goes to the cluster it is given with the dashboard\'s id and the note in the body (a header c1 and a dashboard of c2: the dashboard\'s)', async () => {
    post.mockResolvedValue({ data: { say: 'x', actions: [], ask: [], dropped: [], invalid: false } })
    await pressNote({ current: false }, { input: input(), cluster: 'c2' })
    expect(post.mock.calls[0][1]).toMatchObject({ task: 'suggest_title', dashboard_id: 'd9', note: { kind: 'stat' }, actions: [] })
    expect(post.mock.calls[0][2]).toMatchObject({ headers: { 'X-Cluster-Name': 'c2' } })
  })

  it('says why nothing is shown: an answer that is no object, a text the screen refuses, a request that failed, a note too large', async () => {
    const lock = { current: false }
    post.mockResolvedValueOnce({ data: { say: '', actions: [], ask: [], dropped: [], invalid: true } })
    expect((await pressNote(lock, { input: input(), cluster: 'c1' }))?.failure).toEqual({ code: 'unreadable' })
    post.mockResolvedValueOnce({ data: { say: 'kind: Secret', actions: [], ask: [], dropped: [], invalid: false } })
    const refused = await pressNote(lock, { input: input(), cluster: 'c1', validate: () => 'notRule' })
    expect(refused).toMatchObject({ text: '', failure: { code: 'invalid', reason: 'notRule' } })
    post.mockRejectedValueOnce({ response: { data: { detail: 'permission required' } } })
    expect((await pressNote(lock, { input: input(), cluster: 'c1' }))?.failure).toEqual({ code: 'failed', reason: 'permission required' })
    expect(lock.current).toBe(false)
    // a note that cannot be cut small enough is not sent
    post.mockClear()
    const outcome = await pressNote(lock, { input: input({ note: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${i}`, 'z'.repeat(190)])) }), cluster: 'c1' })
    expect(outcome?.failure).toEqual({ code: 'too_large' })
    expect(post).not.toHaveBeenCalled()
  })

  it('puts an answer in the result only after the screen\'s reading of it passed', async () => {
    post.mockResolvedValue({ data: { say: 'ok text', actions: [], ask: [], dropped: [], invalid: false } })
    const seen: string[] = []
    const out = await pressNote({ current: false }, { input: input(), cluster: 'c1', validate: (t) => { seen.push(t); return null } })
    expect(seen).toEqual(['ok text'])
    expect(out?.text).toBe('ok text')
  })
})

describe('a note\'s answer that was cut or is empty', () => {
  const press = () => pressNote({ current: false }, { input: { task: 'suggest_title', note: {}, dashboardId: '', lang: 'en' }, cluster: 'c1' })

  it('says the text was cut, and an empty one without that is unreadable', async () => {
    post.mockResolvedValueOnce({ data: { say: 'Half a', actions: [], ask: [], dropped: [], cut: true } })
    expect(await press()).toMatchObject({ text: 'Half a', cut: true })
    post.mockResolvedValueOnce({ data: { say: '', actions: [], ask: [], dropped: [] } })
    expect((await press())?.failure).toEqual({ code: 'unreadable' })
  })
})
