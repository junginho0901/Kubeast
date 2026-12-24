import { Fragment, memo, useState, type ReactNode } from 'react'
import { Check, Copy, X } from 'lucide-react'
import { copyText } from '@/utils/clipboard'
import { useTranslation } from 'react-i18next'
import { stripToolDetails } from '@/services/chatTextUtils'
import { ChatCalls, ChatCharts } from '@/components/ChatChart'
import { ChatExploreLinks } from '@/components/ChatExploreLinks'
import { AnswerFeedback } from '@/components/AnswerFeedback'
import { onToolBlockKey } from '@/utils/toolBlockKeys'
import { fallbackText, type TurnUsage } from '@/utils/turnUsage'
import { ChatAnswerMarkdown } from '@/components/ChatAnswerMarkdown'
import { maskValuesOf, type MaskValues } from '@/services/maskValues'
import { UserQuestion } from '@/components/ChatAttachments/UserQuestion'
import { answerCluster, ChatAnswerClusterContext } from '@/contexts/ChatAnswerClusterContext'

export interface DisplayMessage {
  // 'error' = why a turn failed, in its place under that turn
  role: 'user' | 'assistant' | 'error'
  // an answer still coming: '' before its first letter
  content: string
  pending?: boolean
  // an answer that waits for its turn before its first letter (chatStreamManager's queued)
  queued?: boolean
  // the tool calls so far: the graphs the AI asked to show come from here, as soon as their results come
  toolCalls?: unknown[]
  // a saved answer that ended by an error (its usage says so): what came before the error
  failed?: boolean
  // a saved message's id, and the values behind the answer's placeholders while it is the stream's (services/maskValues)
  id?: number
  maskValues?: MaskValues | null
  // a saved answer's turn usage (messages.usage): the fallback line reads it
  usage?: TurnUsage | null
  // a saved message's time: the moment its graphs and reads were captured
  createdAt?: string
}

interface MessageListProps {
  messages: DisplayMessage[]
  // the saved conversation: with it a saved answer gets the good and bad marks (none without one)
  sessionId?: string | null
  /** 메시지가 없을 때 리스트 영역에 끼워 넣을 노드 (예: 추천 질문) */
  emptyExtras?: ReactNode
}

/**
 * 플로팅 채팅 패널의 메시지 리스트 (스크롤·"맨 아래로"는 ChatPanel 의 useStickToBottom).
 *
 * - assistant 메시지는 Kubeast 아이콘과 함께 react-markdown 으로 렌더, `<a>` 는 `MarkdownLink` 로 교체
 *   → `kubest://` 링크 클릭 시 리소스 상세 드로어 자동 오픈
 * - 답의 첫 글자 전에는 AI 채팅과 같은 점 세 개
 * - 끝난 답은 말풍선 오른쪽 아래 바깥에 작은 복사 아이콘 (토큰 줄은 두지 않음)
 * - keyed by position, as AI Chat's bubbles: an answer as it came and its saved copy are one bubble, so nothing redraws
 *   and an open tool block stays open when it ends
 */
