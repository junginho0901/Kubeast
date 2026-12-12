import { describe, expect, it } from 'vitest'
import { NOTE_MAX, cutNote, markAfterPress, noteFieldShown, summaryDividerBefore } from './answerNotes'

describe('a mark on an answer', () => {
  it('is set by a first press, changed by the other button and taken back by pressing the same one', () => {
    expect(markAfterPress(undefined, 'up')).toEqual({ value: 'up', note: '' })
    expect(markAfterPress({ value: 'up', note: '' }, 'down')).toEqual({ value: 'down', note: '' })
    expect(markAfterPress({ value: 'down', note: 'wrong' }, 'down')).toBeNull()
    expect(markAfterPress({ value: 'down', note: 'wrong' }, 'up')).toEqual({ value: 'up', note: '' })
  })

  it('takes a note with a bad mark only, cut at 500 characters', () => {
    expect(noteFieldShown({ value: 'down', note: '' })).toBe(true)
    expect(noteFieldShown({ value: 'up', note: '' })).toBe(false)
    expect(noteFieldShown(undefined)).toBe(false)
    expect(cutNote(`  ${'x'.repeat(NOTE_MAX + 20)}  `)).toHaveLength(NOTE_MAX)
    expect(cutNote('  short  ')).toBe('short')
  })
})

describe('the divider of the summary', () => {
  it('stands above the first message the summary does not cover', () => {
    expect(summaryDividerBefore([1, 2, 3, 4, 5, 6], 3)).toBe(3)
  })

  it('is left out without a summary, when the list holds nothing after it or nothing it covers', () => {
    expect(summaryDividerBefore([1, 2, 3], null)).toBeNull()
    expect(summaryDividerBefore([1, 2, 3], 0)).toBeNull()
    expect(summaryDividerBefore([1, 2, 3], 3)).toBeNull()
    expect(summaryDividerBefore([10, 11, 12], 5)).toBeNull()
    expect(summaryDividerBefore([undefined, undefined], 5)).toBeNull()
  })
})
