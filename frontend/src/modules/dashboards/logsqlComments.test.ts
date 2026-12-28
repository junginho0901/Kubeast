// A `#` comment of a LogsQL query is no part of it, to any reading of the query's text.

import { describe, expect, it } from 'vitest'

import { checkAnswer } from './ai/answer/checks'
import { readLogsQL } from './ai/answer/logsql'
import { partsOf } from './ai/answer/parts'
import { unitOf } from './ai/answer/unitOf'
import { whyLogs } from './ai/answer/whyConditions'
import { levelFit } from './ai/levelFit'
import { answerFit } from './explore/answerLanguage'
import { pairProblems } from './explore/queryCheck'
import { blankComments } from './logsql'

const store = (lines: string[] = []) => {
  const reads: string[] = []
  return {
    reads,
    line: async (q: string) => { reads.push(q); return lines.includes(q) },
    values: async (label: string) => ({ available: true, values: label === 'app' ? ['cart'] : ['500'] }),
  }
}
const why = (q: string, s = store()) => whyLogs('victorialogs', q, false, null, s)

describe('comments of a LogsQL query', () => {
  it('are blanked at the same places, and a `#` inside a string is not one', () => {
    const q = 'a:"#x" \'#y\' `#z` # it\'s "gone"\n b'
    expect(blankComments(q)).toHaveLength(q.length)
    expect(blankComments(q).replace(/ +/g, ' ')).toBe('a:"#x" \'#y\' `#z` \n b')
    expect(blankComments('"open # kept')).toBe('"open # kept')
  })

  it('are no filter words, and a quote or a bracket in one is no error', () => {
    const q = '{app="shop"} error # it\'s (not "closed\n | stats by (code) count() # | stats by (x) sum(y)'
    expect(pairProblems(q, 'logsql')).toEqual([])
    expect(readLogsQL(q)).toMatchObject({ stream: ['{app="shop"}'], filters: ['error'], by: ['code'], other: [] })
  })

  it('leave a `#` inside a string where it is', () => {
    expect(readLogsQL('{app="a#b"} "# not a comment" # one')).toMatchObject({ stream: ['{app="a#b"}'], filters: ['"# not a comment"'] })
  })

  it('give no parts, unit or finding of their own', () => {
    const q = '* # | stats count()\n # status:500'
    expect(partsOf('victorialogs', q, null)).toMatchObject({ conditions: [], calc: [] })
    expect(unitOf('victorialogs', q, null)).toBe('')
    const counted = 'error | stats by (app) count() # | fields x'
    expect(unitOf('victorialogs', counted, null)).toBe('short')
    expect(checkAnswer({ store: 'victorialogs', query: counted, frames: [] } as never, null).unchecked).toBe(false)
  })

  it('are sent in no read of "why is it empty", and hide no condition written after them', async () => {
    const s = store(['{app="cart"}'])
    expect(await why('{app="cart"} # "x\n boom # status:200', s)).toEqual({ kind: 'filters', filters: ['boom'] })
    expect(s.reads).toEqual(['{app="cart"}'])
  })

  it('are not the place a condition is read from, though they hold the same words', async () => {
    const q = '# status:200 {app="shop"}\n {app="shop"}'
    const out = await why(q)
    expect(out).toMatchObject({ kind: 'noValue', condition: 'app="shop"' })
    expect(await why('{ # the app\n app="shop"}')).toMatchObject({ kind: 'noValue', condition: 'app="shop"', label: 'app' })
    const field = await why('# status:200\n status:200')
    expect(field).toMatchObject({ kind: 'noValue', condition: 'status:200' })
  })

  it('hold no level word to rewrite, and name no level field', async () => {
    const levels = { name: 'level', filters: { error: 'level:=error' }, text_filters: {} } as never
    const read = async () => undefined
    expect(await levelFit({ levels, query: '{app="a"} # error', store: 'victorialogs', read })).toEqual({ query: '{app="a"} # error', notices: [] })
    expect((await levelFit({ levels, query: '{app="a"} error # level=x', store: 'victorialogs', read })).notices[0]?.id).toBe('words_search')
    expect(await levelFit({ levels, query: '{app="a"} # |= "error"', store: 'loki', read })).toMatchObject({ notices: [] })
  })

  it('do not make an answer another language', async () => {
    expect(await answerFit('victorialogs', 'error # in LogQL: {app="a"} |= "x"')).toBe('ok')
  })

  it('are read in linear time', () => {
    const from = performance.now()
    blankComments('"' + '\\"'.repeat(20000))
    blankComments('#"'.repeat(20000))
    expect(performance.now() - from).toBeLessThan(200)
  })
})
