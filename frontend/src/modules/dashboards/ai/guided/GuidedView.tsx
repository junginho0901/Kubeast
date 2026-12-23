import { useTranslation } from 'react-i18next'
import type { ReactNode } from 'react'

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
        <p className="text-xs text-slate-400" data-testid="guided-nodata">{t(`${P}.noData`)}</p>
      ) : (
        <>
          {answer.say && <p className="text-xs text-slate-200" data-testid="guided-say">{answer.say}</p>}
          {answer.invalid && <p className="text-xs text-slate-400">{t(`${P}.invalid`)}</p>}
        </>
      )}
      {answer.rows.some((r) => r.series_total > 0) && (
        <table className="w-full text-xs text-slate-300" data-testid="guided-numbers">
          <tbody>
            {answer.rows.filter((r) => r.series_total > 0).map((r) => (
              <tr key={r.ref_id}>
                <td className="pr-2 align-top text-slate-400">{r.what}</td>
                <td className="font-mono">{r.series.map((s) => `${s.last} (${s.min}~${s.max}, ${t(`${P}.trend.${s.trend}`)})`).join('; ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="text-[11px] text-slate-500" data-testid="guided-reads">{t(`${P}.readCount`, { count: answer.reads })}</p>
      {answer.notes.length > 0 && <p className="text-[11px] text-slate-500">{answer.notes.join('; ')}</p>}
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
    <section className="space-y-2 rounded-lg border border-hairline p-3" data-testid="alert-guided">
      <div>
        <h3 className="text-xs font-semibold text-slate-400">{t(`${P}.title`)}</h3>
        <p className="text-xs text-slate-500">{t(`${P}.note`)}</p>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label={t(`${P}.symptoms`)}>
        {PLAYBOOKS.map((p) => (
          <button key={p} type="button" aria-pressed={playbook === p} data-testid={`guided-symptom-${p}`} onClick={() => onPlaybook(p)}
            className={`rounded border px-2 py-1 text-xs ${playbook === p ? 'border-primary-400 text-primary-300' : 'border-hairline text-slate-300'}`}>
            {t(`${P}.symptom.${p}`)}
          </button>
        ))}
      </div>
      {playbook && (
        <ol className="space-y-2" data-testid="guided-steps">
          {steps.map((s) => {
            const done = run.done.includes(s.id)
            return (
              <li key={s.id} data-testid={`guided-step-${s.id}`} data-done={done}>
                <p className="text-xs font-semibold text-slate-300">{t(s.id === 'first' ? `${P}.step.first` : `${P}.step.${playbook}.${s.id}`)}</p>
                {done && (s.id === 'first' ? first : run.answers[s.id]?.routes
                  ? <RouteCheckCard check={run.answers[s.id].routes!} reads={run.answers[s.id].reads} />
                  : run.answers[s.id] && <Numbers answer={run.answers[s.id]} />)}
                {!done && next?.id === s.id && (
                  <button type="button" disabled={busy} data-testid="guided-press" onClick={() => onPress(s.id)}
                    className="mt-1 rounded border border-hairline px-2 py-1 text-xs text-slate-200 disabled:opacity-50">
                    {busy ? t(`${P}.running`) : t(`${P}.press`)}
                  </button>
                )}
              </li>
            )
          })}
        </ol>
      )}
      {failure && <p className="text-xs text-red-300" role="alert" data-testid="guided-failure">{failure}</p>}
    </section>
  )
}
