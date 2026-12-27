import type { TFunction } from 'i18next'
import { describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { contextNoteFrom } from '@/services/chatStreamManager'

import { contextNoteLines } from './contextNoteLines'

describe('an answer written without the older messages', () => {
  it('is said above the input', () => {
    const note = contextNoteFrom({ omitted: true })
    expect(note).toEqual({ omitted: true })
    expect(contextNoteLines(((key: string) => key) as unknown as TFunction, note).omitted).toBe('aiChat.context.omitted')
    expect(en.aiChat.context.omitted && ko.aiChat.context.omitted).toBeTruthy()
  })
})
