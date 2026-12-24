// The chat input's file controls (chart ai.attachments): a button that picks files, paste and drop on the input's box,
// and above the input a chip per file (a small picture for an image) with its remove button, a chip while one is read,
// one that says why a file was not taken, and the line that images are not masked. Loaded lazily (state.ts), so with the switch off none of this is fetched.

import { useEffect, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { CircleAlert, FileText, Paperclip } from '@/components/ui/icons'
import { Chip } from '@/components/ui/Chip'
import FilePicker from '@/components/ui/FilePicker'
import { ProgressCircle } from '@/components/ui/ProgressCircle'
import type { AttachmentLimits } from '@/services/api/types'
import { FileName } from './FileName'
import { formatBytes } from './format'
import { ACCEPT, addFiles, filesOf } from './readFiles'
import type { AttachmentState } from './state'

interface ControlProps {
  limits: AttachmentLimits
  state: AttachmentState
  disabled?: boolean
  // the textarea, which takes the focus back after a pick or a remove
  inputRef?: RefObject<HTMLTextAreaElement | null>
}

export function AttachButton({ limits, state, disabled, inputRef, variant = 'floating' }: ControlProps & { variant?: 'floating' | 'page' }) {
  const { t } = useTranslation()
  const label = t('aiChat.attachments.attach', { defaultValue: 'Attach files' })
  const hint = t('aiChat.attachments.attachHint', {
    defaultValue: 'Images (PNG, JPEG, WebP, GIF) and text files (.log .txt .yaml .yml .json .csv .md)',
  })
  return (
    <FilePicker
      variant="icon"
      testId="chat-attach"
      inputTestId="chat-attach-input"
      accept={ACCEPT}
      disabled={disabled}
      hitArea={variant === 'floating'}
      className={variant === 'page' ? 'h-[50px] w-[50px]' : undefined}
      label={label}
      title={`${label} — ${hint}`}
      icon={<Paperclip className="h-4 w-4" />}
      onFiles={(files) => { void addFiles(files, limits, state).then(() => inputRef?.current?.focus()) }}
    />
  )
}

const DRAG_OVER = ['outline-2', 'outline-dashed', '-outline-offset-2', 'outline-fg-brand', 'bg-bg-neutral-weak']

// Paste and drop of files on the input's box; text pasted stays the textarea's.
function useDropAndPaste(target: RefObject<HTMLElement | null>, limits: AttachmentLimits, state: AttachmentState, disabled?: boolean) {
  useEffect(() => {
    const el = target.current
    if (!el || disabled) return
    const onPaste = (e: ClipboardEvent) => {
      const files = filesOf(e.clipboardData)
      if (files.length === 0) return
      e.preventDefault()
      void addFiles(files, limits, state)
    }
    // the box says it takes the drop while files are over it
    const over = (on: boolean) => { for (const c of DRAG_OVER) el.classList.toggle(c, on) }
    const onDragOver = (e: DragEvent) => {
      if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return
      e.preventDefault()
      over(true)
    }
    const onDragLeave = (e: DragEvent) => {
      if (!el.contains(e.relatedTarget as Node | null)) over(false)
    }
    const onDrop = (e: DragEvent) => {
      over(false)
      const files = filesOf(e.dataTransfer)
      if (files.length === 0) return
      e.preventDefault()
      void addFiles(files, limits, state)
    }
    el.addEventListener('paste', onPaste)
    el.addEventListener('dragover', onDragOver)
    el.addEventListener('dragleave', onDragLeave)
    el.addEventListener('drop', onDrop)
    return () => {
      el.removeEventListener('paste', onPaste)
      el.removeEventListener('dragover', onDragOver)
      el.removeEventListener('dragleave', onDragLeave)
      over(false)
      el.removeEventListener('drop', onDrop)
    }
  }, [target, limits, state, disabled])
}

export function AttachmentTray({ limits, state, disabled, inputRef, target }: ControlProps & { target: RefObject<HTMLElement | null> }) {
  const { t } = useTranslation()
  useDropAndPaste(target, limits, state, disabled)
  const { items, refusals, reading, readingFiles = [] } = state
  if (items.length === 0 && refusals.length === 0 && !reading) return null
  const images = items.some((a) => a.kind === 'image')
  return (
    <div className="flex flex-col gap-1.5 px-3 pt-2" data-testid="chat-attachments">
      {(items.length > 0 || readingFiles.length > 0) && (
        <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label={t('aiChat.attachments.tray', { defaultValue: 'Files for this question' })}>
          {items.map((a) => {
            const detail = a.kind === 'image'
              ? formatBytes(a.bytes)
              : t('aiChat.attachments.lines', { count: a.lines ?? 0, defaultValue: '{{count}} lines' })
            const remove = t('aiChat.attachments.remove', { name: a.name, defaultValue: 'Remove {{name}}' })
            return (
              <Chip
                as="li"
                key={a.id}
                data-testid="chat-attachment-chip"
                className="max-w-full text-xs"
                removeTestId="chat-attachment-remove"
                removeLabel={remove}
                removeTitle={remove}
                disabled={disabled}
                onRemove={() => {
                  state.setItems(state.latest().filter((x) => x.id !== a.id))
                  inputRef?.current?.focus()
                }}
              >
                {a.kind === 'image'
                  ? <img src={`data:${a.mediaType};base64,${a.data}`} alt="" className="h-6 w-6 shrink-0 rounded-sm object-cover" data-testid="chat-attachment-thumbnail" />
                  : <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                <FileName name={a.name} />
                <span className="text-fg-neutral-muted">· {detail}</span>
              </Chip>
            )
          })}
          {readingFiles.map((f) => (
            <Chip as="li" key={`reading-${f.id}`} data-testid="chat-attachment-pending" className="max-w-full text-xs" aria-busy="true">
              <ProgressCircle size={14} />
              <FileName name={f.name} />
            </Chip>
          ))}
        </ul>
      )}
      {reading && (
        <p className="m-0 text-xs text-fg-neutral-muted" data-testid="chat-attachment-reading" role="status">
          {t('aiChat.attachments.reading', { defaultValue: 'Reading the files. The question can be sent once they are read.' })}
        </p>
      )}
      {images && (
        <p className="m-0 text-xs text-fg-warning-contrast" data-testid="chat-attachment-warning" role="note">
          {t('aiChat.attachments.imageWarning', {
            defaultValue: 'Images go to the model as they are, without masking. Do not attach a screen that shows a secret.',
          })}
        </p>
      )}
      {refusals.length > 0 && (
        <ul className="m-0 flex list-none flex-col items-start gap-1 p-0 text-xs text-fg-critical-contrast" data-testid="chat-attachment-refusals" role="status">
          {refusals.map((r, i) => (
            <Chip
              as="li"
              tone="critical"
              key={`${r.name}-${i}`}
              data-testid="chat-attachment-failed"
              className="max-w-full"
              removeLabel={t('aiChat.attachments.remove', { name: r.name, defaultValue: 'Remove {{name}}' })}
              onRemove={() => {
                state.setRefusals(state.refusals.filter((_, at) => at !== i))
                inputRef?.current?.focus()
              }}
            >
              <CircleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 [overflow-wrap:anywhere]">{t(`aiChat.attachments.refused.${r.reason}`, { name: r.name, ...(r.values ?? {}), defaultValue: `${r.name}: ${r.reason}` })}</span>
            </Chip>
          ))}
        </ul>
      )}
    </div>
  )
}
