import { memo, useMemo, type KeyboardEvent } from 'react'
import { inTextField, isToolBlockKey, NEXT_KEY, nextToolBlock, visibleToolButtons } from '@/utils/toolBlockKeys'
import ReactMarkdown, { type Options } from 'react-markdown'
import { useTranslation } from 'react-i18next'
import { CHAT_MARKDOWN, revealPlaceholders, ruledOutHeadings } from '@/components/chatMarkdown'
import { answerChunks } from '@/services/chatTextUtils'
import type { MaskValues } from '@/services/maskValues'

// A piece of an answer: parsed when its letters change and not when the letters after it do. With values, the answer's
// placeholders are drawn as the values the person who asked may read (services/maskValues). The heading of a cause
// answer's ruled-out hypotheses is drawn in the console's language (chatMarkdown ruledOutHeadings).
export const AnswerChunk = memo(function AnswerChunk({ text, values }: { text: string; values?: MaskValues | null }) {
  const { t } = useTranslation()
  const ruledOut = t('aiChat.ruledOut', { defaultValue: 'Ruled out' })
  const rehypePlugins = useMemo<Options['rehypePlugins']>(
    () => (values
      ? [...CHAT_MARKDOWN.rehypePlugins, [ruledOutHeadings, ruledOut], [revealPlaceholders, values]]
      : [...CHAT_MARKDOWN.rehypePlugins, [ruledOutHeadings, ruledOut]]),
    [values, ruledOut],
  )
  return <ReactMarkdown {...CHAT_MARKDOWN} rehypePlugins={rehypePlugins}>{text}</ReactMarkdown>
})

// A chat answer as elements, in both chats. An answer on its way is drawn every few milliseconds and parsing all of it
// takes longer than that past some thousand letters. Keyed by position, so a tool block stays open as what follows it comes.
export function ChatAnswerMarkdown({ content, values }: { content: string; values?: MaskValues | null }) {
  const chunks = useMemo(() => answerChunks(content), [content])
  // the blank lines under a piece end it as what follows does in the whole, where an open fence would not take them in
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!isToolBlockKey(e) || inTextField(e.target)) return
    const buttons = visibleToolButtons(e.currentTarget)
    const target = nextToolBlock(buttons.length, buttons.findIndex((b) => b === document.activeElement), e.key === NEXT_KEY ? 1 : -1)
    if (target === null) return
    e.preventDefault()
    buttons[target].focus()
  }
  // display: contents keeps the answer's layout as it was; the wrapper is only where the keys are heard
  return (
    <div className="contents" onKeyDown={onKeyDown}>
      {chunks.map((text, position) => <AnswerChunk key={position} text={position < chunks.length - 1 ? text.trimEnd() : text} values={values} />)}
    </div>
  )
}