export function MessageList({ messages, emptyExtras, sessionId }: MessageListProps) {
  const { t } = useTranslation()

  if (messages.length === 0) {
    return (
      <div className="flex h-full flex-col">
        <div className="flex flex-1 flex-col items-center justify-center px-6 py-6 text-center text-sm text-slate-500">
          <p>{t('floatingChat.emptyHint', { defaultValue: 'Ask a question about the current page.' })}</p>
          <p className="mt-1 text-xs">
            {t('floatingChat.emptyExamples', {
              defaultValue: 'e.g. "What\'s this?", "Any issues?", "Why is this?"',
            })}
          </p>
        </div>
        {emptyExtras}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3 px-4 py-4">
      {messages.map((msg, position) => (msg.role === 'error' ? (
        <div key={position} className="rounded-md border border-red-700/50 bg-red-900/20 px-3 py-2 text-xs text-red-300">
          {msg.content}
        </div>
      ) : (
        <Fragment key={position}>
          <MessageBubble role={msg.role} content={msg.content} pending={msg.pending} queued={msg.queued} toolCalls={msg.toolCalls}
            values={msg.maskValues ?? maskValuesOf(msg.id)} usage={msg.usage} id={msg.id} sessionId={sessionId} createdAt={msg.createdAt} />
          {/* the error itself is not saved: once this page is read again, this is what is left of it */}
          {msg.failed && messages[position + 1]?.role !== 'error' && (
            <div className="rounded-md border border-red-700/50 bg-red-900/20 px-3 py-2 text-xs text-red-300" data-testid="floating-answer-failed">
              {t('aiChat.turnUsage.failedTitle', { defaultValue: 'The answer ended here because of an error. What came before it is kept.' })}
            </div>
          )}
        </Fragment>
      )))}
    </div>
  )
}

interface MessageBubbleProps {
  role: 'user' | 'assistant'
  content: string
  pending?: boolean
  queued?: boolean
  toolCalls?: unknown[]
  values?: MaskValues | null
  usage?: TurnUsage | null
  id?: number
  sessionId?: string | null
  createdAt?: string
}

// memo: while an answer comes the list is drawn every few milliseconds, and the bubbles above it have not changed.
const MessageBubble = memo(function MessageBubble({ role, content, pending, queued, toolCalls, values, usage, id, sessionId, createdAt }: MessageBubbleProps) {
  const { t } = useTranslation()
  if (role === 'user') {
    return (
      <div className="flex justify-end">
        <div className={`max-w-[85%] rounded-lg bg-slate-700 px-3 py-2 text-sm text-ink ${pending ? 'opacity-90' : ''}`}>
          <UserQuestion content={content} className="whitespace-pre-wrap wrap-break-word" />
        </div>
      </div>
    )
  }
  return (
    <div className="flex items-end gap-1.5" data-testid="floating-answer">
      <img src="/icon.svg" alt="" className="mb-auto mt-1 h-5 w-5 shrink-0" data-testid="floating-assistant-avatar" />
      <div className={`min-w-0 max-w-[80%] rounded-lg bg-slate-800 px-3 py-2 text-sm text-slate-100 ${pending ? 'opacity-90' : ''}`}>
        {content ? (
          <div onKeyDown={onToolBlockKey} className="chat-md floating-md prose prose-invert prose-sm max-w-none wrap-break-word">
            <ChatAnswerClusterContext.Provider value={answerCluster(toolCalls)}>
              <ChatAnswerMarkdown content={content} values={values} />
            </ChatAnswerClusterContext.Provider>
            <ChatCharts toolCalls={toolCalls} capturedAt={createdAt} />
            <ChatCalls toolCalls={toolCalls} capturedAt={createdAt} />
            <ChatExploreLinks toolCalls={toolCalls} />
            {!pending && fallbackText(t, usage) && (
              <p className="not-prose mt-2 text-[11px] text-slate-400" data-testid="floating-fallback">{fallbackText(t, usage)}</p>
            )}
            {!pending && typeof id === 'number' && !!sessionId && !sessionId.startsWith('temp:') && (
              <div className="not-prose mt-2"><AnswerFeedback sessionId={sessionId} messageId={id} /></div>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-2 py-1" data-testid="floating-waiting">
            <div className="h-2 w-2 animate-bounce motion-reduce:animate-none rounded-full bg-slate-400" />
            <div className="h-2 w-2 animate-bounce motion-reduce:animate-none rounded-full bg-slate-400" style={{ animationDelay: '0.1s' }} />
            <div className="h-2 w-2 animate-bounce motion-reduce:animate-none rounded-full bg-slate-400" style={{ animationDelay: '0.2s' }} />
            {queued && (
              <span className="text-xs text-slate-400" role="status" data-testid="floating-waiting-turn">
                {t('aiChat.waitingTurn', { defaultValue: 'Waiting for a turn — another question is running' })}
              </span>
            )}
          </div>
        )}
      </div>
      {!pending && content ? <CopyAnswer content={content} /> : null}
    </div>
  )
})

// The finished answer's copy control, in the empty space at the bubble's bottom right: faint until pointed at, a
// Copied (or Not copied) beside it until the next press; it fades in where it stands when the answer ends.
function CopyAnswer({ content }: { content: string }) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState<boolean | null>(null)
  const label = copied
    ? t('floatingChat.copied', { defaultValue: 'Copied' })
    : copied === false ? t('common.notCopied', { defaultValue: 'Not copied' }) : t('floatingChat.copy', { defaultValue: 'Copy' })
  return (
    <>
    <button
      type="button"
      onClick={async () => {
        // the result stays until the next press, as a pressed button's result does on every screen
        setCopied(await copyText(stripToolDetails(content)))
      }}
      aria-label={label}
      title={label}
      data-testid="floating-copy"
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 opacity-50 transition-opacity duration-200 hover:bg-slate-800 hover:text-slate-200 hover:opacity-100 focus-visible:opacity-100 motion-reduce:transition-none starting:opacity-0 hit-area-40"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : copied === false ? <X className="h-3.5 w-3.5 text-red-400" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
    {copied !== null && (
      <span role="status" data-testid="floating-copy-result" className={`text-[10px] ${copied ? 'text-emerald-300' : 'text-red-400'}`}>{label}</span>
    )}
    </>
  )
}
