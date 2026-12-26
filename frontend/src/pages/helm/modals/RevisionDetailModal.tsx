import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Badge } from '@/components/ui/Badge'
import { Dialog } from '@/components/ui/Dialog'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { Tabs } from '@/components/ui/Tabs'
import { useAIContext } from '@/hooks/useAIContext'
import { api, type HelmSection } from '@/services/api'
import { failureFields } from '@/utils/aiContext/readFailure'
import DiffView from './DiffView'
import { diffForChat, sectionForChat } from './textForChat'
import HelmSectionFailure from '../tabs/HelmSectionFailure'

// RevisionDetailModal shows a single historic revision's manifest /
// values / notes, plus a "Diff vs current" toggle that reuses the
// diff API and diff2html renderer.
export default function RevisionDetailModal({
  namespace,
  name,
  revision,
  currentRevision,
  onClose,
}: {
  namespace: string
  name: string
  revision: number
  /** null: which revision is current is not known, so none is marked and there is nothing to compare with */
  currentRevision: number | null
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [tab, setTab] = useState<HelmSection | 'diff'>('manifest')
  // The diff tab renders against the currently deployed revision so
  // the user can instantly see "what would change if I rolled back".
  // Hidden when the viewed revision IS the current one.
  const showDiff = currentRevision !== null && revision !== currentRevision

  const title = t('helmReleaseDetail.revision.title', { rev: revision })
  const tabs: Array<{ value: HelmSection | 'diff'; label: string }> = [
    { value: 'manifest', label: t('helmReleaseDetail.tabs.manifest') },
    { value: 'values', label: t('helmReleaseDetail.tabs.values') },
    { value: 'notes', label: t('helmReleaseDetail.tabs.notes') },
    ...(showDiff ? [{ value: 'diff' as const, label: t('helmReleaseDetail.revision.diffVsCurrent') }] : []),
  ]

  return (
    <Dialog
      title={title}
      subtitle={<>
        {namespace}/{name} — rev {revision}
        {revision === currentRevision && (
          <Badge tone="informative" className="ml-2">
            {t('helmReleaseDetail.history.current')}
          </Badge>
        )}
      </>}
      size="lg"
      body="scroll"
      onClose={onClose}
      footer={null}
    >
      <Tabs activation="manual" aria-label={title} semantics="pressed" className="mb-3" value={tab} onValueChange={setTab} tabs={tabs} />

      {tab === 'diff' && currentRevision !== null ? (
        <DiffPane namespace={namespace} name={name} from={revision} to={currentRevision} />
      ) : (
        <SectionPane namespace={namespace} name={name} revision={revision} section={tab === 'diff' ? 'manifest' : tab} />
      )}
    </Dialog>
  )
}

function SectionPane({
  namespace,
  name,
  revision,
  section,
}: {
  namespace: string
  name: string
  revision: number
  section: HelmSection
}) {
  const { t } = useTranslation()
  const q = useQuery({
    queryKey: ['helm-revision-section', namespace, name, revision, section],
    queryFn: () => api.helm.getRevisionSection(namespace, name, revision, section),
  })
  useAIContext(q.data ? {
    source: 'HelmRevisionDetail',
    summary: `Helm release ${namespace}/${name} revision ${revision} — ${section}`,
    data: { release: name, namespace, revision, section, ...sectionForChat(q.data.content ?? '') },
  } : null, [q.data, namespace, name, revision, section])
  // a read that failed says why, as the pane does
  useAIContext(q.isError && !q.data ? {
    source: 'HelmRevisionDetail',
    summary: `Helm release ${namespace}/${name} revision ${revision} — ${section} could not be read`,
    data: { release: name, namespace, revision, section, ...failureFields(section, q.error) },
  } : null, [q.isError, q.data, q.error, namespace, name, revision, section])

  if (q.isLoading) {
    return <LoadingSection size={24} />
  }

  // a revision that could not be read says so, never an empty "None"
  if (q.isError && !q.data) return <HelmSectionFailure section={section} error={q.error} />

  const content = q.data?.content ?? ''
  return (
    <pre className="max-h-[60vh] overflow-auto rounded-lg bg-bg-layer-basement border border-stroke-neutral-muted px-3 py-2 text-xs text-fg-neutral whitespace-pre">
      {content || t('common.none', 'None')}
    </pre>
  )
}

function DiffPane({
  namespace,
  name,
  from,
  to,
}: {
  namespace: string
  name: string
  from: number
  to: number
}) {
  const q = useQuery({
    queryKey: ['helm-revision-diff', namespace, name, from, to],
    queryFn: () => api.helm.diff(namespace, name, { from, to, section: 'manifest' }),
  })
  useAIContext(q.data ? {
    source: 'HelmRevisionDetail',
    summary: `Helm release ${namespace}/${name} revision ${from} → current ${to} manifest diff`,
    data: { release: name, namespace, from, to, ...diffForChat(q.data.diff ?? '') },
  } : null, [q.data, namespace, name, from, to])
  useAIContext(q.isError && !q.data ? {
    source: 'HelmRevisionDetail',
    summary: `Helm release ${namespace}/${name} revision ${from} → current ${to} manifest diff could not be read`,
    data: { release: name, namespace, from, to, ...failureFields('diff', q.error) },
  } : null, [q.isError, q.data, q.error, namespace, name, from, to])

  if (q.isLoading) {
    return <LoadingSection size={24} />
  }

  // not read is not "no difference"
  if (q.isError && !q.data) return <HelmSectionFailure section="diff" error={q.error} />

  return <DiffView diff={q.data?.diff ?? ''} />
}
