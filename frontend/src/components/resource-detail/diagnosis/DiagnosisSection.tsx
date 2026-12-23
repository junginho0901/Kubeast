import { useTranslation } from 'react-i18next'
import { InfoSection } from '../DetailCommon'
import { ResourceLink } from '../ResourceLink'
import { requestLogs } from '@/components/logs/logRequest'
import { diagnosisTitle, type Diagnosis, type DiagnosisAction, type DiagnosisItem } from './diagnose'

const DOT: Record<DiagnosisItem['severity'], string> = { critical: 'bg-red-400', warning: 'bg-amber-400', info: 'bg-slate-400' }

function scrollToPart(target: string) {
  document.querySelector(`[data-diagnosis-target="${target}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function Action({ action, namespace }: { action: DiagnosisAction; namespace: string }) {
  const { t } = useTranslation()
  if (action.kind === 'secret') return <ResourceLink kind="Secret" name={action.name ?? ''} namespace={namespace} />
  if (action.kind === 'pvc') return <ResourceLink kind="PersistentVolumeClaim" name={action.name ?? ''} namespace={namespace} />
  if (action.kind === 'pod') return <ResourceLink kind="Pod" name={action.name ?? ''} namespace={namespace} />
  if (action.kind === 'node') return <ResourceLink kind="Node" name={action.name ?? ''} />
  const target = action.kind === 'logs' ? 'logs' : action.kind === 'container' ? 'containers' : 'events'
  const label = action.kind === 'logs'
    ? t('diagnosis.action.logs', { defaultValue: 'Logs' })
    : action.kind === 'container'
      ? t('diagnosis.action.container', { defaultValue: 'Container' })
      : t('diagnosis.action.events', { defaultValue: 'Events' })
  return (
    <button
      type="button"
      className="text-primary-400 hover:text-primary-300 hover:underline rounded-sm focus-visible:outline-2 focus-visible:outline-primary-500"
      onClick={() => {
        if (action.kind === 'logs') requestLogs({ container: action.container, previous: action.previous })
        scrollToPart(target)
      }}
    >
      {label}
    </button>
  )
}

export default function DiagnosisSection({ diagnosis, namespace }: { diagnosis: Diagnosis | undefined; namespace: string }) {
  const { t } = useTranslation()
  if (!diagnosis || (diagnosis.items.length === 0 && !diagnosis.eventsError)) return null
  // only an events read that failed, with no finding, keeps the heading it had
  const title = diagnosis.items.length === 0 ? { key: 'diagnosis.title', en: 'What is wrong' } : diagnosisTitle(diagnosis)
  return (
    <InfoSection title={t(title.key, { defaultValue: title.en })}>
      <ul className="space-y-3" data-testid="drawer-diagnosis">
        {diagnosis.items.map((item, i) => (
          <li key={`${item.code}-${item.container ?? ''}-${i}`} className="flex gap-2" data-testid={`diagnosis-${item.code}`}>
            <span aria-hidden className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[item.severity]}`} />
            <div className="min-w-0 space-y-0.5 text-xs">
              <p className="text-sm font-medium text-ink break-words">
                <span className="sr-only">{t(`diagnosis.severity.${item.severity}`, { defaultValue: item.severity })}: </span>
                {t(`diagnosis.code.${item.code}`, { defaultValue: item.code })}
                {item.container ? ` · ${item.container}` : ''}
                {item.reason ? ` · ${item.reason}` : ''}
              </p>
              {item.message && <p className="text-slate-300 break-words whitespace-pre-wrap">{item.message}</p>}
              {item.facts.map((f, j) => (
                <p key={j} className="text-slate-400 break-words">{t(f.key, { defaultValue: f.en, ...f.values })}</p>
              ))}
              {item.actions.length > 0 && (
                <p className="flex flex-wrap gap-x-3 gap-y-1 pt-0.5">
                  {item.actions.map((a, j) => <Action key={j} action={a} namespace={namespace} />)}
                </p>
              )}
            </div>
          </li>
        ))}
        {diagnosis.omitted > 0 && (
          <li className="text-xs text-slate-400">{t('diagnosis.omitted', { defaultValue: '{{n}} more not shown', n: diagnosis.omitted })}</li>
        )}
        {diagnosis.eventsError && (
          <li role="alert" className="text-xs text-amber-300 break-words" data-testid="diagnosis-events-error">
            {t('diagnosis.eventsFailed', { defaultValue: 'Could not read the events: {{reason}}', reason: diagnosis.eventsError })}
          </li>
        )}
      </ul>
    </InfoSection>
  )
}
