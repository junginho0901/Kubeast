import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Field } from '@/components/ui/Field'
import SuggestInput from '@/components/ui/SuggestInput'
import { FieldSelect } from '../edit/controls'
import { DRAWN_KINDS } from '../model'
import type { Ask } from './assist'

// The AI's questions as choices. A namespace or metric is searched in the store by what is typed, so a name past the first
// 200 is reached; when the list cannot be read the reason is said and the name is typed. A range and a kind are fixed lists.
// Nothing is asked of the AI until the button (or Enter) is pressed. Do not put this inside another form.

export interface NameChoices { items: string[]; truncated?: boolean; failed?: string }

export type LoadNames = (field: 'namespace' | 'metric', typed: string) => Promise<NameChoices>

const RANGES = ['now-1h', 'now-6h', 'now-24h', 'now-7d']
const KINDS = DRAWN_KINDS.filter((k) => k !== 'text')
const TYPING_MS = 250

interface ChoiceProps {
  ask: Ask
  value: string
  // a choice of a list; for the range, the caller also puts it in the time box
  onChoose: (field: string, value: string) => void
  load: LoadNames
  disabled?: boolean
}

function NameChoice({ ask, value, onChoose, load, disabled }: ChoiceProps & { ask: { field: 'namespace' | 'metric' } }) {
  const { t } = useTranslation()
  const [read, setRead] = useState<NameChoices>({ items: [] })
  const loader = useRef(load)
  useEffect(() => { loader.current = load }, [load])
  const first = useRef(true)
  useEffect(() => {
    let live = true
    const run = () => {
      void loader.current(ask.field, value).then(
        (r) => { if (live) setRead(r) },
        (err: { message?: string }) => { if (live) setRead({ items: [], failed: err.message ?? String(err) }) },
      )
    }
    // the first read is at once; typing waits until it pauses
    const timer = setTimeout(run, first.current ? 0 : TYPING_MS)
    first.current = false
    return () => { live = false; clearTimeout(timer) }
  }, [ask.field, value])
  const label = ask.question || t(`dashboards.ai.ask.${ask.field}`)
  const hint = read.failed ? t('dashboards.aiFacts.ask.unread', { reason: read.failed }) : read.truncated ? t('dashboards.aiFacts.ask.cut') : undefined
  return (
    <Field className="min-w-48" label={label} hint={hint}>
      {(ids) => (
        <SuggestInput {...ids} size="small" value={value} maxLength={200} disabled={disabled} placeholder={t('dashboards.ai.choose')}
          onChange={(v) => onChoose(ask.field, v)} suggestions={read.items} data-testid={`ai-ask-${ask.field}`} />
      )}
    </Field>
  )
}

function Choice(props: ChoiceProps) {
  const { t } = useTranslation()
  const { ask, value, onChoose, disabled } = props
  if (ask.field === 'namespace' || ask.field === 'metric') return <NameChoice {...props} ask={{ ...ask, field: ask.field }} />
  const label = ask.question || t(`dashboards.ai.ask.${ask.field}`)
  const options = (ask.field === 'range' ? RANGES : KINDS).map((o) => ({ value: o, label: o }))
  return (
    <Field className="min-w-48" label={label}>
      {(ids) => <FieldSelect ids={ids} size="small" value={value} disabled={disabled} onChange={(v) => onChoose(ask.field, v)} options={options} placeholder={t('dashboards.ai.choose')} testId={`ai-ask-${ask.field}`} />}
    </Field>
  )
}

export interface AskChoicesProps {
  asks: readonly Ask[]
  answers: Readonly<Record<string, string>>
  onChoose: (field: string, value: string) => void
  onSubmit: () => void
  load: LoadNames
  busy?: boolean
}

export function AskChoices({ asks, answers, onChoose, onSubmit, load, busy }: AskChoicesProps) {
  const { t } = useTranslation()
  if (asks.length === 0) return null
  const answered = asks.every((a) => !!answers[a.field]?.trim())
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (answered && !busy) onSubmit() }} data-testid="ai-asks">
      {asks.map((a) => <Choice key={a.field} ask={a} value={answers[a.field] ?? ''} onChoose={onChoose} load={load} disabled={busy} />)}
      <ActionButton type="submit" size="small" variant="brandSolid" loading={busy} disabled={!answered} data-testid="ai-answer">{t('dashboards.ai.continue')}</ActionButton>
    </form>
  )
}
