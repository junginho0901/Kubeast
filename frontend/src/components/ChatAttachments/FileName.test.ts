import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'
import en from '@/i18n/locales/en.json'
import type { AttachmentLimits } from '@/services/api/types'
import type { PendingAttachment } from '@/services/chatAttachments'
import { AttachmentTray } from './AttachmentControls'
import { FileName } from './FileName'
import { splitFileName } from './format'
import { MessageFiles } from './MessageFiles'
import { serialReads, type AttachmentState } from './state'

// A long file name in a chat chip is cut in its middle: the last letters and the extension stay in view, in a part that
// does not shrink, and the whole name is the chip's text and its tooltip.

const LONG = `e2e-qa-codex-${'a'.repeat(102)}.yaml`
const LIMITS: AttachmentLimits = {
  maxImages: 8, maxImageMB: 20, imageMaxEdge: 2576, maxTextFiles: 10, maxTextFileMB: 2, maxTextChars: 200000,
  maxRequestMB: 25, resendTurns: 0,
}

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
const render = (element: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, element))
const text = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&')
// the part of a name that stays in view, as the chip draws it
const kept = (html: string) => /<span class="shrink-0 whitespace-pre">([^<]*)<\/span>/.exec(html)?.[1]

describe('a file name in a chat chip', () => {
  it.each([
    [LONG, 'aaaa.yaml'],
    ['app.log', 'app.log'],
    ['archive.tar.gz', '.tar.gz'],
    ['README', 'ADME'],
    ['.env', '.env'],
    ['notes.from-the-incident-review-of-december', 'mber'],
  ])('%s keeps %s in view', (name, tail) => {
    const [head, end] = splitFileName(name)
    expect(end).toBe(tail)
    expect(head + end).toBe(name)
  })

  it('draws the start as the part that gives way and the end as the part that stays, with the whole name as its tooltip', () => {
    const html = renderToStaticMarkup(createElement(FileName, { name: LONG }))
    expect(html).toContain(`title="${LONG}"`)
    expect(html).toContain('class="overflow-hidden text-ellipsis whitespace-pre"')
    expect(kept(html)).toBe('aaaa.yaml')
    expect(text(html)).toBe(LONG)
  })

  it('is how the input chip and a sent question draw a name', () => {
    const file: PendingAttachment = { id: 'f1', kind: 'text', name: LONG, mediaType: 'text/yaml', data: 'YTogMQo=', bytes: 5, lines: 1 }
    const reads = serialReads(() => {})
    const state = {
      items: [file], setItems: () => {}, refusals: [], setRefusals: () => {}, latest: () => [file], clear: () => {},
      reading: false, busy: () => false, queue: reads.queue, question: () => 0,
    } as AttachmentState
    const tray = render(createElement(AttachmentTray, { limits: LIMITS, state, target: { current: null } }))
    expect(kept(tray)).toBe('aaaa.yaml')
    expect(tray).toContain(`aria-label="Remove ${LONG}"`)
    expect(text(/<li[^>]*data-testid="chat-attachment-chip"[\s\S]*?<\/li>/.exec(tray)![0])).toContain(LONG)

    const sent = render(createElement(MessageFiles, { files: [{ sha12: 'abcdef012345', kind: 'text', name: LONG, detail: '1 lines' }] }))
    expect(kept(sent)).toBe('aaaa.yaml')
    expect(sent).toContain(`title="${LONG}"`)
  })
})
