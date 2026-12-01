import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AttachmentLimits } from './api/types'
import { resetSessionState } from './auth'
import {
  attachmentBody,
  earlierFiles,
  forgetAttachments,
  keepSentFiles,
  keptFile,
  splitQuestion,
  type PendingAttachment,
} from './chatAttachments'
import { ChatStreamManager } from './chatStreamManager'

const LIMITS: AttachmentLimits = {
  maxImages: 8, maxImageMB: 20, imageMaxEdge: 2576, maxTextFiles: 10, maxTextFileMB: 2, maxTextChars: 200000,
  maxRequestMB: 25, resendTurns: 0,
}

function pending(id: string, kind: 'image' | 'text', name: string, data = 'QUJD'): PendingAttachment {
  return { id, kind, name, mediaType: kind === 'image' ? 'image/png' : 'text/plain', data, bytes: 3, lines: kind === 'text' ? 2 : undefined }
}

// what ai-service writes (app/services/ai/attachments.py saved_question)
function saved(text: string, lines: string[]) {
  return `${text}\n\n${lines.join('\n')}`
}

afterEach(() => forgetAttachments())

describe("a saved question's lines", () => {
  it('a question without them is its text as it is', () => {
    for (const q of ['why?', '', 'a\n\nb', '[image attached: x]', 'see [file attached: a.log · 3 lines · sha256:zz]']) {
      expect(splitQuestion(q)).toEqual({ text: q, files: [] })
    }
  })

  it('names each file the last lines name, in order', () => {
    const q = saved('what broke?\nsee both', [
      '[image attached: shot (1).png · 312 KB · sha256:0123456789ab]',
      '[file attached: app.log · 4812 lines · sha256:ba9876543210]',
    ])
    expect(splitQuestion(q)).toEqual({
      text: 'what broke?\nsee both',
      files: [
        { kind: 'image', name: 'shot (1).png', detail: '312 KB', sha12: '0123456789ab' },
        { kind: 'text', name: 'app.log', detail: '4812 lines', sha12: 'ba9876543210' },
      ],
    })
  })
})

describe("this tab's memory of the files", () => {
  const q1 = saved('one', ['[image attached: a.png · 3 B · sha256:aaaaaaaaaaaa]', '[file attached: b.log · 2 lines · sha256:bbbbbbbbbbbb]'])

  it('keeps what it sent by the lines the server gave, and sends them again', () => {
    keepSentFiles('s1', q1, [pending('1', 'image', 'a.png', 'QQ=='), pending('2', 'text', 'b.log', 'Qg==')])
    expect(keptFile('aaaaaaaaaaaa')?.name).toBe('a.png')
    expect(earlierFiles('s1', LIMITS, 1 << 20)).toEqual([
      { kind: 'image', name: 'a.png', media_type: 'image/png', data: 'QQ==' },
      { kind: 'text', name: 'b.log', media_type: 'text/plain', data: 'Qg==' },
    ])
    expect(earlierFiles('s2', LIMITS, 1 << 20)).toEqual([])
  })

  it('keeps to resendTurns and to what the body may still take, newest first', () => {
    keepSentFiles('s1', q1, [pending('1', 'image', 'a.png'), pending('2', 'text', 'b.log')])
    keepSentFiles('s1', saved('two', ['[image attached: c.png · 3 B · sha256:cccccccccccc]']), [pending('3', 'image', 'c.png')])
    expect(earlierFiles('s1', { ...LIMITS, resendTurns: 1 }, 1 << 20).map((f) => f.name)).toEqual(['c.png'])
    expect(earlierFiles('s1', LIMITS, 90).map((f) => f.name)).toEqual(['c.png'])
    // a question without files counts as a turn too
    expect(attachmentBody('s1', [], { ...LIMITS, resendTurns: 1 })).toEqual({
      earlier_attachments: [{ kind: 'image', name: 'c.png', media_type: 'image/png', data: 'QUJD' }],
    })
    expect(attachmentBody('s1', [], { ...LIMITS, resendTurns: 1 })).toEqual({})
  })

  it('forgets everything on a sign-out or another sign-in', () => {
    keepSentFiles('s1', q1, [pending('1', 'image', 'a.png'), pending('2', 'text', 'b.log')])
    resetSessionState()
    expect(keptFile('aaaaaaaaaaaa')).toBeUndefined()
    expect(earlierFiles('s1', LIMITS, 1 << 20)).toEqual([])
  })

  it('with the switch off the request holds nothing of it', () => {
    keepSentFiles('s1', q1, [pending('1', 'image', 'a.png'), pending('2', 'text', 'b.log')])
    expect(attachmentBody('s1', [pending('9', 'image', 'x.png')], null)).toEqual({})
  })
})

describe('the stream with a question that carried files', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('takes the question as the server saved it and tells the caller', async () => {
    const q = saved('why?', ['[image attached: a.png · 3 B · sha256:aaaaaaaaaaaa]'])
    const body = [{ question: q }, { content: 'Because.' }, '[DONE]']
      .map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('')
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    const fetchMock = vi.fn(async () => new Response(body))
    vi.stubGlobal('fetch', fetchMock)
    const told: string[] = []
    const manager = new ChatStreamManager({ bodyJson: true })
    await manager.startSessionChat('s1', 'why?', { attachments: [{ kind: 'image' }] }, 0, (s) => told.push(s))
    await vi.runAllTimersAsync()
    expect(told).toEqual([q])
    expect(manager.getState().userMessage).toBe(q)
    expect(manager.getState().content).toBe('Because.')
    const sent = JSON.parse(String((fetchMock.mock.calls[0] as unknown[])[1] && ((fetchMock.mock.calls[0] as unknown[])[1] as RequestInit).body))
    expect(sent).toEqual({ message: 'why?', attachments: [{ kind: 'image' }] })
  })

  it("a refusal's words take the values the server gives", async () => {
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      detail: 'a.png: an image may be 20 MB at most', error_key: 'attachmentImageTooLarge', error_args: { name: 'a.png', mb: 20 },
    }), { status: 413 })))
    const manager = new ChatStreamManager({ bodyJson: true })
    await manager.startSessionChat('s1', 'why?')
    const state = manager.getState()
    expect(state.errorKey).toBe('attachmentImageTooLarge')
    expect(state.errorArgs).toEqual({ name: 'a.png', mb: 20, status: 413, detail: 'a.png: an image may be 20 MB at most' })
  })
})
