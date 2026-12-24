import { useTranslation } from 'react-i18next'
import type { ReactNode } from 'react'

import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Chip, ChipGroup } from '@/components/ui/Chip'
import { Table, TableBody } from '@/components/ui/Table'
import '../../strings'
import { PLAYBOOKS, type Playbook, type StepDef } from './playbooks'
import RouteCheckCard from './RouteCheckCard'
import { nextStep, type Run, type StepAnswer } from './run'

const P = 'dashboards.guided'

function Numbers({ answer }: { answer: StepAnswer }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-1" data-testid="guided-answer">
      {answer.noData ? (
        <p className="text-xs text-fg-neutral-muted" data-testid="guided-nodata">{t(`${P}.noData`)}</p>
      ) : (
        <>
          {answer.say && <p className="text-xs text-fg-neutral" data-testid="guided-say">{answer.say}</p>}
          {answer.invalid && <p className="text-xs text-fg-neutral-muted">{t(`${P}.invalid`)}</p>}
        </>
      )}
      {answer.rows.some((r) => r.series_total > 0) && (
        <Table size="dense" className="text-fg-neutral" data-testid="guided-numbers">
          <TableBody divided={false}>
            {answer.rows.filter((r) => r.series_total > 0).map((r) => (
              <tr key={r.ref_id}>
                <td className="pr-2 align-top text-fg-neutral-muted">{r.what}</td>
                <td className="font-mono">{r.series.map((s) => `${s.last} (${s.min}~${s.max}, ${t(`${P}.trend.${s.trend}`)})`).join('; ')}</td>
              </tr>
            ))}
          </TableBody>
        </Table>
      )}
      <p className="text-t1 text-fg-neutral-subtle" data-testid="guided-reads">{t(`${P}.readCount`, { count: answer.reads })}</p>
      {answer.notes.length > 0 && <p className="text-t1 text-fg-neutral-subtle">{answer.notes.join('; ')}</p>}
    </div>
  )
}

// What the guided checks draw: the four symptoms, the chosen one's steps (the ones the person may see), the answers of
// the steps done and one button for the next step. Choosing a symptom and opening this draw nothing from the server:
// only the button asks, and only for the step it names.
export default function GuidedView({ playbook, steps, run, busy, failure, first, onPlaybook, onPress }: {
  playbook: Playbook | null
  steps: readonly StepDef[]
  run: Run
  busy: boolean
  failure: string
  first: ReactNode
  onPlaybook: (p: Playbook) => void
  onPress: (id: string) => void
}) {
  const { t } = useTranslation()
  const next = nextStep(steps, run)
  return (
    <Callout tone="magic" data-testid="alert-guided">
    <div className="space-y-2">
      <div>
        <h3 className="text-label-title text-fg-neutral-muted">{t(`${P}.title`)}</h3>
        <p className="text-xs text-fg-neutral-subtle">{t(`${P}.note`)}</p>
      </div>
      <ChipGroup aria-label={t(`${P}.symptoms`)}>
        {PLAYBOOKS.map((p) => (
          <Chip key={p} size="tiny" selected={playbook === p} data-testid={`guided-symptom-${p}`} onClick={() => onPlaybook(p)}>
            {t(`${P}.symptom.${p}`)}
          </Chip>
        ))}
      </ChipGroup>
      {playbook && (
        <ol className="space-y-2" data-testid="guided-steps">
          {steps.map((s) => {
            const done = run.done.includes(s.id)
            return (
              <li key={s.id} data-testid={`guided-step-${s.id}`} data-done={done}>
                <p className="text-xs font-semibold text-fg-neutral-muted">{t(s.id === 'first' ? `${P}.step.first` : `${P}.step.${playbook}.${s.id}`)}</p>
                {done && (s.id === 'first' ? first : run.answers[s.id]?.routes
                  ? <RouteCheckCard check={run.answers[s.id].routes!} reads={run.answers[s.id].reads} />
                  : run.answers[s.id] && <Numbers answer={run.answers[s.id]} />)}
                {!done && next?.id === s.id && (
                  <ActionButton size="xsmall" progressWords loading={busy} disabled={busy} data-testid="guided-press" onClick={() => onPress(s.id)} className="mt-1">
                    {busy ? t(`${P}.running`) : t(`${P}.press`)}
                  </ActionButton>
                )}
              </li>
            )
          })}
        </ol>
      )}
      {failure && <p className="text-xs text-fg-critical-contrast" role="alert" data-testid="guided-failure">{failure}</p>}
    </div>
    </Callout>
  )
}
