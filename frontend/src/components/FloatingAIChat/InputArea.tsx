import { Suspense, useEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, Send, Square } from '@/components/ui/icons'
import { IconButton } from '@/components/ui/IconButton'
import { Textarea } from '@/components/ui/TextField'
import { useAutoGrowTextarea, useChatTextareaKeys } from '@/hooks/useChatTextarea'
import type { AttachmentLimits } from '@/services/api/types'
import { LazyAttachButton, LazyAttachmentTray, maySend, type AttachmentState } from '@/components/ChatAttachments/state'
import { withDraft } from './inputDraft'

interface InputAreaProps {
  /** chart ai.attachments on: the question's files (a button, paste and drop, chips above the input) */
  attachments?: { limits: AttachmentLimits; state: AttachmentState }
  /** the textarea, which the panel focuses when it opens */
  inputRef: RefObject<HTMLTextAreaElement | null>
  /** false (or a promise of it): the question was not sent, so it goes back in the box */
  onSubmit: (message: string) => unknown
  onStop: () => void
  isStreaming: boolean
  disabled?: boolean
  /** 대화가 있으면 입력칸 왼쪽에 "새 대화" — 닫기(X)와 떨어진 자리 */
  onNewChat?: () => void
  /** a question sent without the box (a suggestion) that was not sent: each new object puts its text in an empty box */
  back?: { text: string } | null
  /** a draft asked for from outside the window: it starts the box when the window opens with it, and a later one goes in an empty box or under the text there; never sent */
  draft?: { text: string } | null
}

/**
 * 질문 입력 영역. 엔터로 전송, Shift+Enter 줄바꿈, 스트리밍 중엔 중지 버튼 표시.
 */
export function InputArea({ inputRef: ref, onSubmit, onStop, isStreaming, disabled, onNewChat, attachments, back, draft }: InputAreaProps) {
  const { t } = useTranslation()
  const [value, setValue] = useState(draft?.text ?? '')
  const draftSeen = useRef(draft)
  useEffect(() => {
    if (draft && draft !== draftSeen.current) setValue((now) => withDraft(now, draft.text))
    draftSeen.current = draft
  }, [draft])
  const box = useRef<HTMLDivElement>(null)
  // one given before this input was drawn is not put back again
  const backSeen = useRef(back)
  useEffect(() => {
    if (back && back !== backSeen.current) setValue((now) => now || back.text)
    backSeen.current = back
  }, [back])
  // files still being read: the question waits for them
  const reading = attachments?.state.reading ?? false
  useAutoGrowTextarea(ref, value, 128)

  const handleSubmit = (e?: FormEvent) => {
    e?.preventDefault()
    const trimmed = value.trim()
    if (!maySend(trimmed, isStreaming || !!disabled, reading)) return
    const sent = onSubmit(trimmed)
    setValue('')
    void Promise.resolve(sent).then((ok) => {
      if (ok === false) setValue((now) => now || trimmed)
    })
  }

  const keys = useChatTextareaKeys(ref, setValue, () => handleSubmit())

  const form = (
    <form
      onSubmit={handleSubmit}
      className={attachments ? 'flex items-end gap-2 px-3 py-2' : 'flex items-end gap-2 border-t border-stroke-neutral-subtle bg-bg-layer-basement/60 px-3 py-2'}
    >
      {onNewChat && (
        <IconButton
          data-testid="floating-new-chat"
          onClick={() => {
            onNewChat()
            ref.current?.focus()
          }}
          disabled={isStreaming}
          hitArea
          aria-label={t('aiChat.newChat', { defaultValue: 'New chat' })}
          title={t('aiChat.newChat', { defaultValue: 'New chat' })}
          icon={<Plus className="h-4 w-4" />}
        />
      )}
      {attachments && (
        <Suspense fallback={null}>
          <LazyAttachButton limits={attachments.limits} state={attachments.state} disabled={isStreaming || disabled} inputRef={ref} />
        </Suspense>
      )}
      <Textarea
        ref={ref}
        data-testid="floating-chat-input"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={keys.onKeyDown}
        onCompositionEnd={keys.onCompositionEnd}
        placeholder={t('floatingChat.inputPlaceholder', { defaultValue: 'Ask about this page…' })}
        rows={1}
        // read-only, not disabled, while the conversation is made: a disabled field drops the focus to the page (WCAG 2.4.3)
        readOnly={disabled}
        aria-disabled={disabled || undefined}
        className="min-h-10 min-w-0 flex-1 resize-none aria-disabled:opacity-50"
      />
      {isStreaming ? (
        <IconButton
          onClick={onStop}
          variant="criticalSolid"
          size="small"
          hitArea
          data-testid="floating-chat-stop"
          aria-label={t('floatingChat.stopAriaLabel', { defaultValue: 'Stop' })}
          title={t('floatingChat.stopAriaLabel', { defaultValue: 'Stop' })}
          icon={<Square className="h-4 w-4" />}
        />
      ) : (
        <IconButton
          type="submit"
          disabled={!maySend(value, !!disabled, reading)}
          variant="brandSolid"
          size="small"
          hitArea
          aria-label={t('floatingChat.sendAriaLabel', { defaultValue: 'Send' })}
          title={t('floatingChat.sendAriaLabel', { defaultValue: 'Send' })}
          icon={<Send className="h-4 w-4" />}
        />
      )}
    </form>
  )

  if (!attachments) return form
  return (
    <div ref={box} className="border-t border-stroke-neutral-subtle bg-bg-layer-basement/60">
      <Suspense fallback={null}>
        <LazyAttachmentTray limits={attachments.limits} state={attachments.state} disabled={isStreaming || disabled} inputRef={ref} target={box} />
      </Suspense>
      {form}
    </div>
  )
}
