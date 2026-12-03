// The chat input's file controls (chart ai.attachments): a button that picks files, paste and drop on the input's box,
// and above the input a chip per file with its remove button, the line that images are not masked, and why a file was
// not taken. Loaded lazily (state.ts), so with the switch off none of this is fetched.

import { useEffect, useRef, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { FileText, Image as ImageIcon, Paperclip, X } from 'lucide-react'
import type { AttachmentLimits } from '@/services/api/types'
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
  const picker = useRef<HTMLInputElement>(null)
  const label = t('aiChat.attachments.attach', { defaultValue: 'Attach files' })
  const hint = t('aiChat.attachments.attachHint', {
    defaultValue: 'Images (PNG, JPEG, WebP, GIF) and text files (.log .txt .yaml .yml .json .csv .md)',
  })
  const size = variant === 'page' ? 'h-[50px] w-[50px] border border-control' : 'h-9 w-9 hit-area-40'
  return (
    <>
      <button
        type="button"
        data-testid="chat-attach"
        onClick={() => picker.current?.click()}
        disabled={disabled}
        className={`flex shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-ink disabled:cursor-not-allowed disabled:opacity-40 ${size}`}
        aria-label={label}
        title={`${label} — ${hint}`}
      >
        <Paperclip className="h-4 w-4" />
      </button>
      <input
        ref={picker}
        type="file"
        multiple
        accept={ACCEPT}
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="chat-attach-input"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          void addFiles(files, limits, state).then(() => inputRef?.current?.focus())
        }}
      />
    </>
  )
}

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
    const onDragOver = (e: DragEvent) => {
      if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) e.preventDefault()
    }
    const onDrop = (e: DragEvent) => {
      const files = filesOf(e.dataTransfer)
      if (files.length === 0) return
      e.preventDefault()
      void addFiles(files, limits, state)
    }
    el.addEventListener('paste', onPaste)
    el.addEventListener('dragover', onDragOver)
    el.addEventListener('drop', onDrop)
    return () => {
      el.removeEventListener('paste', onPaste)
      el.removeEventListener('dragover', onDragOver)
      el.removeEventListener('drop', onDrop)
    }
  }, [target, limits, state, disabled])
}

export function AttachmentTray({ limits, state, disabled, inputRef, target }: ControlProps & { target: RefObject<HTMLElement | null> }) {
  const { t } = useTranslation()
  useDropAndPaste(target, limits, state, disabled)
  const { items, refusals, reading } = state
  if (items.length === 0 && refusals.length === 0 && !reading) return null
  const images = items.some((a) => a.kind === 'image')
  return (
    <div className="flex flex-col gap-1.5 px-3 pt-2" data-testid="chat-attachments">
      {items.length > 0 && (
        <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label={t('aiChat.attachments.tray', { defaultValue: 'Files for this question' })}>
          {items.map((a) => {
            const detail = a.kind === 'image'
              ? formatBytes(a.bytes)
              : t('aiChat.attachments.lines', { count: a.lines ?? 0, defaultValue: '{{count}} lines' })
            return (
              <li
                key={a.id}
                data-testid="chat-attachment-chip"
                className="inline-flex max-w-full items-center gap-1 rounded-md border border-slate-600 bg-slate-800 py-0.5 pl-2 pr-0.5 text-xs text-ink"
              >
                {a.kind === 'image' ? <ImageIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                <span className="max-w-[16rem] truncate" title={a.name}>{a.name}</span>
                <span className="text-slate-400">· {detail}</span>
                <button
                  type="button"
                  data-testid="chat-attachment-remove"
                  disabled={disabled}
                  onClick={() => {
                    state.setItems(state.latest().filter((x) => x.id !== a.id))
                    inputRef?.current?.focus()
                  }}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-slate-400 hover:bg-slate-700 hover:text-ink disabled:opacity-40"
                  aria-label={t('aiChat.attachments.remove', { name: a.name, defaultValue: 'Remove {{name}}' })}
                  title={t('aiChat.attachments.remove', { name: a.name, defaultValue: 'Remove {{name}}' })}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {reading && (
        <p className="m-0 text-xs text-slate-400" data-testid="chat-attachment-reading" role="status">
          {t('aiChat.attachments.reading', { defaultValue: 'Reading the files. The question can be sent once they are read.' })}
        </p>
      )}
      {images && (
        <p className="m-0 text-xs text-amber-300" data-testid="chat-attachment-warning" role="note">
          {t('aiChat.attachments.imageWarning', {
            defaultValue: 'Images go to the model as they are, without masking. Do not attach a screen that shows a secret.',
          })}
        </p>
      )}
      {refusals.length > 0 && (
        <ul className="m-0 list-none p-0 text-xs text-red-300" data-testid="chat-attachment-refusals" role="status">
          {refusals.map((r, i) => (
            <li key={`${r.name}-${i}`}>
              {t(`aiChat.attachments.refused.${r.reason}`, { name: r.name, ...(r.values ?? {}), defaultValue: `${r.name}: ${r.reason}` })}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
