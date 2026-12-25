import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import CurrentClusterMark from '@/components/CurrentClusterMark'
import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { useAIContext } from '@/hooks/useAIContext'
import type { YamlPreviewAnswer } from '@/services/api/types'
import { failedRead, previewLayer, previewView, type PreviewRead } from './yamlPreviewView'
import { SectionLoading, SectionFailed, SectionEmpty } from './DetailCommon'

const DiffView = lazy(() => import('@/pages/helm/modals/DiffView'))

interface Props {
  kind: string
  namespace: string | null
  name: string
  text: string
  opened: string
  applying: boolean
  // what saving the text would change; it reads and writes nothing
  load: (text: string, opened: string) => Promise<YamlPreviewAnswer>
  onBack: () => void
  onApply: () => void
}

// What saving the edited YAML would change, from the cluster's own dry run. It never saves, and Apply stays on whatever
// the preview came to: a webhook that takes no dry run fails only here, and the save it would allow must not be blocked.
export default function YamlPreviewModal({ kind, namespace, name, text, opened, applying, load, onBack, onApply }: Props) {
  const { t } = useTranslation()
  const [read, setRead] = useState<PreviewRead>({ state: 'reading' })
  // the read follows the text, not the identity of the function that reads it
  const loadRef = useRef(load)
  loadRef.current = load

  useEffect(() => {
    let current = true
    setRead({ state: 'reading' })
    ;(async () => loadRef.current(text, opened))().then(
      (answer) => { if (current) setRead({ state: 'done', answer }) },
      (err) => { if (current) setRead(failedRead(err)) },
    )
    return () => { current = false }
  }, [text, opened])

  const view = previewView(read)
  useAIContext({
    source: 'YamlPreview',
    part: false,
    summary: `YAML save preview — ${kind} ${namespace ? `${namespace}/` : ''}${name}`,
    data: previewLayer({ kind, namespace, name, read }),
  }, [kind, namespace, name, read])

  return (
    <Dialog
      size="lg"
      body="scroll"
      title={t('yamlPreview.title', { defaultValue: 'What saving would change' })}
      subtitle={<span className="inline-flex flex-wrap items-center gap-2"><span>{`${kind} ${namespace ? `${namespace}/` : ''}${name}`}</span><CurrentClusterMark /></span>}
      onClose={onBack}
      busy={applying}
      testId="yaml-preview-dialog"
      footer={
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onBack} disabled={applying} data-testid="yaml-preview-back">
            {t('yamlPreview.back', { defaultValue: 'Back to editing' })}
          </ActionButton>
          <ActionButton size="small" variant="brandSolid" onClick={onApply} loading={applying} disabled={applying} data-testid="yaml-preview-apply">
            {t('common.apply', { defaultValue: 'Apply' })}
          </ActionButton>
        </>
      }
    >
      <div className="space-y-3 text-sm" aria-live="polite">
        <p className="text-fg-neutral-muted">
          {t('yamlPreview.about', { defaultValue: 'The cluster worked this out without saving: defaults and admission changes are in it.' })}
        </p>
        {view.kind === 'reading' && (
          <SectionLoading testId="yaml-preview-reading" label={t('common.loading', { defaultValue: 'Loading…' })} />
        )}
        {view.kind === 'failed' && (
          <SectionFailed data-testid="yaml-preview-failed" data-refused={view.refused ? 'true' : undefined}>
            {t('yamlPreview.failed', { reason: view.reason, defaultValue: 'The cluster could not preview this: {{reason}}' })}
          </SectionFailed>
        )}
        {view.kind === 'none' && (
          <SectionEmpty data-testid="yaml-preview-none">{t('yamlPreview.none', { defaultValue: 'Saving would change nothing.' })}</SectionEmpty>
        )}
        {view.kind === 'toolarge' && (
          <p className="text-fg-warning-strong" data-testid="yaml-preview-too-large">
            {t('yamlPreview.tooLarge', { from: view.from, to: view.to, defaultValue: 'This change is too large to compare line by line: {{from}} lines of the old text are replaced by {{to}} lines of the new. No lines are shown. Applying still saves it.' })}
          </p>
        )}
        {view.kind === 'diff' && view.diff.trim() !== '' && (
          <Suspense fallback={<SectionLoading label={t('common.loading', { defaultValue: 'Loading…' })} />}>
            <div data-testid="yaml-preview-diff"><DiffView diff={view.diff} /></div>
          </Suspense>
        )}
        {(view.kind === 'diff' || view.kind === 'none' || view.kind === 'toolarge') && view.masked.length > 0 && (
          <p className="text-fg-neutral-muted [overflow-wrap:anywhere]" data-testid="yaml-preview-masked">
            {t('yamlPreview.masked', { names: view.masked.join(', '), defaultValue: 'Values written or cleared, not shown: {{names}}' })}
          </p>
        )}
      </div>
    </Dialog>
  )
}
