import { memo, useState } from 'react'
import { User, Check, Copy } from '@/components/ui/icons'
import { fallbackText, turnUsageText } from '@/utils/turnUsage'
import { AnswerFeedback } from '@/components/AnswerFeedback'
import { ActionButton } from '@/components/ui/ActionButton'
import { Box } from '@/components/ui/Box'
import { Card } from '@/components/ui/Card'
import { onToolBlockKey } from '@/utils/toolBlockKeys'
import type { TFunction } from 'i18next'
import type { Message } from './types'
import type { ExportOutcome } from './exportToolCalls'
import { ActionFailure } from '@/components/ActionFailure'
import { truncateToolResultsInContent } from './messageContent'
import { ApprovalCard } from './ApprovalCard'
import { ChatDashboardPlans } from '@/components/DashboardPlanTable'
import { ChatCalls, ChatCharts } from '@/components/ChatChart'
import { ChatExploreLinks } from '@/components/ChatExploreLinks'
import { ChatAnswerMarkdown } from '@/components/ChatAnswerMarkdown'
import { maskValuesOf } from '@/services/maskValues'
import { UserQuestion } from '@/components/ChatAttachments/UserQuestion'
import { answerCluster, ChatAnswerClusterContext } from '@/contexts/ChatAnswerClusterContext'
import type { CopyResult } from './hooks/useMessageActions'
import BrandIcon from '@/components/BrandIcon'

// 단일 메시지 말풍선 — user / assistant(Kubeast 아이콘) 아바타 + 콘텐츠 + 답변 대기 중인 로딩 점 +
// (assistant 의 경우) 아래쪽 사용량 / Copy / Download ZIP 줄. 그 줄은 답이 나오는 동안 닫혀 있다가
// 끝나거나 멈추면 공간이 열리고(그리드 행 0fr → 1fr) 내용이 그 자리에서 서서히 나타난다.

interface Props {
  message: Message
  idx: number
  copyResult: CopyResult | null
  onCopy: (message: Message, key: string) => void
  onDownloadJson: (message: Message) => Promise<ExportOutcome>
  t: TFunction
  // the saved conversation this answer is in: with it a saved answer gets the good and bad marks
  sessionId?: string | null
}

