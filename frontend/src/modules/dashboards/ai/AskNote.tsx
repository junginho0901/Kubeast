import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Copy } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { Box } from '@/components/ui/Box'
import { useCluster } from '@/contexts/ClusterContext'
import { uiLang } from '@/utils/uiLang'
import { pressNote, type NoteRequestInput } from './noteRequest'
import { TokenLine } from './AnswerParts'
import type { AssistAnswer } from './assist'
import { useViewAssistAccess } from './useViewAssist'

// The AI button of one screen's help over a small note (askNote.ts). Shown only while the AI is on and the person holds the
// assist and dashboard read grants; pressed, it makes one request and shows the text; it never asks on its own.

interface Scope { cluster: string; dashboardId: string }
const NO_SCOPE: Scope = { cluster: '', dashboardId: '' }
const ScopeContext = createContext<Scope>(NO_SCOPE)

/** The cluster and dashboard the AI buttons below it work on (the editor and the view set them); without one, the cluster chosen in the header. */
export function AskNoteScope({ cluster, dashboardId = '', children }: { cluster: string; dashboardId?: string; children: ReactNode }) {
  return <ScopeContext.Provider value={{ cluster, dashboardId }}>{children}</ScopeContext.Provider>
}

export interface AskNoteProps {
  // what the request holds: built when the button is pressed, so nothing is worked out for a screen nobody asks about
  request: () => Omit<NoteRequestInput, 'lang' | 'dashboardId'>
  label: string
  testId: string
  // the answer is a text to copy (a rule file) rather than a sentence
  card?: boolean
  disabled?: boolean
  // the text goes into a field of the person's draft by the person's press (never on its own): a title, a note
  onUse?: (text: string) => void
  // reads the model's text before it is shown: a reason (a key of dashboards.ai.cells.invalid) keeps it off the screen and says why
  validate?: (text: string) => string | null
}

/** The button and, under it, the model's text, the failure or the tokens of the press; nothing at all while the AI is off. */
export default function AskNote({ request, label, testId, card = false, disabled = false, onUse, validate }: AskNoteProps) {
  const { t } = useTranslation()
  const scope = useContext(ScopeContext)
  const { currentCluster } = useCluster()
  const cluster = scope.cluster || currentCluster || ''
  const access = useViewAssistAccess(cluster, cluster)
  const [busy, setBusy] = useState(false)
  const [text, setText] = useState('')
  const [failure, setFailure] = useState('')
  const [cut, setCut] = useState(false)
  const [answer, setAnswer] = useState<Pick<AssistAnswer, 'model' | 'usage'> | null>(null)
  const [estimate, setEstimate] = useState<number | null>(null)
  const [copied, setCopied] = useState(false)
  const working = useRef(false)
  const press = useCallback(async () => {
    if (working.current) return
    setBusy(true)
    setFailure('')
    setText('')
    setCut(false)
    setCopied(false)
    const done = await pressNote(working, { input: { ...request(), lang: uiLang(), dashboardId: scope.dashboardId }, cluster, validate })
    if (!done) return
    setEstimate(done.estimate)
    setAnswer({ model: done.model, usage: done.usage })
    setText(done.text)
    setCut(!!done.cut)
    const f = done.failure
    setFailure(!f ? '' : f.code === 'unreadable' ? t('dashboards.ai.unreadable') : f.code === 'too_large' ? t('dashboards.ai.cells.tooLarge') : f.code === 'invalid' ? t(`dashboards.ai.cells.invalid.${f.reason}`) : t('dashboards.ai.failed', { reason: f.reason }))
    setBusy(false)
  }, [request, scope.dashboardId, cluster, t, validate])
  if (!access.explain) return null
  return (
    <div className="flex flex-col gap-1" data-testid={`${testId}-box`}>
      <div>
        <ActionButton size="xsmall" loading={busy} disabled={busy || disabled} onClick={() => void press()} data-testid={testId}>{label}</ActionButton>
      </div>
      {busy && <p className="text-xs text-fg-neutral-muted" role="status">{t('dashboards.ai.working')}</p>}
      {failure && <p role="alert" className="text-xs text-fg-critical" data-testid={`${testId}-failure`}>{failure}</p>}
      {text && !card && <p className="whitespace-pre-wrap text-sm text-fg-neutral [overflow-wrap:anywhere]" data-testid={`${testId}-text`}>{text}</p>}
      {cut && <p role="status" className="text-xs text-fg-warning-contrast" data-testid={`${testId}-cut`}>{t('dashboards.aiDraftView.cut')}</p>}
      {text && !card && onUse && <div><ActionButton size="xsmall" onClick={() => onUse(text)} data-testid={`${testId}-use`}>{t('dashboards.ai.cells.use')}</ActionButton></div>}
      {text && card && (
        <Box padding="sm" data-testid={`${testId}-card`}>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap font-mono text-xs text-fg-neutral [overflow-wrap:anywhere]" data-testid={`${testId}-text`}>{text}</pre>
          <ActionButton
            size="xsmall" className="mt-1"
            prefixIcon={copied ? <Check aria-hidden className="h-3.5 w-3.5" /> : <Copy aria-hidden className="h-3.5 w-3.5" />}
            onClick={() => { void navigator.clipboard?.writeText(text).then(() => setCopied(true)).catch(() => undefined) }}
            data-testid={`${testId}-copy`}
          >
            {copied ? t('dashboards.ai.cells.copied') : t('dashboards.ai.cells.copyDraft')}
          </ActionButton>
          <p className="mt-1 text-xs text-fg-neutral-muted">{t('dashboards.ai.cells.draftNote')}</p>
        </Box>
      )}
      {(text || failure || cut) && <TokenLine estimate={estimate} usage={answer?.usage} model={answer?.model} />}
    </div>
  )
}
