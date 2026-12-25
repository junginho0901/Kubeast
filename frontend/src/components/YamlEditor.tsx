import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { SnackbarNotice } from '@/components/ui/SnackbarNotice'
import Editor, { type OnMount } from '@/components/monaco/CodeEditor'
import { followTabMovesFocus } from '@/components/monaco/tabMovesFocus'
import { isMacPlatform } from '@/hooks/useChatShortcut'
import { copyText } from '@/utils/clipboard'
import { refocusIfDropped } from '@/utils/focusDrop'
import { tabFocusKeyNames } from '@/utils/terminalTabFocus'
import { lookupFieldDoc } from '@/utils/fieldDocs/lookup'
import { placeOf } from '@/utils/fieldDocs/yamlPath'
import { ActionButton } from '@/components/ui/ActionButton'
import { DockWindowContext } from '@/components/dock/DockWindowContext'

// Where the focus goes once the buttons have changed: the editor after Edit, Edit after a save or Cancel, Apply when
// nothing was saved.
export type YamlFocusNext = 'editor' | 'edit' | 'apply'

// a toast the snackbar has said already is not said again when the editor is drawn again
const said = new WeakSet<object>()
const keep = () => {}

type Labels = {
  title: string
  refresh: string
  copy: string
  edit: string
  apply: string
  applying: string
  cancel: string
  loading: string
  error: string
  readonly: string
  editHint: string
  applied: string
  refreshing: string
}

// What a window that shows what a save would change is given: the text a save would send, the text the edit began from, and
// the two ways out. onApply saves as the Apply button does and closes the window first, so a refusal is said in the editor.
export type YamlPreviewArgs = { text: string; opened: string; applying: boolean; onBack: () => void; onApply: () => void }

type YamlEditorProps = {
  value?: string
  canEdit: boolean
  isLoading: boolean
  isRefreshing?: boolean
  error?: string | null
  onRefresh?: () => void
  // false: nothing was written (the user declined), so the edit stays and nothing is called applied.
  // opened: the text when Edit was pressed, which a later refresh of `value` does not change.
  onApply?: (nextValue: string, opened: string) => Promise<boolean>
  onApplySuccess?: () => void
  onApplyError?: (message: string) => void
  onDirtyChange?: (dirty: boolean) => void
  toast?: { type: 'success' | 'error'; message: string } | null
  showInlineApplied?: boolean
  /** the snackbar key of this object's Apply */
  noticeKey?: string
  labels: Labels
  // One line under the hint, for what a save of this object does beyond what the text says.
  note?: string
  // With it the toolbar has Preview changes beside Apply, on while the text differs from where the edit began. It never saves
  // and never stands between the text and Apply.
  renderPreview?: (args: YamlPreviewArgs) => ReactNode
  // an edit kept from before: the editor starts in it
  initialEdit?: { text: string; opened: string }
  // the edit as it is, null once there is none: saved, cancelled or nothing changed
  onEditChange?: (edit: { text: string; opened: string } | null) => void
}

