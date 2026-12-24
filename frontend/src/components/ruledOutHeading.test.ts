import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { ChatAnswerMarkdown } from './ChatAnswerMarkdown'
import { MessageList } from './FloatingAIChat/MessageList'

// A cause answer's ruled-out hypotheses come under a heading ai-service writes in the question's language (a bold line,
// cause_ledger._HEAD), or under a heading the model wrote. The screen draws that heading in the console's language and
// draws a heading that is only a hypothesis id as text; the model's own sentences, and the answer's text, stay as they are.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})
afterEach(async () => {
  await i18n.changeLanguage('en')
})

const EN_LABEL = en.aiChat.ruledOut
const KO_LABEL = ko.aiChat.ruledOut
const LINE = '- `ConfigMap/ns-1/app-1-config`: The restarts come from an image pull failure. (timeline, call 2)'
const answer = (head: string) => `The config file is missing [call 3].\n\n${head}\n${LINE}\n`

const drawn = async (content: string, language: 'en' | 'ko') => {
  await i18n.changeLanguage(language)
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ChatAnswerMarkdown, { content })))
}

describe("the heading of a cause answer's ruled-out hypotheses", () => {
  it('is in each language the bold line ai-service writes in that language', () => {
    const ledger = readFileSync(join(process.cwd(), '..', 'services/ai-service/app/services/ai/cause_ledger.py'), 'utf8')
    const head = /^_HEAD = \{False: "\*\*(.+?)\*\*", True: "\*\*(.+?)\*\*"\}$/m.exec(ledger)
    expect(head, 'cause_ledger._HEAD').toBeTruthy()
    expect([head![1], head![2]]).toEqual([EN_LABEL, KO_LABEL])
  })

  it.each([
    ['Korean, on an English screen', `**${KO_LABEL}**`, 'en', `<h4>${EN_LABEL}</h4>`],
    ['English, on a Korean screen', `**${EN_LABEL}**`, 'ko', `<h4>${KO_LABEL}</h4>`],
    ['Korean, on a Korean screen', `**${KO_LABEL}**`, 'ko', `<h4>${KO_LABEL}</h4>`],
  ])("written by the server in %s is a heading in the screen's language", async (_name, head, language, heading) => {
    const html = await drawn(answer(head), language as 'en' | 'ko')
    expect(html).toContain(heading)
    expect(html).not.toContain('<strong>')
    // the model's sentence and the server's call line are as written
    expect(html).toContain('<li><code>ConfigMap/ns-1/app-1-config</code>: The restarts come from an image pull failure. (timeline, call 2)</li>')
  })

  it.each([
    ['#### Excluded hypotheses', `<h4>${KO_LABEL}</h4>`],
    ['### Ruled-out hypotheses:', `<h3>${KO_LABEL}</h3>`],
  ])('a heading the model wrote for them (%s) is the same heading', async (written, heading) => {
    const html = await drawn(`The config file is missing.\n\n${written}\n\n- The pod cannot be scheduled.\n`, 'ko')
    expect(html).toContain(heading)
    expect(html).toContain('<li>The pod cannot be scheduled.</li>')
  })

  it('a heading that is only a hypothesis id is drawn as text, and the id in a sentence stays', async () => {
    const html = await drawn('#### h4\n\nTool results so far establish the failure path, but h4 is still blocked.\n', 'ko')
    expect(html).not.toContain('<h4>')
    expect(html).toContain('<p>h4</p>')
    expect(html).toContain('<p>Tool results so far establish the failure path, but h4 is still blocked.</p>')
  })

  it('bold words of a sentence and other headings stay as written', async () => {
    const html = await drawn('## Cause\n\nThe DNS idea was **ruled out** by call 3.\n\n**Ruled out** because the logs show no lookup.\n', 'ko')
    expect(html).toContain('<h2>Cause</h2>')
    expect(html).toContain('<strong>ruled out</strong> by call 3.')
    expect(html).toContain('<strong>Ruled out</strong> because the logs show no lookup.')
  })

  it("is the floating chat's heading too", async () => {
    await i18n.changeLanguage('ko')
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n },
      createElement(MessageList, { messages: [{ role: 'assistant', content: answer(`**${EN_LABEL}**`) }] })))
    expect(html).toContain(`<h4>${KO_LABEL}</h4>`)
  })
})
