import { describe, expect, it } from 'vitest'

import { levelFit, type Levels } from './levelFit'

// the name of the level changes from test to test: the code holds none
const levels = (name: string, over: Partial<Levels> = {}): Levels => ({
  lines: 100, with_level: 88, name, kind: 'metadata', values: [], metadata_names: [name], unclassified: [], failed: '',
  filters: { error: `| ${name}=~"(?i)(error|fatal)"`, warning: `| ${name}=~"(?i)(warn)"`, warning_or_worse: `| ${name}=~"(?i)(warn|error|fatal)"` },
  text_filters: { error: '|~ "level=error"' },
  ...over,
})

function reading(answer: Levels | undefined | Error) {
  const asked: string[] = []
  return { asked, read: async (q: string) => { asked.push(q); if (answer instanceof Error) throw answer; return answer } }
}

const run = (query: string, l: Levels | undefined, picked: Levels | undefined | Error, store: 'loki' | 'victorialogs' = 'loki') => {
  const r = reading(picked)
  return levelFit({ levels: l, query, store, read: r.read }).then((fit) => ({ ...fit, asked: r.asked }))
}

describe('the level filter of a query', () => {
  const l = levels('severity_text')
  const query = `{app="web"} ${l.filters.error}`

  it('is left alone when the lines of the selector carry a level, after one read', async () => {
    expect(await run(query, l, l)).toEqual({ query, notices: [], asked: [query] })
  })

  it('says the names gave no line', async () => {
    expect((await run(query, l, levels('severity_text', { lines: 0, with_level: 0 }))).notices).toEqual([{ id: 'no_lines' }])
  })

  it('searches the text when the lines carry no level, with a button back', async () => {
    const fit = await run(query, l, levels('severity_text', { with_level: 0, text_filters: {} }))
    expect(fit.query).toBe('{app="web"} |~ "level=error"')
    expect(fit.notices).toEqual([{ id: 'text_search', args: { lines: 100 }, action: { id: 'undoText', query } }])
  })

  it('does not change a filter the model wrote otherwise, and says so', async () => {
    const own = '{app="web"} | detected_sev="error"'
    const fit = await run(own, levels('detected_sev'), levels('detected_sev', { with_level: 0 }))
    expect(fit.query).toBe(own)
    expect(fit.notices).toEqual([{ id: 'level_not_swapped', args: { lines: 100 } }])
  })

  it('says it could not check when the read fails', async () => {
    for (const picked of [new Error('500'), levels('severity_text', { failed: '500' })]) {
      expect(await run(query, l, picked)).toMatchObject({ query, notices: [{ id: 'level_unchecked', args: { reason: '500' } }] })
    }
  })

  it('does nothing without levels, from an older server or with no level name', async () => {
    expect(await run(query, undefined, l)).toEqual({ query, notices: [], asked: [] })
    expect(await run(query, l, undefined)).toMatchObject({ query, notices: [] })
    expect(await run('{app="web"} |= "error"', levels(''), l)).toEqual({ query: '{app="web"} |= "error"', notices: [], asked: [] })
  })

  it('offers the level for a search of its words alone, and reads nothing', async () => {
    const m = levels('log.level')
    for (const [from, group] of [['|= "error"', 'error'], ['|~ "(?i)(warn|warning)"', 'warning'], ['|~ `(?i)error|warn`', 'warning_or_worse']] as const) {
      const fit = await run(`{app="web"} ${from} | json`, m, m)
      expect(fit.asked).toEqual([])
      expect(fit.notices).toEqual([{ id: 'words_search', action: { id: 'byLevel', query: `{app="web"} ${m.filters[group]} | json` } }])
    }
    for (const other of ['{app="web"} |~ "error|timeout"', '{app="web"} != "error"', '{app="web"} |= "error" or "refused"', '{app="error"}']) {
      expect((await run(other, m, m)).notices).toEqual([])
    }
  })

  it('reads a quoted LogsQL field name as the name, and a bare word as a word search', async () => {
    const v = levels('log.level', { kind: 'field', filters: { error: 'log.level:~"(?i)^(error)$"' } })
    expect((await run('{app="web"} "log.level":="error"', v, v, 'victorialogs')).asked).toHaveLength(1)
    expect((await run('{app="web"} error', v, v, 'victorialogs')).notices).toEqual([{ id: 'words_search', action: { id: 'byLevel', query: '{app="web"} log.level:~"(?i)^(error)$"' } }])
    for (const other of ['{app="web"} !error', '{app="web"} NOT error', '{app="web"} error or timeout', '{app="web"} msg:error', '{app="error"} boom']) {
      expect((await run(other, v, v, 'victorialogs')).notices).toEqual([])
    }
  })

  it('does not take the name inside a quoted string for a filter', async () => {
    expect((await run('{app="web"} |= "level=info"', levels('level'), levels('level'))).asked).toEqual([])
  })
})

describe('a word inside a quoted string', () => {
  const l = levels('lvl')

  it.each(['{app="web"} "an error occurred"', '{app="web"} _msg:"fatal error in x"', "{app=\"web\"} 'an error occurred'", '{app="a}b"} "no | error here"'])('is not replaced: %s', async (query) => {
    expect((await run(query, l, l, 'victorialogs')).notices).toEqual([])
  })

  it('is still replaced when the quotes hold the word alone', async () => {
    const fit = await run('{app="web"} "error"', l, l, 'victorialogs')
    expect(fit.notices[0].action!.query).toBe(`{app="web"} ${l.filters.error}`)
  })
})

describe('the filters that find numbered levels', () => {
  // as k8s-service writes them: a stored name joined with a numbered one, and a text filter that takes the numbers
  const joined = '(severity:~"(?i)^(error|fatal)$" or _msg:~"(?i:\\blevel["\']?\\s*[=:]\\s*["\']?(?:50|60)\\b)")'
  const text = '_msg:~"(?i:\\b(?:level)\\s*[=:]\\s*(?:error)\\b)|(?i:\\blevel\\s*[=:]\\s*(?:50|60)\\b)"'
  const l = levels('severity', { kind: 'field', filters: { error: joined }, text_filters: { error: text } })

  it('offers the joined filter in place of a word search', async () => {
    const fit = await run('{app="web"} "error"', l, l, 'victorialogs')
    expect(fit.notices).toEqual([{ id: 'words_search', action: { id: 'byLevel', query: `{app="web"} ${joined}` } }])
  })

  it('swaps it for the text filter with the numbers where the lines carry no stored level', async () => {
    const query = `{app="web"} ${joined}`
    const fit = await run(query, l, levels('severity', { with_level: 0, text_filters: { error: text } }), 'victorialogs')
    expect(fit.query).toBe(`{app="web"} ${text}`)
    expect(fit.notices).toEqual([{ id: 'text_search', args: { lines: 100 }, action: { id: 'undoText', query } }])
  })
})
