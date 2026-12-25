import { useContext, useEffect, useMemo, useState, type DragEvent } from 'react'
import { useTranslation } from 'react-i18next'
import Editor from '@/components/monaco/CodeEditor'
import FilePicker from '@/components/ui/FilePicker'
import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { yamlEditorHeight } from '@/components/modalStyles'
import { readYamlFile, YAML_FILE_ACCEPT, YAML_FILE_MAX } from '@/components/yamlFile'
import { useAIContext } from '@/hooks/useAIContext'
import { api } from '@/services/api'
import { ConfirmContext } from '@/services/confirm'
import { announceCreated, createdOf, createdText, type CreatedObject } from '@/services/createdNoticeStore'

const CLUSTER_SCOPED_KINDS = new Set([
  'Namespace', 'Node', 'PersistentVolume', 'StorageClass', 'VolumeAttachment', 'IngressClass',
  'GatewayClass', 'ClusterRole', 'ClusterRoleBinding', 'PriorityClass', 'RuntimeClass',
  'MutatingWebhookConfiguration', 'ValidatingWebhookConfiguration', 'CustomResourceDefinition',
  'DeviceClass', 'ResourceSlice',
])

interface ResourceYamlCreateDialogProps {
  title: string
  initialYaml: string
  namespace?: string
  onClose: () => void
  onCreated?: () => void
}

