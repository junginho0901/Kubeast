import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Menu, MenuItem } from '@/components/ui/Menu'
import { saveBlob } from '@/hooks/useDownload'
import { csvName } from '@/utils/csv'
import type { LogSearchLine } from '@/services/api/types'
import { linesText } from './linesText'

// The file holds the lines the list shows; `folded` is the number of repeats left out, which the panel says after a save.
export default function DownloadLines({ title, lines, shown, folded }: { title: string; lines: () => LogSearchLine[]; shown: number; folded: number }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  // what the last file saved left out
  const [left, setLeft] = useState(0)
  const save = (format: 'txt' | 'json') => {
    setLeft(folded)
    saveBlob(new Blob([linesText(lines(), format)], { type: format === 'txt' ? 'text/plain;charset=utf-8' : 'application/json' }), csvName(title).replace(/\.csv$/, `.${format}`))
  }
  return (
    <>
      <ActionButton ref={button} size="tiny" className="min-h-6" disabled={shown === 0} aria-haspopup="menu" aria-expanded={open} data-testid="logs-download" onClick={() => setOpen((v) => !v)}>{t('dashboards.logView.download')}</ActionButton>
      {left > 0 && <span role="status" className="text-fg-neutral-muted" data-testid="logs-download-folded">{t('dashboards.logView.downloadFolded', { count: left })}</span>}
      {open && (
        <Menu aria-label={t('dashboards.logView.download')} anchorRef={button} onClose={() => setOpen(false)}>
          <MenuItem onSelect={() => save('txt')} testId="logs-download-txt">TXT</MenuItem>
          <MenuItem onSelect={() => save('json')} testId="logs-download-json">JSON</MenuItem>
        </Menu>
      )}
    </>
  )
}
