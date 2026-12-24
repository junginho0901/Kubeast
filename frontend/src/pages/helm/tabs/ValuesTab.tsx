import { useState } from 'react'
import Editor from '@/components/monaco/CodeEditor'
import { useQuery } from '@tanstack/react-query'
import HelmSectionFailure from './HelmSectionFailure'
import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'
import { api, type HelmUpgradeResponse } from '@/services/api'
import { usePermission } from '@/hooks/usePermission'
import UpgradePreviewModal from '../modals/UpgradePreviewModal'
import { failedPreview } from '../modals/upgradePreview'

export default function ValuesTab({ namespace, name }: { namespace: string; name: string }) {
  const { t } = useTranslation()
  const { has } = usePermission()
  const canEdit = has('resource.helm.upgrade')

  const valuesQuery = useQuery({
    queryKey: ['helm-section', namespace, name, 'values'],
    queryFn: () => api.helm.getSection(namespace, name, 'values'),
    enabled: !!namespace && !!name,
  })

  // Local draft; entering edit mode seeds it from the last-known server
  // copy. We do not bind directly to the query data so a background
  // refetch can't stomp the user's in-progress edit.
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [preview, setPreview] = useState<HelmUpgradeResponse | null>(null)
  const [previewing, setPreviewing] = useState(false)

  const current = valuesQuery.data?.content ?? ''

  const beginEdit = () => {
    setDraft(current)
    setEditing(true)
  }

  if (valuesQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-10 text-slate-400">
        <Loader2 className="w-5 h-5 animate-spin" />
      </div>
    )
  }

  if (valuesQuery.isError && !valuesQuery.data) return <HelmSectionFailure section="values" error={valuesQuery.error} />

  if (!editing) {
    return (
      <div className="space-y-3">
        {canEdit && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={beginEdit}
              className="btn btn-secondary h-9 px-3 text-sm inline-flex items-center gap-1.5"
            >
              {t('helmReleaseDetail.upgrade.edit')}
            </button>
          </div>
        )}
        <div className="rounded-lg bg-slate-900 border border-hairline overflow-hidden">
          <Editor
            height="60vh"
            defaultLanguage="yaml"
            value={current || ''}
            theme="vs-dark"
            options={{
              readOnly: true,
              minimap: { enabled: false },
              fontSize: 12,
              lineNumbers: 'on',
              wordWrap: 'on',
              scrollBeyondLastLine: false,
            }}
          />
        </div>
      </div>
    )
  }

  return (
    <>
      <div className="space-y-3">
        {/* Action row sits in the same slot as the read-mode [Edit]
            button so the editor starts at an identical vertical
            position in both modes — swapping does not jump the page. */}
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              setEditing(false)
              setDraft('')
            }}
            className="btn btn-secondary h-9 px-3 text-sm inline-flex items-center gap-1.5"
          >
            {t('helmReleaseDetail.upgrade.cancel')}
          </button>
          <button
            type="button"
            data-testid="helm-upgrade"
            disabled={draft === current || previewing}
            aria-busy={previewing || undefined}
            onClick={async () => {
              // the dry run takes seconds: the button waits, so it is not sent twice
              setPreviewing(true)
              try {
                const r = await api.helm.upgradeValues(namespace, name, {
                  values: draft,
                  dryRun: true,
                })
                setPreview(r)
              } catch (err: any) {
                setPreview(failedPreview(err, t('helmReleaseDetail.upgrade.dryRunFailed', 'dry-run failed')))
              } finally {
                setPreviewing(false)
              }
            }}
            className="btn btn-primary h-9 px-3 text-sm inline-flex items-center gap-1.5 disabled:opacity-40"
          >
            {previewing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {t('helmReleaseDetail.upgrade.preview')}
          </button>
        </div>
        <div className="rounded-lg bg-slate-900 border border-hairline overflow-hidden">
          {/* keyed so the read-only editor above is not reused for editing: Monaco keeps
              readOnly from the previous options unless it is set here explicitly. The text
              starts from the draft and the editor keeps it: a value passed back on each render
              lands after keys pressed meanwhile and writes over them. */}
          <Editor
            key="values-edit"
            height="60vh"
            defaultLanguage="yaml"
            defaultValue={draft}
            theme="vs-dark"
            onChange={(v) => setDraft(v ?? '')}
            options={{
              readOnly: false,
              minimap: { enabled: false },
              fontSize: 12,
              lineNumbers: 'on',
              wordWrap: 'on',
              scrollBeyondLastLine: false,
              tabSize: 2,
              insertSpaces: true,
            }}
          />
        </div>
        {!has('resource.secret.reveal') && current.includes('<REDACTED:') && (
          <p className="text-xs text-slate-500" data-testid="helm-values-masked-note">{t('helmReleaseDetail.upgrade.maskedNote')}</p>
        )}
      </div>

      {preview && (
        <UpgradePreviewModal
          namespace={namespace}
          name={name}
          values={draft}
          preview={preview}
          onClose={() => setPreview(null)}
          onApplied={() => {
            setPreview(null)
            setEditing(false)
            setDraft('')
          }}
        />
      )}
    </>
  )
}
