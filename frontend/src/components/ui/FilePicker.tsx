// Shaped after SEED Design's AttachmentField, Apache-2.0.
import { useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { FileUp } from '@/components/ui/icons'
import { ActionButton } from './ActionButton'
import type { FieldIds } from './Field'
import { IconButton } from './IconButton'
import { ProgressCircle } from './ProgressCircle'

export type { FieldIds }

const KINDS = {
  kubeconfig: { accept: '.yaml,.yml,.conf', label: 'ui.chooseKubeconfig' },
  csv: { accept: '.csv', label: 'ui.chooseCsv' },
} as const

interface Props {
  ids?: Partial<FieldIds>
  /** what the file window offers; the kind's when none */
  accept?: string
  /** kubeconfig and CSV files have their own words and endings */
  kind?: keyof typeof KINDS
  /** box: a drop box (default). button: the button and the name only. icon: an icon button alone, no drop */
  variant?: 'box' | 'button' | 'icon'
  /** of the icon button: the picture, the tooltip, its size, a 40px hit area and placing classes */
  icon?: ReactNode
  title?: string
  size?: 'tiny' | 'xsmall' | 'small'
  hitArea?: boolean
  className?: string
  name?: string
  testId?: string
  /** test id of the hidden file input, for setInputFiles; testId stays on the button */
  inputTestId?: string
  // the label of the button and of the empty box; the import page's own words when none
  label?: string
  disabled?: boolean
  /** of the box and button variants: a chosen file is being sent, so no other is taken */
  loading?: boolean
  /** of the box and button variants: choosing the file is the window's main action */
  primary?: boolean
  // one file (the first of those chosen or dropped) ...
  onFile?: (file: File) => void
  // ... or every file chosen or dropped, when the box takes several
  onFiles?: (files: File[]) => void
}

// A file chosen by a button or dropped on the box. The browser's file input stays in the page, hidden: the button opens
// it, and a file dropped on the box goes the same way. With `onFiles` the window and the drop take several files.
export default function FilePicker({ ids, accept, kind, variant = 'box', onFile, onFiles, name, testId, inputTestId, label, disabled, loading, primary, icon, title, size = 'small', hitArea, className }: Props) {
  const { t } = useTranslation()
  const [over, setOver] = useState(false)
  const give = (list: FileList | null | undefined) => {
    const files = Array.from(list ?? [])
    if (files.length === 0 || disabled || loading) return
    if (onFiles) onFiles(files)
    else onFile?.(files[0])
  }
  const input = useRef<HTMLInputElement>(null)
  const box = (
    <input
      ref={input}
      type="file"
      className="hidden"
      tabIndex={variant === 'icon' ? -1 : undefined}
      aria-hidden={variant === 'icon' || undefined}
      accept={accept ?? (kind ? KINDS[kind].accept : undefined)}
      multiple={!!onFiles}
      disabled={disabled}
      data-testid={inputTestId}
      // emptied so the same file can be chosen again
      onChange={(e) => { give(e.target.files); e.target.value = '' }}
    />
  )
  if (variant === 'icon') {
    // no wrapper and no drop: the box around it takes the drop
    return (
      <>
        <IconButton
          {...ids}
          data-testid={testId}
          onClick={() => input.current?.click()}
          disabled={disabled}
          size={size}
          hitArea={hitArea}
          className={className}
          aria-label={label ?? t('dashboards.import.chooseFile')}
          title={title}
          icon={icon ?? <FileUp aria-hidden className="h-4 w-4" />}
        />
        {box}
      </>
    )
  }
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); if (!disabled) setOver(true) }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        give(e.dataTransfer.files)
      }}
      className={variant === 'button'
        ? `flex min-w-0 items-center gap-3 ${over ? 'bg-bg-neutral-weak' : ''}`
        : `flex min-h-16 items-center gap-3 rounded-xl border border-dashed px-3 py-2 ${over ? 'border-fg-brand bg-bg-neutral-weak' : 'border-stroke-neutral-weak bg-bg-layer-default'}`}
      data-testid={testId ? `${testId}-drop` : undefined}
    >
      {box}
      {primary ? (
        <ActionButton {...ids} variant="brandSolid" size="small" loading={loading} disabled={disabled} onClick={() => input.current?.click()} data-testid={testId} prefixIcon={<FileUp aria-hidden className="h-3.5 w-3.5" />}>
          {label ?? t(kind ? KINDS[kind].label : 'dashboards.import.chooseFile')}
        </ActionButton>
      ) : (
        <button type="button" {...ids} onClick={loading ? undefined : () => input.current?.click()} disabled={disabled} aria-busy={loading || undefined} className="btn-row" data-testid={testId}>
          {loading ? <ProgressCircle /> : <FileUp aria-hidden className="h-3.5 w-3.5" />}
          {label ?? t(kind ? KINDS[kind].label : 'dashboards.import.chooseFile')}
        </button>
      )}
      {(name || variant === 'box') && <span className="min-w-0 truncate text-xs text-fg-neutral-muted">{name || t(onFiles ? 'dashboards.import.dropFiles' : 'dashboards.import.dropFile')}</span>}
    </div>
  )
}