export default function ResourceYamlCreateDialog({
  title,
  initialYaml,
  namespace,
  onClose,
  onCreated,
}: ResourceYamlCreateDialogProps) {
  const { t } = useTranslation()
  const [yaml, setYaml] = useState(initialYaml)
  const [isCreating, setIsCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // a YAML of several objects is created in order and stops at the first the cluster refuses: those before it stay
  const [madeBefore, setMadeBefore] = useState<CreatedObject[]>([])
  // the file whose text is in the editor, by name: its text is read and shown, never created by itself
  const [fileName, setFileName] = useState('')
  const confirm = useContext(ConfirmContext)

  useEffect(() => {
    setYaml(initialYaml)
  }, [initialYaml])

  // the action and where it goes, not the YAML being written
  useAIContext({
    source: 'ResourceYamlCreateDialog',
    part: false,
    summary: `Create window — ${title}${namespace ? ` (${namespace})` : ''}`,
    data: { action: 'create', title, namespace, file: fileName || undefined, error: error ?? undefined, created_before_error: madeBefore.length ? madeBefore : undefined },
  }, [title, namespace, error, madeBefore, fileName])

  // The namespace hint only makes sense for namespaced kinds; the sample YAML
  // every caller passes starts with the kind, so read it from there.
  const clusterScoped = useMemo(() => {
    // a file of several objects holds the hint back unless every one is cluster-scoped: metadata.namespace is used by the others
    const kinds = [...yaml.matchAll(/^kind:\s*([A-Za-z]+)/gm)].map((m) => m[1])
    return kinds.length > 0 && kinds.every((kind) => CLUSTER_SCOPED_KINDS.has(kind))
  }, [yaml])

  const editorOptions = useMemo(
    () => ({
      readOnly: isCreating,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      renderLineHighlight: 'none' as const,
      wordWrap: 'off' as const,
      fontSize: 12,
      fontFamily:
        'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
    }),
    [isCreating],
  )

  // A file chosen or dropped puts its text in the editor and nothing more: the person reads it and presses Create. Text
  // already changed from the sample is replaced only when they say so.
  const takeFile = async (file: File) => {
    if (isCreating) return
    const read = await readYamlFile(file)
    if (read.problem) {
      setError(read.problem === 'tooBig'
        ? t('yamlFile.tooBig', { max: `${YAML_FILE_MAX / (1024 * 1024)} MiB`, defaultValue: 'The file is larger than {{max}}.' })
        : read.problem === 'notText'
          ? t('yamlFile.notText', { defaultValue: 'The file is not UTF-8 text.' })
          : read.problem === 'unreadable'
            ? t('yamlFile.unreadable', { defaultValue: 'The file could not be read. A folder cannot be dropped here.' })
            : t('yamlFile.kind', { defaultValue: 'Only .yaml, .yml and .json files are taken.' }))
      setMadeBefore([])
      return
    }
    if (confirm && yaml.trim() && yaml !== initialYaml && !(await confirm({ title: t('yamlFile.replace', { defaultValue: 'Replace the text in the editor?' }), confirmLabel: t('yamlFile.replaceConfirm', { defaultValue: 'Replace' }) }))) return
    setYaml(read.text)
    setFileName(file.name)
    setError(null)
    setMadeBefore([])
  }
  // a file dropped on the editor is taken as on the box above it; Monaco would open it in the browser
  const dropsFiles = (e: DragEvent) => e.dataTransfer?.types?.includes('Files')
  const onEditorDrop = (e: DragEvent) => {
    if (!dropsFiles(e)) return
    e.preventDefault()
    e.stopPropagation()
    const file = e.dataTransfer.files[0]
    if (file) void takeFile(file)
  }

  const handleCreate = async () => {
    if (!yaml.trim() || isCreating) return
    setIsCreating(true)
    setError(null)
    setMadeBefore([])
    try {
      const created = await api.createResourcesFromYaml(yaml, namespace)
      announceCreated(window.location.pathname, createdOf(created))
      onCreated?.()
      onClose()
    } catch (err: any) {
      const detail = err?.response?.data?.detail || err?.message || t('yamlCreate.failed', { defaultValue: 'Could not create the resource. Check the YAML and try again.' })
      setError(String(detail))
      const made = createdOf(err?.response?.data)
      setMadeBefore(made)
      // what was made is in the cluster now: the list behind the window reads it
      if (made.length) onCreated?.()
    } finally {
      setIsCreating(false)
    }
  }

  return (
    <Dialog
      size="lg"
      body="fill"
      title={title}
      subtitle={clusterScoped
        ? t('yamlCreate.clusterScoped', { defaultValue: 'Cluster-scoped resource: metadata.namespace is not used.' })
        : namespace
          ? t('yamlCreate.namespaceOverride', { namespace, defaultValue: 'Namespace override: {{namespace}}' })
          : t('yamlCreate.namespaceFromYaml', { defaultValue: 'Namespace is read from YAML metadata.namespace (or default namespace if omitted).' })}
      onClose={onClose}
      busy={isCreating}
      testId="yaml-create-dialog"
      footer={
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={isCreating}>
            {t('yamlCreate.cancel', { defaultValue: 'Cancel' })}
          </ActionButton>
          <ActionButton size="small" variant="brandSolid" onClick={handleCreate} disabled={isCreating || !yaml.trim()} progressWords loading={isCreating}>
            {isCreating ? t('yamlCreate.creating', { defaultValue: 'Creating…' }) : t('yamlCreate.create', { defaultValue: 'Create' })}
          </ActionButton>
        </>
      }
    >
      {/* on a screen too low for the text the editor gives up height first, then this part scrolls: the buttons stay inside */}
      <div className="min-h-0 flex flex-col overflow-y-auto">
        <div className="mb-2 shrink-0">
          <FilePicker
            accept={YAML_FILE_ACCEPT}
            onFile={(file) => void takeFile(file)}
            name={fileName}
            label={t('yamlFile.choose', { defaultValue: 'Choose a file' })}
            testId="yaml-create-file"
          />
        </div>
        <div
          className="relative min-h-24 border border-stroke-neutral-weak rounded-lg overflow-hidden"
          style={{ height: yamlEditorHeight(yaml) }}
          onDragOverCapture={(e) => { if (dropsFiles(e)) e.preventDefault() }}
          onDropCapture={onEditorDrop}
        >
          {/* filled by position: a percent height is not resolved in a frame whose own height follows its content */}
          <div className="absolute inset-0">
            <Editor
              height="100%"
              theme="vs-dark"
              language="yaml"
              value={yaml}
              onChange={(next) => setYaml(next ?? '')}
              options={editorOptions}
            />
          </div>
        </div>
        {!yaml.trim() && (
          <p role="alert" data-testid="yaml-create-empty" className="mt-1 text-t1 text-fg-critical">
            {t('yamlCreate.empty', { defaultValue: 'Nothing to create: enter the YAML of an object.' })}
          </p>
        )}

        {/* a long one (an admission webhook's) scrolls in its own box, so the editor keeps the rest of the height */}
        {error && (
          <p
            data-testid="yaml-create-error"
            tabIndex={0}
            className="mt-3 max-h-40 shrink-0 overflow-y-auto text-sm text-fg-critical wrap-break-word whitespace-pre-wrap focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-stroke-focus-ring"
          >
            {error}
          </p>
        )}
        {error && madeBefore.length > 0 && (
          <p data-testid="yaml-create-made-before" className="mt-1 text-sm text-fg-positive-contrast wrap-break-word">
            {t('yamlCreate.madeBefore', { defaultValue: 'Created before it stopped: {{objects}}', objects: madeBefore.map(createdText).join(', ') })}
          </p>
        )}
      </div>
    </Dialog>
  )
}

