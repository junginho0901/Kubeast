import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'
import en from '../../i18n/locales/en.json'
import type { AttachmentLimits } from '@/services/api/types'
import type { PendingAttachment } from '@/services/chatAttachments'
import { MessageInput } from '@/pages/ai-chat/MessageInput'
import { InputArea } from '@/components/FloatingAIChat/InputArea'
import { addFiles, stillFits, type Refusal, type Shrunk } from './readFiles'
import { maySend, serialReads, type AttachmentState } from './state'

// Files of a chat question while they are read: the reads of two picks go one after the other, so the second counts
// against what the first added; a question sent before its files were read leaves them out of the next question; the
// Send button of AI Chat and of the floating chat waits for the read.

const LIMITS: AttachmentLimits = {
  maxImages: 1, maxImageMB: 1, imageMaxEdge: 2576, maxTextFiles: 2, maxTextFileMB: 1, maxTextChars: 200000,
  maxRequestMB: 25, resendTurns: 0,
}

const png = (name: string) => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], name, { type: 'image/png' })

// a shrink that ends when the test says so, noting when each started and ended
function heldShrink(log: string[]) {
  const ends: Array<() => void> = []
  const shrink = (f: File): Promise<Shrunk> => {
    log.push(`start ${f.name}`)
    return new Promise((resolve) => {
      ends.push(() => {
        log.push(`end ${f.name}`)
        void f.arrayBuffer().then((b) => resolve({ bytes: new Uint8Array(b), type: f.type }))
      })
    })
  }
  return { shrink, end: (i: number) => ends[i](), started: () => ends.length }
}

// the state of one input with the hook's own queue; clear starts the next question, as the hook's does
function inputState(): AttachmentState & { counts: number[] } {
  let items: PendingAttachment[] = []
  let asked = 0
  const counts: number[] = []
  const reads = serialReads((n) => counts.push(n))
  const state: AttachmentState & { counts: number[] } = {
    items, refusals: [], reading: false, counts,
    setItems: (next) => { items = next; state.items = next },
    setRefusals: (next) => { state.refusals = next },
    latest: () => items,
    clear: () => { items = []; asked += 1; state.items = []; state.refusals = [] },
    busy: reads.busy,
    queue: reads.queue,
    question: () => asked,
  }
  return state
}

const tick = () => new Promise((r) => setTimeout(r, 0))
const until = async (cond: () => boolean) => {
  for (let i = 0; i < 50 && !cond(); i += 1) await tick()
  expect(cond()).toBe(true)
}

describe('two picks while the first is read', () => {
  it('reads the second after the first, so one image of maxImages 1 is taken and the other refused', async () => {
    const log: string[] = []
    const held = heldShrink(log)
    const state = inputState()
    const first = addFiles([png('a.png')], LIMITS, state, held.shrink)
    const second = addFiles([png('b.png')], LIMITS, state, held.shrink)
    await until(() => held.started() === 1)
    expect(state.busy()).toBe(true)
    held.end(0)
    await first
    await tick()
    expect(held.started(), 'the second pick finds the first image there and reads nothing').toBe(1)
    await second
    expect(state.items.map((a) => a.name)).toEqual(['a.png'])
    expect(state.refusals).toEqual([{ name: 'b.png', reason: 'tooManyImages', values: { count: 1 } }])
    expect(log).toEqual(['start a.png', 'end a.png'])
    expect(state.busy()).toBe(false)
    expect(state.counts).toEqual([1, 2, 1, 0])
  })

  it('files read for a question that was sent meanwhile are not kept for the next one', async () => {
    const held = heldShrink([])
    const state = inputState()
    const pick = addFiles([png('shot.png')], LIMITS, state, held.shrink)
    await until(() => held.started() === 1)
    expect(state.busy(), 'Send waits while the file is read').toBe(true)
    state.clear()
    held.end(0)
    await pick
    expect(state.items).toEqual([])
    expect(state.refusals).toEqual([{ name: 'shot.png', reason: 'late' }])
    expect(state.busy()).toBe(false)
  })
})

describe('what still fits when a read ends', () => {
  const item = (name: string, kind: 'image' | 'text', bytes = 4): PendingAttachment => ({ id: name, kind, name, mediaType: kind === 'image' ? 'image/png' : 'text/plain', data: 'AAAA', bytes })

  it('counts against the files the question holds now', () => {
    const refused: Refusal[] = [
      { name: 'b.png', reason: 'tooManyImages', values: { count: 1 } },
      { name: 'z.log', reason: 'tooManyFiles', values: { count: 2 } },
    ]
    expect(stillFits([item('b.png', 'image'), item('y.log', 'text'), item('z.log', 'text')], LIMITS, [item('a.png', 'image'), item('x.log', 'text')]))
      .toEqual({ added: [item('y.log', 'text')], refused })
    expect(stillFits([item('b.png', 'image')], LIMITS, [])).toEqual({ added: [item('b.png', 'image')], refused: [] })
  })
})

describe('the Send button while files are read', () => {
  const i18n = i18next.createInstance()
  beforeAll(async () => {
    await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  })
  const render = (el: ReactElement) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, el))
  const withFiles = (reading: boolean) => ({ limits: LIMITS, state: { ...inputState(), reading } })
  const sendOf = (html: string, label: string) => {
    const m = [...html.matchAll(/<button\b([^>]*)>(.*?)<\/button>/g)].find((b) => b[0].includes(label))
    expect(m, `a ${label} button`).toBeTruthy()
    return m![1]
  }

  it('AI Chat: disabled while a read runs, as with no text', () => {
    const page = (reading: boolean) => render(createElement(MessageInput, {
      value: 'why does web fail?', onChange: () => {}, onSubmit: () => {}, onStop: () => {}, isStreaming: false,
      placeholder: 'Ask', sendLabel: 'Send', stopLabel: 'Stop', attachments: withFiles(reading),
    }))
    expect(sendOf(page(true), 'Send')).toContain('disabled=""')
    expect(sendOf(page(false), 'Send')).not.toContain('disabled=""')
  })

  it('the floating chat sends by the same rule: text, nothing holding it, no file being read', () => {
    expect(maySend('why does web fail?', false, false)).toBe(true)
    expect(maySend('why does web fail?', false, true)).toBe(false)
    expect(maySend('why does web fail?', true, false)).toBe(false)
    expect(maySend('  ', false, false)).toBe(false)
    const panel = render(createElement(InputArea, {
      inputRef: { current: null }, onSubmit: () => {}, onStop: () => {}, isStreaming: false, attachments: withFiles(true),
    }))
    expect(sendOf(panel, 'aria-label="Send"')).toContain('disabled=""')
  })
})
