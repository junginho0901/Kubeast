// A question as both chats draw it: what was typed, line breaks included, and below it the files the server's lines name
// (chart ai.attachments). A question with no such lines is the one paragraph it always was.

import { splitQuestion } from '@/services/chatAttachments'
import { MessageFiles } from './MessageFiles'

export function UserQuestion({ content, className, testId }: { content: string; className: string; testId?: string }) {
  const { text, files } = splitQuestion(content)
  return (
    <>
      <p className={className} data-testid={testId}>
        {text}
      </p>
      {files.length > 0 && <MessageFiles files={files} />}
    </>
  )
}
