import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import i18next from 'i18next'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { MessageBubble } from '@/pages/ai-chat/MessageBubble'
import { contextNoteLines } from '@/pages/ai-chat/ContextNoteLine'
import { contextNoteFrom } from '@/services/chatStreamManager'
import { contextPercent, fallbackText, type TurnUsage } from './turnUsage'

async function tFor(lng: 'en' | 'ko') {
  const inst = i18next.createInstance()
  await inst.init({ lng, resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
  return inst.t
}

const used: TurnUsage = { prompt_tokens: 100, completion_tokens: 5, model_calls: 2, model: 'b-model' }

describe('the line under an answer a fallback model gave', () => {
  it('names who answered, who failed and why, in both languages', async () => {
    const usage = { ...used, fallback: [{ from: 'main', to: 'backup', kind: 'rate' }] }
    expect(fallbackText(await tFor('en'), usage)).toBe('Answered by backup — main failed (rate limited)')
    expect(fallbackText(await tFor('ko'), usage)).toBe('backup이(가) 답했습니다 — main 실패(요청 한도 초과)')
  })

  it('has one clause for each hand-over and keeps an unknown reason as written', async () => {
    const usage = { ...used, fallback: [{ from: 'a', to: 'b', kind: 'credit' }, { from: 'b', to: 'c', kind: 'newkind' }] }
    expect(fallbackText(await tFor('en'), usage)).toBe('Answered by b — a failed (out of credit) · Answered by c — b failed (newkind)')
  })

  it('draws nothing without the field, with an empty one or with a step that names no model', async () => {
    const t = await tFor('en')
    expect(fallbackText(t, used)).toBeNull()
    expect(fallbackText(t, { ...used, fallback: [] })).toBeNull()
    expect(fallbackText(t, { ...used, fallback: null })).toBeNull()
    expect(fallbackText(t, { ...used, fallback: [{ from: 'a', to: null, kind: 'rate' }] })).toBeNull()
    expect(fallbackText(t, null)).toBeNull()
  })

  it('is in a saved answer only when its usage holds the field, and its usage line is as it was', async () => {
    const t = await tFor('en')
    const bubble = (usage: TurnUsage) => renderToStaticMarkup(createElement(MessageBubble, {
      message: { id: 7, role: 'assistant', content: 'hello', usage }, idx: 0, copyResult: null, onCopy: () => {},
      onDownloadJson: async () => ({ kind: 'done' }) as never, t,
    }))
    const without = bubble(used)
    expect(without).not.toContain('turn-fallback')
    expect(without).not.toContain('answer-feedback') // no session given: no buttons
    const withIt = bubble({ ...used, fallback: [{ from: 'main', to: 'backup', kind: 'unavailable' }] })
    expect(withIt).toContain('data-testid="turn-fallback"')
    expect(withIt).toContain('Answered by backup — main failed (unavailable)')
    expect(withIt.replace(/<p class="mt-2 text-\[11px\] text-slate-400" data-testid="turn-fallback">[^<]*<\/p>/, '')).toBe(without)
  })
})

describe('the context meter', () => {
  it('is a share of the setting size, and nothing when either number is missing', () => {
    expect(contextPercent(250, 1000)).toBe(25)
    expect(contextPercent(1500, 1000)).toBe(100)
    expect(contextPercent(250, undefined)).toBeNull()
    expect(contextPercent(undefined, 1000)).toBeNull()
    expect(contextPercent(250, 0)).toBeNull()
    expect(contextPercent(-1, 1000)).toBeNull()
  })

  it('says what the turn folded and how full the context was, and nothing for an empty note', async () => {
    const t = await tFor('en')
    expect(contextNoteLines(t, null)).toEqual({ meter: null, compacted: null })
    expect(contextNoteLines(t, {})).toEqual({ meter: null, compacted: null })
    const lines = contextNoteLines(t, { used_tokens: 2500, limit_tokens: 10000, summary: { folded_messages: 4, notes: 2, merged: true } })
    expect(lines.meter).toMatchObject({ pct: 25, text: 'Context 25% full' })
    expect(lines.compacted).toBe('Older messages were summarized to make room: 4 folded, 2 notes kept. Older notes were merged.')
  })

  it('reads the stream event and drops what is not a number', () => {
    expect(contextNoteFrom({ used_tokens: 10, limit_tokens: 100, summary: { folded_messages: 2, notes: 1, merged: false } })).toEqual({
      used_tokens: 10, limit_tokens: 100, summary: { folded_messages: 2, notes: 1, merged: false },
    })
    expect(contextNoteFrom({ used_tokens: 10 })).toBeNull()
    expect(contextNoteFrom({ used_tokens: 'a', limit_tokens: 100 })).toBeNull()
    expect(contextNoteFrom('x')).toBeNull()
    expect(contextNoteFrom(null)).toBeNull()
  })
})
