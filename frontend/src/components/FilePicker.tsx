import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FileUp } from 'lucide-react'

// The ids a labelled field gives its control (modules/dashboards/edit/fields.tsx FieldIds, the same three).
export interface FieldIds {
  id: string
  'aria-describedby'?: string
  'aria-invalid'?: true
}

interface Props {
  ids?: Partial<FieldIds>
  accept: string
  name?: string
  testId?: string
  // the label of the button and of the empty box; the import page's own words when none
  label?: string
  // one file (the first of those chosen or dropped) ...
  onFile?: (file: File) => void
  // ... or every file chosen or dropped, when the box takes several
  onFiles?: (files: File[]) => void
}

// A file chosen by a button or dropped on the box, in place of the browser's file input. The button opens the system's
// file window through an input made at the press and not kept (so the console draws no file control of its own), and
// a file dropped on the box goes the same way. With `onFiles` the window and the drop take several files.
export default function FilePicker({ ids, accept, onFile, onFiles, name, testId, label }: Props) {
  const { t } = useTranslation()
  const [over, setOver] = useState(false)
  const give = (list: FileList | null | undefined) => {
    const files = Array.from(list ?? [])
    if (files.length === 0) return
    if (onFiles) onFiles(files)
    else onFile?.(files[0])
  }
  const choose = () => {
    const el = document.createElement('input')
    el.type = 'file'
    el.accept = accept
    el.multiple = !!onFiles
    el.onchange = () => give(el.files)
    el.click()
  }
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setOver(true) }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        give(e.dataTransfer.files)
      }}
      className={`flex min-h-16 items-center gap-3 rounded-lg border border-dashed px-3 py-2 ${over ? 'border-primary-400 bg-slate-700' : 'border-control bg-slate-800'}`}
      data-testid={testId ? `${testId}-drop` : undefined}
    >
      <button type="button" {...ids} onClick={choose} className="btn-row" data-testid={testId}>
        <FileUp aria-hidden className="h-3.5 w-3.5" />
        {label ?? t('dashboards.import.chooseFile')}
      </button>
      <span className="min-w-0 truncate text-xs text-slate-400">{name || t(onFiles ? 'dashboards.import.dropFiles' : 'dashboards.import.dropFile')}</span>
    </div>
  )
}
