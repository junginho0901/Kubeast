import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { terminalTheme } from '@/components/terminalTheme'
import { getColorMode } from '@/utils/colorMode'
import i18next from 'i18next'
import { useTranslation } from 'react-i18next'
import { Download, FileText } from '@/components/ui/icons'

import { ActionFailure } from '@/components/ActionFailure'
import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { useDownload } from '@/hooks/useDownload'
import { recordingCastUrl, recordingDownloadUrl, recordingTextUrl } from '@/services/api/recordings'

// Replays a terminal session recording (asciicast) in the browser. The player
// is loaded on demand so it stays out of the main bundle. Opening the modal
// reads the recording, which the server audits (admin.session.read).

interface Props {
  recordingId: string
  title?: string
  onClose: () => void
}

type PlayerHandle = { dispose: () => void }

export default function RecordingPlayerModal({ recordingId, title, onClose }: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string) => t(key, { defaultValue: fallback })
  const holder = useRef<HTMLDivElement>(null)
  const ground = terminalTheme(getColorMode() === 'hc').background
  const [error, setError] = useState<string | null>(null)
  // the .cast and the text are taken as files with one fetch each: a refusal says why in the window, not in a tab
  // that the error's JSON would open
  const { start: startDownload, busy: downloading, failure: downloadFailure } = useDownload()

  useEffect(() => {
    let player: PlayerHandle | null = null
    let cancelled = false
    ;(async () => {
      try {
        const [lib] = await Promise.all([import('asciinema-player'), import('asciinema-player/dist/bundle/asciinema-player.css')])
        if (cancelled || !holder.current) return
        player = lib.create({ url: recordingCastUrl(recordingId), fetchOpts: { credentials: 'same-origin' } }, holder.current, {
          autoPlay: true,
          fit: 'width',
          terminalFontSize: '13px',
          idleTimeLimit: 2,
          theme: 'monokai',
        })
      } catch (e: any) {
        setError(e?.message || i18next.t('recordings.player.loadFailed', 'Could not load the player. Open it again.'))
      }
    })()
    return () => {
      cancelled = true
      player?.dispose()
    }
  }, [recordingId])

  return (
    <Dialog
      title={tr('recordings.player.title', 'Session recording')}
      subtitle={title ? <span className="block truncate">{title}</span> : undefined}
      size="wide"
      body="scroll"
      onClose={onClose}
      testId="recording-player-modal"
      footer={
        <>
          <ActionButton
            size="small"
            onClick={() => void startDownload('cast', recordingDownloadUrl(recordingId), `${recordingId}.cast`)}
            disabled={!!downloading}
            loading={downloading === 'cast'}
            prefixIcon={<Download className="h-3.5 w-3.5" />}
            data-testid="recording-download-cast"
          >
            {downloading === 'cast' ? tr('common.downloading', 'Downloading…') : '.cast'}
          </ActionButton>
          <ActionButton
            size="small"
            onClick={() => void startDownload('text', recordingTextUrl(recordingId), `${recordingId}.txt`)}
            disabled={!!downloading}
            loading={downloading === 'text'}
            prefixIcon={<FileText className="h-3.5 w-3.5" />}
            data-testid="recording-download-text"
          >
            {downloading === 'text' ? tr('common.downloading', 'Downloading…') : tr('recordings.player.text', 'Text')}
          </ActionButton>
        </>
      }
    >
      <ActionFailure error={downloadFailure?.error} action="download" testId="recording-download-failed" className="mb-3" />
      {error ? (
        <p className="text-sm text-fg-critical-contrast">{error}</p>
      ) : (
        <div ref={holder} className="rounded-lg border border-(--ui-edge) overflow-hidden min-h-[200px] p-2 [&_.ap-player]:[--term-color-background:var(--term-ground)]!" style={{ backgroundColor: ground, '--term-ground': ground } as CSSProperties} data-testid="recording-player" />
      )}
    </Dialog>
  )
}
