// A saved question's files (chart ai.attachments): one chip per line the server wrote (services/chatAttachments
// splitQuestion), and, for the files this tab does not hold, that only the tab that sent them keeps them.

import { useTranslation } from 'react-i18next'
import { FileText, Image as ImageIcon } from '@/components/ui/icons'
import { ValueChip } from '@/components/ui/ValueChip'
import { keptFile, type MarkedFile } from '@/services/chatAttachments'
import { FileName } from './FileName'

export function MessageFiles({ files }: { files: MarkedFile[] }) {
  const { t } = useTranslation()
  if (files.length === 0) return null
  const missing = files.some((f) => !keptFile(f.sha12))
  return (
    <div className="mt-1.5 flex flex-col gap-1" data-testid="chat-message-files">
      <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
        {files.map((f) => {
          const detail = f.kind === 'text' && /^[0-9]+ lines$/.test(f.detail)
            ? t('aiChat.attachments.lines', { count: Number(f.detail.split(' ')[0]), defaultValue: '{{count}} lines' })
            : f.detail
          const kept = keptFile(f.sha12)
          return (
            <li key={f.sha12} className="flex min-w-0 max-w-full">
              <ValueChip data-testid="chat-message-file" data-kept={kept ? 'true' : 'false'} className="min-w-0 max-w-full gap-1">
                {f.kind !== 'image'
                  ? <FileText className="h-3.5 w-3.5 shrink-0" aria-label={t('aiChat.attachments.file', { defaultValue: 'File' })} />
                  : kept
                    ? <img src={`data:${kept.mediaType};base64,${kept.data}`} alt={t('aiChat.attachments.image', { defaultValue: 'Image' })} className="h-6 w-6 shrink-0 rounded-sm object-cover" data-testid="chat-message-thumbnail" />
                    : <ImageIcon className="h-3.5 w-3.5 shrink-0" aria-label={t('aiChat.attachments.image', { defaultValue: 'Image' })} />}
                <FileName name={f.name} />
                {detail && <span className="opacity-75">· {detail}</span>}
              </ValueChip>
            </li>
          )
        })}
      </ul>
      {missing && (
        <p className="m-0 text-xs opacity-75" data-testid="chat-message-files-not-kept">
          {t('aiChat.attachments.notKept', {
            defaultValue: 'Only the browser tab that sent these files keeps them; they are not sent again from here.',
          })}
        </p>
      )}
    </div>
  )
}
