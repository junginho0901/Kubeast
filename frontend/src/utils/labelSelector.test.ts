import { describe, expect, it } from 'vitest'
import cases from './labelSelector.cases.json'
import { readSelector, writeCondition } from './labelSelector'

const written = (text: string) => readSelector(text).conditions?.map(writeCondition).join(',')

describe('a label selector', () => {
  it('reads every text the server reads, and what it writes reads back the same (C1)', () => {
    for (const text of cases.valid) {
      const once = written(text)
      expect(once, JSON.stringify(text)).not.toBeUndefined()
      expect(written(once!), JSON.stringify(text)).toBe(once)
    }
  })

  it('refuses every text the server refuses (C1)', () => {
    for (const text of cases.invalid) expect(readSelector(text).conditions, JSON.stringify(text)).toBeUndefined()
  })

  it('says what is wrong', () => {
    const bad = (text: string) => readSelector(text).problem
    expect(bad('env=!dev')).toEqual({ bad: 'value', text: '!dev' })
    expect(bad('a in (x')).toMatchObject({ bad: 'paren' })
    expect(bad('a$b=1')).toEqual({ bad: 'name', text: 'a$b' })
    expect(bad('tier!')).toMatchObject({ bad: 'form' })
    expect(bad('a b')).toMatchObject({ bad: 'form' })
  })

  it('writes == as =, and a list in one way', () => {
    expect(written('a==1, b in ( y,x,y ), !c, d')).toBe('a=1,b in (y, x),!c,d')
  })
})
