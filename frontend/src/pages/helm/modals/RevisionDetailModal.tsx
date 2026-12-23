import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'
import { ModalOverlay } from '@/components/ModalOverlay'
import { useAIContext } from '@/hooks/useAIContext'
import { api, type HelmSection } from '@/services/api'
import DiffView from './DiffView'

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

  return (
    <ModalOverlay onClose={onClose}>
      <div
        className="bg-slate-800 border border-hairline rounded-xl shadow-2xl p-5 w-full max-w-4xl max-h-[calc(100vh-2rem)] overflow-y-auto mx-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-lg font-semibold text-ink mb-1">
          {t('helmReleaseDetail.revision.title', { rev: revision })}
        </h3>
        <p className="text-sm text-slate-400 mb-4 break-words">
          {namespace}/{name} — rev {revision}
          {revision === currentRevision && (
            <span className="ml-2 rounded-md bg-slate-700/50 px-1.5 py-0.5 text-xs text-primary-300">
              {t('helmReleaseDetail.history.current')}
            </span>
          )}
        </p>

        <div className="flex flex-wrap gap-1 border-b border-hairline mb-3">
          {(
            [
              ['manifest', t('helmReleaseDetail.tabs.manifest')],
              ['values', t('helmReleaseDetail.tabs.values')],
              ['notes', t('helmReleaseDetail.tabs.notes')],
              ...(showDiff ? [['diff', t('helmReleaseDetail.revision.diffVsCurrent')]] : []),
            ] as Array<[HelmSection | 'diff', string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`px-3 py-1.5 text-xs -mb-px border-b-2 transition ${
                tab === id
                  ? 'border-primary-500 text-ink'
                  : 'border-transparent text-slate-400 hover:text-ink'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'diff' && currentRevision !== null ? (
          <DiffPane namespace={namespace} name={name} from={revision} to={currentRevision} />
        ) : (
          <SectionPane namespace={namespace} name={name} revision={revision} section={tab === 'diff' ? 'manifest' : tab} />
        )}

        <div className="flex justify-end mt-4">
          <button
            type="button"
            onClick={onClose}
            className="btn btn-secondary h-9 text-sm"
          >
            {t('helmReleaseDetail.revision.close')}
          </button>
        </div>
      </div>
    </ModalOverlay>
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
    data: { release: name, namespace, revision, section, content: (q.data.content ?? '').slice(0, 4096) },
  } : null, [q.data, namespace, name, revision, section])

  if (q.isLoading) {
    return (
      <div className="flex items-center justify-center py-10 text-slate-400">
        <Loader2 className="w-5 h-5 animate-spin" />
      </div>
    )
  }

  const content = q.data?.content ?? ''
  return (
    <pre className="max-h-[60vh] overflow-auto rounded-lg bg-slate-900 border border-hairline px-3 py-2 text-xs text-slate-200 whitespace-pre">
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
    data: { release: name, namespace, from, to, diff: (q.data.diff ?? '').slice(0, 4096) },
  } : null, [q.data, namespace, name, from, to])

  if (q.isLoading) {
    return (
      <div className="flex items-center justify-center py-10 text-slate-400">
        <Loader2 className="w-5 h-5 animate-spin" />
      </div>
    )
  }

  return <DiffView diff={q.data?.diff ?? ''} />
}
