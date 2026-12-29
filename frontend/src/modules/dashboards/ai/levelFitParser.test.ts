import { describe, expect, it, vi } from 'vitest'
import { levelFit, type Levels } from './levelFit'

const levels = (over: Partial<Levels> = {}): Levels => ({ lines: 100, with_level: 0, name: '', kind: '', values: [], metadata_names: [], filters: {}, text_filters: { error: '|~ "T-error"' }, unclassified: [], failed: '', ...over })

// a parser takes the level out of the line, so a sample with no stored level says nothing of such a query
describe('a level filter behind a parser', () => {
  it.each([
    ['{app="a"} | json | level="error"', 'loki'],
    ['sum(count_over_time({app="a"} | logfmt | level=~"error|fatal" [5m]))', 'loki'],
    ['{app="a"} | json lvl="log.level" | lvl="error"', 'loki'],
    ['app:="a" | unpack_json | filter level:error', 'victorialogs'],
  ] as const)('is left alone, with no notice and no read: %s', async (query, store) => {
    for (const known of [levels(), levels({ name: 'detected_level', filters: { error: '| detected_level="x"' } })]) {
      const read = vi.fn(async () => levels())
      expect(await levelFit({ levels: known, query, store, read })).toEqual({ query, notices: [] })
      expect(read).not.toHaveBeenCalled()
    }
  })

  it('is not told from a parser named in a quoted string', async () => {
    const fit = await levelFit({ levels: levels(), query: '{app="a"} |= "| json" | level="error"', store: 'loki', read: async () => levels() })
    expect(fit.notices.map((n) => n.id)).toEqual(['level_not_swapped'])
  })
})