// memo: while an answer comes the list is drawn every few milliseconds, and the bubbles above it have not changed.
export const MessageBubble = memo(function MessageBubble({ message, idx, copyResult, onCopy, onDownloadJson, t, sessionId }: Props) {
  const messageKey = message.id != null ? `db-${message.id}` : `tmp-${idx}`
  const settled = message.role === 'assistant' && !message.isTemporary
  const showCopyButton = settled && Boolean(message.content)
  const usage = message.role === 'assistant' && !message.isTemporary ? turnUsageText(t, message.usage) : null
  const fallback = settled ? fallbackText(t, message.usage) : null
  const markable = settled && typeof message.id === 'number' && !!sessionId && !sessionId.startsWith('temp:')
  const isCopied = copyResult?.key === messageKey && copyResult.ok
  const notCopied = copyResult?.key === messageKey && !copyResult.ok
  // the ZIP being made, then what came of it until the next press: why none was made, or that some results are cut
  const [zip, setZip] = useState<{ busy: boolean; outcome: ExportOutcome | null }>({ busy: false, outcome: null })
  const Bubble = message.role === 'user' ? Box : Card
  return (
    <div data-testid="chat-message" data-message-role={message.role} className={`flex gap-3 p-4 sm:p-5 ${message.role === 'user' ? 'flex-row-reverse' : ''}`}>
      {message.role === 'user' ? (
        <div className="shrink-0 w-8 h-8 rounded-full flex items-center justify-center bg-bg-neutral-weak">
          <User className="w-5 h-5 text-fg-neutral-muted" />
        </div>
      ) : (
        <BrandIcon className="shrink-0 w-8 h-8" data-testid="assistant-avatar" />
      )}
      <Bubble
        onKeyDown={onToolBlockKey}
        className={`min-w-0 flex-1 p-4 prose prose-invert prose-sm max-w-3xl overflow-x-auto text-fg-neutral ${
          message.role === 'user' ? 'bg-bg-brand-solid/15 border border-fg-brand' : 'text-article-body'
        }`}
      >
        {(() => {
          const hasContent = message.content && message.content.length > 0

          if (hasContent) {
            const hasToolCalls = message.content.includes('🔧') || message.content.includes('<summary>🔧')
            const isWaitingForAnswer =
              message.isTemporary &&
              message.role === 'assistant' &&
              (message.streamingPhase === 'waiting' || message.streamingPhase === 'tools')

            return (
              <>
                {message.role === 'user' ? (
                  // what was typed, line breaks included (markdown would join Shift+Enter lines), and the files it carried
                  <UserQuestion content={message.content} className="m-0 whitespace-pre-wrap wrap-break-word" testId="user-message-text" />
                ) : (
                  // the values behind its placeholders for the person who asked: the stream's, then by the saved message
                  <ChatAnswerClusterContext.Provider value={answerCluster(message.toolCalls)}>
                    <ChatAnswerMarkdown content={truncateToolResultsInContent(message.content)} values={message.maskValues ?? maskValuesOf(message.id)} />
                  </ChatAnswerClusterContext.Provider>
                )}
                {message.role === 'assistant' && <ChatCharts toolCalls={message.toolCalls} capturedAt={message.createdAt} />}
                {message.role === 'assistant' && <ChatCalls toolCalls={message.toolCalls} capturedAt={message.createdAt} />}
                {message.role === 'assistant' && <ChatExploreLinks toolCalls={message.toolCalls} />}
                {message.role === 'assistant' && <ChatDashboardPlans toolCalls={message.toolCalls} />}
                {message.role === 'assistant' &&
                  (message.toolCalls || [])
                    .filter((tc: any) => tc && tc.approval_id)
                    .map((tc: any) => (
                      <ApprovalCard
                        key={String(tc.approval_id)}
                        approvalId={String(tc.approval_id)}
                        tool={String(tc.function || '')}
                        args={tc.args}
                        cluster={tc.cluster}
                        initialStatus={tc.approval_status}
                        plan={tc.plan}
                      />
                    ))}
                {hasToolCalls && isWaitingForAnswer && (
                  <div className="flex gap-2 items-center py-3 mt-4">
                    <div className="w-2 h-2 bg-bg-neutral-solid rounded-full animate-bounce motion-reduce:animate-none" />
                    <div
                      className="w-2 h-2 bg-bg-neutral-solid rounded-full animate-bounce motion-reduce:animate-none"
                      style={{ animationDelay: '0.1s' }}
                    />
                    <div
                      className="w-2 h-2 bg-bg-neutral-solid rounded-full animate-bounce motion-reduce:animate-none"
                      style={{ animationDelay: '0.2s' }}
                    />
                  </div>
                )}
              </>
            )
          } else if (message.role === 'assistant') {
            return (
              <div className="flex gap-2 items-center py-1">
                <div className="w-2 h-2 bg-bg-neutral-solid rounded-full animate-bounce motion-reduce:animate-none" />
                <div
                  className="w-2 h-2 bg-bg-neutral-solid rounded-full animate-bounce motion-reduce:animate-none"
                  style={{ animationDelay: '0.1s' }}
                />
                <div
                  className="w-2 h-2 bg-bg-neutral-solid rounded-full animate-bounce motion-reduce:animate-none"
                  style={{ animationDelay: '0.2s' }}
                />
                {message.isTemporary && message.queued && (
                  <span className="ml-1 text-sm text-fg-neutral-muted" role="status" data-testid="chat-waiting-turn">
                    {t('aiChat.waitingTurn', { defaultValue: 'Waiting for a turn: another question is running' })}
                  </span>
                )}
              </div>
            )
          }
          return null
        })()}
        {message.role === 'assistant' && (
          // closed while the answer comes; when it ends or stops the row's space opens, then its contents fade in
          <div
            className={`not-prose grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${
              settled ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
            }`}
            data-testid="message-actions-row"
          >
            <div className="min-h-0 overflow-hidden">
              {fallback && (
                <p className="mt-2 text-t1 text-fg-neutral-muted" data-testid="turn-fallback">{fallback}</p>
              )}
              <div
                className={`mt-3 flex min-h-7 flex-wrap justify-end gap-2 transition-opacity duration-200 ease-out motion-reduce:transition-none ${
                  settled ? 'opacity-100 delay-200 motion-reduce:delay-0' : 'opacity-0'
                }`}
                inert={!settled}
                data-testid="message-actions"
              >
                {usage && (
                  <span className="mr-auto self-center text-t1 text-fg-neutral-muted" title={usage.title} data-testid="turn-usage">
                    {usage.text}
                  </span>
                )}
                {markable && <AnswerFeedback sessionId={sessionId!} messageId={message.id!} />}
                {showCopyButton && (
                  <ActionButton
                    size="xsmall"
                    onClick={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      onCopy(message, messageKey)
                    }}
                    prefixIcon={isCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    title={isCopied ? t('aiChat.copied') : notCopied ? t('common.copyFailed') : t('aiChat.copyMessage')}
                    data-testid="chat-copy"
                  >
                    <span>{isCopied ? t('aiChat.copied') : notCopied ? t('common.notCopied') : t('aiChat.copyMessage')}</span>
                  </ActionButton>
                )}
                {message.content && message.toolCalls && message.toolCalls.length > 0 && (
                  <ActionButton
                    size="xsmall"
                    onClick={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      setZip({ busy: true, outcome: null })
                      void onDownloadJson(message).then((outcome) => setZip({ busy: false, outcome }))
                    }}
                    disabled={zip.busy}
                    loading={zip.busy}
                    data-testid="result-zip-download"
                  >
                    {t('aiChat.resultZipDownload')}
                  </ActionButton>
                )}
              </div>
              {zip.outcome?.kind === 'failed' && (
                <ActionFailure error={zip.outcome.error} action="download" testId="result-zip-failed" className="mt-1 text-right text-xs" />
              )}
              {zip.outcome?.kind === 'cut' && (
                <p className="mt-1 text-right text-xs text-fg-warning" data-testid="result-zip-cut">
                  {t('aiChat.resultZipCut')}
                </p>
              )}
            </div>
          </div>
        )}
      </Bubble>
    </div>
  )
})
