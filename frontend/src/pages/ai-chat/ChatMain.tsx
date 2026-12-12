import { useEffect, useMemo, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { answerNotesKey } from '@/hooks/useAnswerNotes'
import type { TFunction } from 'i18next'
import type { SessionDetail } from '@/services/api/types'
import type { Message } from './types'
import type { ExportOutcome } from './exportToolCalls'
import { ChatWelcome } from './ChatWelcome'
import { MessageInput } from './MessageInput'
import { MessagesList } from './MessagesList'
import { ContextNoteLine } from './ContextNoteLine'
import type { ContextNote } from '@/services/chatStreamManager'
import { ChatHeader } from './ChatHeader'
import { useAIChat } from './AIChatContext'
import { ActionFailure } from '@/components/ActionFailure'
import type { CopyResult } from './hooks/useMessageActions'
import type { AttachmentLimits } from '@/services/api/types'
import type { AttachmentState } from '@/components/ChatAttachments/state'

// AIChat 우측 패널 — Header / (Welcome | MessagesList) / MessageInput.
// 메시지 0개 + selectedSession 없거나 임시 일 때 welcome 화면, 아니면 messages 리스트.

const isTempSessionId = (id: string | null) => typeof id === 'string' && id.startsWith('temp:')

interface Props {
  sessionDetail?: SessionDetail
  isStreaming: boolean
  copyResult: CopyResult | null
  onCopy: (message: Message, key: string) => void
  onDownloadJson: (message: Message) => Promise<ExportOutcome>
  onSend: (q?: string) => void
  onStop: () => void
  // why the stopped answer was not saved (it stays on screen, but not in the conversation)
  stopSaveFailure?: unknown
  // why the question back in the input was not sent, when it came back on opening its conversation
  notSentReason?: string | null
  // chart ai.attachments on: the question's files
  attachments?: { limits: AttachmentLimits; state: AttachmentState }
  // what the server said of the context after this conversation's last turn (a share of the model's context, a summary made)
  contextNote?: ContextNote | null
  t: TFunction
}

export function ChatMain({
  sessionDetail,
  isStreaming,
  copyResult,
  onCopy,
  onDownloadJson,
  onSend,
  onStop,
  stopSaveFailure = null,
  notSentReason = null,
  attachments,
  contextNote = null,
  t,
}: Props) {
  const { messages, input, setInput, selectedSessionId } = useAIChat()

  // an answer just ended: its marks are none yet and the summary may have moved, so the notes are read again
  const queryClient = useQueryClient()
  const wasStreaming = useRef(isStreaming)
  useEffect(() => {
    if (wasStreaming.current && !isStreaming && selectedSessionId) {
      void queryClient.invalidateQueries({ queryKey: answerNotesKey(selectedSessionId) })
    }
    wasStreaming.current = isStreaming
  }, [isStreaming, selectedSessionId, queryClient])

  const quickQuestions = useMemo(
    () => (t('aiChat.quickQuestions', { returnObjects: true }) as string[]) || [],
    [t],
  )

  return (
    <div className="min-w-0 min-h-0 flex-1 flex flex-col">
      <ChatHeader />

      {messages.length === 0 && (!selectedSessionId || isTempSessionId(selectedSessionId)) ? (
        <ChatWelcome
          emptyTitle={t('aiChat.emptyTitle')}
          emptySubtitle={t('aiChat.emptySubtitle')}
          questions={quickQuestions}
          onSelectQuestion={(q) => onSend(q)}
        />
      ) : (
        <MessagesList
          sessionDetail={sessionDetail}
          copyResult={copyResult}
          onCopy={onCopy}
          onDownloadJson={onDownloadJson}
          t={t}
        />
      )}

      <ContextNoteLine note={contextNote} t={t} />
      <ActionFailure error={stopSaveFailure} action="save" testId="chat-stop-save-error" className="px-6 pb-2" />
      {notSentReason && (
        <p role="alert" data-testid="chat-not-sent" className="px-6 pb-2 text-sm text-notice-text-failed break-words">
          {t('aiChat.notSent', { reason: notSentReason, defaultValue: 'Not sent: {{reason}}' })}
        </p>
      )}
      <MessageInput
        value={input}
        onChange={setInput}
        onSubmit={() => onSend()}
        onStop={onStop}
        isStreaming={isStreaming}
        placeholder={t('aiChat.inputPlaceholder')}
        sendLabel={t('aiChat.send')}
        stopLabel={t('aiChat.stop')}
        attachments={attachments}
      />
    </div>
  )
}