export default function YamlEditor({
  value,
  canEdit,
  isLoading,
  isRefreshing = false,
  error,
  onRefresh,
  onApply,
  onApplySuccess,
  onApplyError,
  onDirtyChange,
  toast,
  noticeKey,
  showInlineApplied = true,
  labels,
  note,
  renderPreview,
  initialEdit,
  onEditChange,
}: YamlEditorProps) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState(initialEdit?.text ?? (value || ''))
  const [isEditing, setIsEditing] = useState(!!initialEdit)
  const [isApplying, setIsApplying] = useState(false)
  const [applyError, setApplyError] = useState<string | null>(null)
  const [applySuccess, setApplySuccess] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const [opened, setOpened] = useState(initialEdit?.opened ?? '')
  const [focusNext, setFocusNext] = useState<YamlFocusNext | null>(null)
  // Monaco's own Tab switch (Ctrl+M, Ctrl+Shift+M on a Mac), read back from Monaco so the hint follows it.
  const [tabMovesFocus, setTabMovesFocus] = useState(false)
  const [editorMounted, setEditorMounted] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null)
  const editButtonRef = useRef<HTMLButtonElement>(null)
  const applyButtonRef = useRef<HTMLButtonElement>(null)
  const hoverRef = useRef<{ dispose(): void } | null>(null)
  const isReady = !isLoading && !error && value !== undefined
  const editorOptions = useMemo(
    () => ({
      readOnly: !canEdit || !isEditing,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      renderLineHighlight: 'none' as const,
      wordWrap: 'off' as const,
      fontSize: 12,
      fontFamily:
        'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
    }),
    [canEdit, isEditing]
  )

  useEffect(() => {
    if (!isEditing) {
      setDraft(value || '')
    }
  }, [value, isEditing])

  // Copied stays until the text changes or the next press, as a pressed button's result does on every screen
  useEffect(() => {
    setCopied(false)
    setCopyFailed(false)
  }, [draft])


  useEffect(() => {
    if (!applySuccess) return
    const timer = setTimeout(() => setApplySuccess(false), 3000)
    return () => clearTimeout(timer)
  }, [applySuccess])

  useEffect(() => {
    if (!onDirtyChange) return
    const dirty = isEditing && draft !== (value || '')
    onDirtyChange(dirty)
  }, [draft, isEditing, onDirtyChange, value])

  useEffect(() => {
    onEditChange?.(isEditing && draft !== opened ? { text: draft, opened } : null)
    // once per change of the edit, not of the caller's function
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, isEditing, opened])

  // The pressed button is gone (or was disabled while applying), so the focus fell to the page (WCAG 2.4.3). A disabled
  // button takes no focus, so the move also waits out a read of the YAML, which the drawer makes after every Apply.
  useEffect(() => {
    if (!focusNext || isApplying || !isReady) return
    const next = focusNext === 'editor' ? editorRef.current : focusNext === 'edit' ? editButtonRef.current : applyButtonRef.current
    // Edit pressed before Monaco has mounted: the request waits for the mount
    if (focusNext === 'editor' && !next) return
    refocusIfDropped(document, next)
    setFocusNext(null)
  }, [focusNext, isApplying, isReady, editorMounted])

  const handleEditorMount: OnMount = (editor, monaco) => {
    editorRef.current = editor
    setEditorMounted(true)
    followTabMovesFocus(editor, monaco.editor.EditorOption.tabFocusMode, setTabMovesFocus)
    // what Kubernetes says of the field under the pointer, for a built-in kind and only once the text is read
    hoverRef.current?.dispose()
    // a fake Monaco without languages (the tests') has none to register with
    if (typeof monaco.languages?.registerHoverProvider !== 'function') return
    hoverRef.current = monaco.languages.registerHoverProvider('yaml', {
      provideHover: async (model: { uri: { toString(): string }; getValue(): string }, position: { lineNumber: number; column: number }) => {
        if (model.uri.toString() !== editor.getModel()?.uri.toString()) return null
        const place = placeOf(model.getValue(), position.lineNumber)
        if (!place) return null
        if (position.column < place.keyFrom || position.column > place.keyTo) return null
        const doc = await lookupFieldDoc(place.apiVersion, place.kind, place.path)
        if (!doc) return null
        return { contents: [{ value: doc.text }, { value: doc.crd ? `CRD ${doc.crd}` : `Kubernetes v${doc.version}` }] }
      },
    })
  }
  useEffect(() => () => hoverRef.current?.dispose(), [])

  const handleCopy = async () => {
    if (!draft) return
    const ok = await copyText(draft)
    setCopied(ok)
    setCopyFailed(!ok)
  }

  const handleEditorChange = (nextValue?: string) => {
    setDraft(nextValue ?? '')
  }

  const handleApply = async () => {
    if (!onApply) return
    setApplyError(null)
    setIsApplying(true)
    const sanitized = draft.replace(/\t/g, '  ')
    if (sanitized !== draft) {
      setDraft(sanitized)
    }
    try {
      if (!(await onApply(sanitized, opened))) {
        setFocusNext('apply')
        return
      }
      // said here too: the editor may be gone by the time the save answers
      onEditChange?.(null)
      setIsEditing(false)
      setApplySuccess(true)
      setFocusNext('edit')
      onApplySuccess?.()
    } catch (err: any) {
      const detail = err?.response?.data?.detail || err?.message || labels.error
      setApplyError(String(detail))
      setFocusNext('apply')
      onApplyError?.(String(detail))
    } finally {
      setIsApplying(false)
    }
  }

  // a Dock window is low: the editor takes what is left and scrolls by itself, its buttons stay in sight
  const floor = useContext(DockWindowContext) ? 'min-h-32' : 'min-h-[520px]'
  const sentText = draft.replace(/\t/g, '  ')
  const applyFromPreview = () => {
    setPreviewing(false)
    void handleApply()
  }

  // What the last press came to, said once the focus has moved, or when it will not move
  const result = toast ?? (applyError ? { type: 'error' as const, message: applyError } : showInlineApplied && applySuccess ? { type: 'success' as const, message: labels.applied } : null)
  const settled = !isApplying && (!focusNext || !isReady)

  return (
    <div className="flex min-w-0 flex-col h-full">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 pt-4 pb-3">
        <p className="min-w-0 text-xs text-fg-neutral-muted [overflow-wrap:anywhere]">{labels.title}</p>
        <div className="flex flex-wrap items-center gap-2">
          {/* aria-disabled during a read, not disabled: a disabled button drops the focus it had to the page */}
          <ActionButton
            size="xsmall"
            onClick={() => { if (!isRefreshing) onRefresh?.() }}
            disabled={!isReady}
            aria-disabled={isRefreshing || undefined}
            className="aria-disabled:opacity-50"
          >
            {labels.refresh}
          </ActionButton>
          <ActionButton
            size="xsmall"
            onClick={handleCopy}
            disabled={!isReady || !draft}
            className={`relative justify-center min-w-[52px] ${
              copied ? 'text-fg-positive-contrast' : copyFailed ? 'text-fg-critical' : ''
            }`}
            title={copyFailed ? t('common.copyFailed', { defaultValue: 'Not copied: the browser did not take it. Select the text and copy it yourself.' }) : undefined}
            data-testid="yaml-copy"
          >
            {copied ? t('common.copied', { defaultValue: 'Copied' }) : copyFailed ? t('common.notCopied', { defaultValue: 'Not copied' }) : labels.copy}
          </ActionButton>
          {canEdit && (
            <>
              {/* keyed, so Apply never takes over the pressed Edit and its focus */}
              {isEditing ? (
                <>
                  {renderPreview && (
                    <ActionButton
            size="xsmall"
                      key="preview"
                      onClick={() => setPreviewing(true)}
                      disabled={isApplying || !isReady || sentText === opened}
                      data-testid="yaml-preview-open"
                    >
                      {t('yamlPreview.button', { defaultValue: 'Preview changes' })}
                    </ActionButton>
                  )}
                  <ActionButton
            size="xsmall"
                    key="apply"
                    ref={applyButtonRef}
                    onClick={handleApply}
                    disabled={isApplying || !isReady}
                    variant="brandSolid"
                  >
                    {isApplying ? labels.applying : labels.apply}
                  </ActionButton>
                  <ActionButton
            size="xsmall"
                    key="cancel"
                    onClick={() => {
                      setIsEditing(false)
                      setDraft(value || '')
                      setFocusNext('edit')
                    }}
                    disabled={!isReady}
                  >
                    {labels.cancel}
                  </ActionButton>
                </>
              ) : (
                <ActionButton
            size="xsmall"
                  key="edit"
                  ref={editButtonRef}
                  onClick={() => {
                    setOpened(draft)
                    setIsEditing(true)
                    setFocusNext('editor')
                  }}
                  disabled={!isReady}
                >
                  {labels.edit}
                </ActionButton>
              )}
            </>
          )}
        </div>
      </div>

      {previewing && renderPreview?.({ text: sentText, opened, applying: isApplying, onBack: () => setPreviewing(false), onApply: applyFromPreview })}

      {/* Editor */}
      {isLoading && !value ? (
        <div className="px-5 py-8 text-fg-neutral-muted text-sm">{labels.loading}</div>
      ) : error ? (
        <div className="px-5 py-8 text-fg-critical text-sm break-words" role="alert" data-testid="yaml-read-error">{error || labels.error}</div>
      ) : (
        <div className={`relative min-w-0 flex-1 ${floor}`}>
          <div className={`h-full ${floor} border-y border-stroke-neutral-muted overflow-hidden`}>
            <Editor
              height="100%"
              theme="vs-dark"
              language="yaml"
              value={draft}
              onChange={handleEditorChange}
              onMount={handleEditorMount}
              options={editorOptions}
              loading={<div className="p-3 text-xs text-fg-neutral-muted">{labels.loading}</div>}
            />
          </div>
        </div>
      )}

      {/* Footer hints */}
      <div className="px-5 py-3 space-y-1 [overflow-wrap:anywhere]">
        {isRefreshing && (
          <p className="text-xs text-fg-neutral-muted">{labels.refreshing}</p>
        )}
        <p className="text-xs text-fg-neutral-muted">
          {canEdit && isEditing ? labels.editHint : labels.readonly}
        </p>
        {canEdit && isEditing && (
          <p className="text-xs text-fg-neutral-muted" data-testid="yaml-editor-tab-hint" data-tab-moves-focus={tabMovesFocus ? 'true' : 'false'}>
            {tabMovesFocus
              ? t('keyboardHelp.editorTabMovesFocus', { key: tabFocusKeyNames(isMacPlatform()).label, defaultValue: 'Tab moves the focus out of the editor. Press {{key}} to indent with Tab again.' })
              : t('keyboardHelp.editorTab', { key: tabFocusKeyNames(isMacPlatform()).label, defaultValue: 'Tab indents. Press {{key}} to move the focus with Tab instead.' })}
          </p>
        )}
        {note && <p className="text-xs text-fg-neutral-muted" data-testid="yaml-editor-note">{note}</p>}
        {applyError && <p className="text-xs text-fg-critical" aria-hidden="true">{applyError}</p>}
        {toast && !said.has(toast) && <SnackbarNotice message={toast.message} tone={toast.type === 'success' ? 'positive' : 'critical'} testId="yaml-apply-toast" noticeKey={noticeKey} silent onShown={() => said.add(toast)} />}
        {showInlineApplied && applySuccess && !toast && <SnackbarNotice message={labels.applied} tone="positive" testId="yaml-applied" noticeKey={noticeKey} silent onShown={keep} />}
        {/* The refusal line above is hidden from assistive technology: these two regions say what an Apply came to. They are
            there before their words, and take them once the focus has moved to Edit or back to Apply, since words in a
            region made with them, or set while the focus moves, went unsaid (VoiceOver). */}
        <p className="sr-only" role="status" data-testid="yaml-result-status">{settled && result?.type === 'success' ? result.message : ''}</p>
        <p className="sr-only" role="alert" data-testid="yaml-result-alert">{settled && result?.type === 'error' ? result.message : ''}</p>
      </div>
    </div>
  )
}
