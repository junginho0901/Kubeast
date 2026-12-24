import { useContext, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmContext } from '@/services/confirm'

import Editor from '@/components/monaco/CodeEditor'
import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { dashboardsApi } from '../api'
import type { Dashboard, Problem } from '../model'
import { errorText } from '../variableState'
import { ServiceProblems } from './fields'
import { readText, toText, type TextProblem } from './jsonText'

const OPTIONS = {
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  renderLineHighlight: 'none' as const,
  wordWrap: 'off' as const,
  fontSize: 12,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
}

export interface JsonEditorProps {
  doc: Dashboard
  onApply: (doc: Dashboard) => void
  onClose: () => void
}

// The whole document as JSON, in the editor window the console's YAML screens use. "Check" asks the service's validate
// when it is pressed (never while typing); "Apply" puts the text into the draft, which Save then writes as any change.
export default function JsonEditor({ doc, onApply, onClose }: JsonEditorProps) {
  const { t } = useTranslation()
  const initial = useMemo(() => toText(doc), [doc])
  const [text, setText] = useState(initial)
  const [problems, setProblems] = useState<Problem[]>([])
  const [checked, setChecked] = useState<'' | 'valid' | 'invalid' | 'failed'>('')
  const [busy, setBusy] = useState(false)
  const [reason, setReason] = useState('')

  const confirm = useContext(ConfirmContext)
  // Esc, a click outside and Cancel ask before typed text is thrown away
  const close = async () => {
    if (text !== initial && confirm && !(await confirm({ title: t('dashboards.edit.json.discardTitle'), message: t('dashboards.edit.json.discardMessage'), confirmLabel: t('dashboards.edit.json.discardConfirm'), danger: true }))) return
    onClose()
  }
  const edit = (value: string | undefined) => {
    setText(value ?? '')
    setChecked('')
    setProblems([])
  }
  const inWords = (list: TextProblem[]): Problem[] => list.map((p) => ({ path: p.path, message: t(`dashboards.edit.json.refuse.${p.key}`, p.params ?? {}) }))
  const check = async () => {
    const read = readText(text, doc)
    if (!read.ok) {
      setProblems(inWords(read.problems))
      setChecked('invalid')
      return
    }
    setBusy(true)
    try {
      const answer = await dashboardsApi.validate(read.doc)
      setProblems(answer.problems)
      setChecked(answer.valid ? 'valid' : 'invalid')
    } catch (e) {
      setReason(errorText(e))
      setChecked('failed')
    } finally {
      setBusy(false)
    }
  }
  const apply = () => {
    const read = readText(text, doc)
    if (!read.ok) {
      setProblems(inWords(read.problems))
      setChecked('invalid')
      return
    }
    onApply(read.doc)
  }

  return (
    <Dialog
      size="lg"
      title={t('dashboards.edit.json.title')}
      onClose={() => void close()}
      busy={busy}
      testId="json-editor"
      body="fill"
      footerStart={checked === 'valid' ? <span role="status" className="text-fg-neutral" data-testid="json-valid">{t('dashboards.edit.json.valid')}</span> : undefined}
      footer={(
        <>
          <ActionButton size="small" className="hit-area-40" onClick={() => void close()} disabled={busy} data-testid="json-cancel">{t('common.cancel', { defaultValue: 'Cancel' })}</ActionButton>
          <ActionButton size="small" className="hit-area-40" onClick={() => void check()} loading={busy} disabled={busy} data-testid="json-check">{t('dashboards.edit.json.check')}</ActionButton>
          <ActionButton size="small" variant="brandSolid" onClick={apply} disabled={busy} data-testid="json-apply">{t('dashboards.edit.json.apply')}</ActionButton>
        </>
      )}
    >
      <p className="px-5 py-2 text-xs text-fg-neutral-muted">{t('dashboards.edit.json.hint')}</p>
      <div className="h-[55vh] min-h-[320px] border-y border-stroke-neutral-muted" data-testid="json-text">
        <Editor height="100%" theme="vs-dark" language="json" value={text} onChange={edit} options={OPTIONS} />
      </div>
      {checked === 'failed' && <p role="alert" className="px-5 pt-2 text-xs text-fg-critical" data-testid="json-failed">{t('dashboards.edit.json.failed', { reason })}</p>}
      {problems.length > 0 && <div className="px-5 pt-2"><ServiceProblems problems={problems} title={t('dashboards.edit.json.problems')} testId="json-problems" /></div>}
    </Dialog>
  )
}
