import { useState } from 'react'
import Editor from '@/components/monaco/CodeEditor'
import { useQuery } from '@tanstack/react-query'
import HelmSectionFailure from './HelmSectionFailure'
import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { EditorFrame } from '@/components/ui/EditorFrame'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { api, type HelmUpgradeResponse } from '@/services/api'
import { usePermission } from '@/hooks/usePermission'
import UpgradePreviewModal from '../modals/UpgradePreviewModal'
import { failedPreview } from '../modals/upgradePreview'

// subcharts and status come with the release the page has read: an edit that the server will refuse says so as it starts,
// and the values of a failed revision can be previewed and applied again unchanged.
export default function ValuesTab({ namespace, name, subcharts, status }: { namespace: string; name: string; subcharts?: string[]; status?: string }) {
  const { t } = useTranslation()
  const { has } = usePermission()
  const canEdit = has('resource.helm.upgrade')
  const refused = !!subcharts?.length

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
    return <LoadingSection size={24} />
  }

  if (valuesQuery.isError && !valuesQuery.data) return <HelmSectionFailure section="values" error={valuesQuery.error} />

  if (!editing) {
    return (
      <div className="space-y-3">
        {canEdit && (
          <div className="flex justify-end">
            <ActionButton size="small" onClick={beginEdit}>
              {t('helmReleaseDetail.upgrade.edit')}
            </ActionButton>
          </div>
        )}
        <EditorFrame>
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
        </EditorFrame>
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
          <ActionButton
            size="small"
            onClick={() => {
              setEditing(false)
              setDraft('')
            }}
          >
            {t('helmReleaseDetail.upgrade.cancel')}
          </ActionButton>
          <ActionButton
            size="small"
            variant="brandSolid"
            data-testid="helm-upgrade"
            disabled={refused || (draft === current && status !== 'failed') || previewing}
            loading={previewing}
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
                setPreview(failedPreview(err, t('helmReleaseDetail.upgrade.dryRunFailed', 'The preview (dry run) failed. Try again.')))
              } finally {
                setPreviewing(false)
              }
            }}
          >
            {t('helmReleaseDetail.upgrade.preview')}
          </ActionButton>
        </div>
        {refused && (
          <Callout tone="warning" data-testid="helm-values-subcharts">
            {t('helmReleaseDetail.upgrade.subcharts', { names: subcharts.join(', ') })}
          </Callout>
        )}
        <EditorFrame>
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
        </EditorFrame>
        {!has('resource.secret.reveal') && current.includes('<REDACTED:') && (
          <p className="text-xs text-fg-neutral-subtle" data-testid="helm-values-masked-note">{t('helmReleaseDetail.upgrade.maskedNote')}</p>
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
