import { describe, expect, it, vi } from 'vitest'
import { levelFit, type Levels } from './levelFit'

const text = (s: 'loki' | 'vl') => Object.fromEntries(['error', 'warning', 'warning_or_worse'].map((g) => [g, s === 'vl' ? `_msg:~"T-${g}"` : `|~ "T-${g}"`]))
const levels = (over: Partial<Levels>): Levels => ({ lines: 100, with_level: 0, name: '', kind: '', values: [], metadata_names: [], filters: {}, text_filters: text('loki'), unclassified: [], failed: '', ...over })

describe('a level filter where the lines carry no level', () => {
  it.each([
    ['{svc="pay"} | level="error" | json', '{svc="pay"} |~ "T-error" | json'],
    ['{app="shop"} | severity_text=~"(?i)(warn|warning)"', '{app="shop"} |~ "T-warning"'],
    ['sum(count_over_time({job="j"} | lvl=~"error|warn" [5m]))', 'sum(count_over_time({job="j"} |~ "T-warning_or_worse" [5m]))'],
  ])('offers to search the text: %s', async (query, byText) => {
    const read = vi.fn(async () => levels({}))
    const fit = await levelFit({ levels: levels({}), query, store: 'loki', read })
    expect(read).toHaveBeenCalledTimes(1)
    expect(fit).toEqual({ query, notices: [{ id: 'level_not_swapped', args: { lines: 100 }, action: { id: 'byText', query: byText } }] })
  })

  it('does so for a LogsQL field, and where the lines of the scope had a level but these have none', async () => {
    const vl = levels({ text_filters: text('vl') })
    const fit = await levelFit({ levels: { ...vl, name: 'severity', with_level: 50, filters: { error: 'severity:~"x"' } }, query: 'app:="a" log.level:="error"', store: 'victorialogs', read: async () => vl })
    expect(fit.notices[0].action).toEqual({ id: 'byText', query: 'app:="a" _msg:~"T-error"' })
  })

  it.each([
    '{a="b"} | level="error" or status="500"',
    '{a="b"} | level!="debug"',
    '{a="b"} | level="30"',
  ])('keeps the notice without a button where the filter is not one of level words: %s', async (query) => {
    const fit = await levelFit({ levels: levels({}), query, store: 'loki', read: async () => levels({}) })
    expect(fit.notices).toEqual([{ id: 'level_not_swapped', args: { lines: 100 } }])
  })

  it('says nothing where the selector lines do carry a level, and reads nothing for a query on no level', async () => {
    const read = vi.fn(async () => levels({ name: 'level', with_level: 9 }))
    expect((await levelFit({ levels: levels({}), query: '{a="b"} | level="error"', store: 'loki', read })).notices).toEqual([])
    read.mockClear()
    await levelFit({ levels: levels({}), query: '{level="x"} |= "boom"', store: 'loki', read: async () => levels({}) })
    await levelFit({ levels: levels({}), query: '{a="b"} |= "level=1"', store: 'loki', read })
    expect(read).not.toHaveBeenCalled()
  })
})
