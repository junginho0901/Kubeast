import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it } from 'vitest'
import type { AttachmentLimits } from '@/services/api/types'
import { serialReads, type AttachmentState } from '@/components/ChatAttachments/state'
import { MessageInput } from './MessageInput'

// AI Chat's Send button waits while the question's files are read, as it does with no text.

const LIMITS: AttachmentLimits = {
  maxImages: 1, maxImageMB: 1, imageMaxEdge: 2576, maxTextFiles: 2, maxTextFileMB: 1, maxTextChars: 200000,
  maxRequestMB: 25, resendTurns: 0,
}

function files(reading: boolean): AttachmentState {
  const reads = serialReads(() => {})
  return {
    items: [], setItems: () => {}, refusals: [], setRefusals: () => {}, latest: () => [], clear: () => {},
    reading, busy: () => reading, queue: reads.queue, question: () => 0,
  }
}

function sendButton(value: string, reading: boolean): string {
  const html = renderToStaticMarkup(createElement(MessageInput, {
    value, onChange: () => {}, onSubmit: () => {}, onStop: () => {}, isStreaming: false,
    placeholder: 'Ask', sendLabel: 'Send', stopLabel: 'Stop', attachments: { limits: LIMITS, state: files(reading) },
  }))
  const button = [...html.matchAll(/<button\b([^>]*)>(.*?)<\/button>/g)].find((b) => b[2].endsWith('Send'))
  expect(button, 'the Send button').toBeTruthy()
  return button![1]
}

describe('AI Chat while files are read', () => {
  it('Send is disabled while a read runs and with no text, and enabled with text and no read', () => {
    expect(sendButton('why does web fail?', true)).toContain('disabled=""')
    expect(sendButton('', false)).toContain('disabled=""')
    expect(sendButton('why does web fail?', false)).not.toContain('disabled=""')
  })
})
