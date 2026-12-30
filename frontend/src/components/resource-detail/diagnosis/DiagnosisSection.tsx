import { useContext } from 'react'
import { useTranslation } from 'react-i18next'
import { InfoSection } from '../DetailCommon'
import { ResourceLink } from '../ResourceLink'
import { LogScopeContext, requestLogs } from '@/components/logs/logRequest'
import { diagnosisTitle, type Diagnosis, type DiagnosisAction, type DiagnosisItem } from './diagnose'
import { LinkButton } from '@/components/ui/LinkButton'
import { AlertTriangle, CircleAlert, Info } from '@/components/ui/icons'

// the shape says the severity as well as the colour
const MARK = {
  critical: [CircleAlert, 'text-fg-critical'],
  warning: [AlertTriangle, 'text-fg-warning'],
  info: [Info, 'text-fg-neutral-muted'],
} as const

// within the drawer or Dock window the press was made in: both may show the same parts
function scrollToPart(from: Element, target: string) {
  ;(from.closest('[data-detail-scope]') ?? document).querySelector(`[data-diagnosis-target="${target}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function Action({ action, namespace }: { action: DiagnosisAction; namespace: string }) {
  const { t } = useTranslation()
  const scope = useContext(LogScopeContext)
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
    <LinkButton
      onClick={(e: { currentTarget: Element }) => {
        if (action.kind === 'logs') requestLogs({ container: action.container, previous: action.previous }, scope)
        scrollToPart(e.currentTarget, target)
      }}
    >
      {label}
    </LinkButton>
  )
}

function Mark({ severity }: { severity: DiagnosisItem['severity'] }) {
  const [Icon, tone] = MARK[severity]
  return <Icon aria-hidden className={`mt-0.5 h-4 w-4 shrink-0 ${tone}`} />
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
            <Mark severity={item.severity} />
            <div className="min-w-0 space-y-0.5 text-xs">
              <p className="text-sm font-medium text-fg-neutral break-words">
                <span className="sr-only">{t(`diagnosis.severity.${item.severity}`, { defaultValue: item.severity })}: </span>
                {t(`diagnosis.code.${item.code}`, { defaultValue: item.code })}
                {item.container ? ` · ${item.container}` : ''}
                {item.reason ? ` · ${item.reason}` : ''}
              </p>
              {item.message && <p className="text-fg-neutral break-words whitespace-pre-wrap">{item.message}</p>}
              {item.facts.map((f, j) => (
                <p key={j} className="text-fg-neutral-muted break-words">{t(f.key, { defaultValue: f.en, ...f.values })}</p>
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
          <li className="text-xs text-fg-neutral-muted">{t('diagnosis.omitted', { defaultValue: '{{n}} more not shown.', n: diagnosis.omitted })}</li>
        )}
        {diagnosis.eventsError && (
          <li role="alert" className="text-xs text-fg-warning-contrast break-words" data-testid="diagnosis-events-error">
            {diagnosis.eventsReadBefore
              ? t('diagnosis.eventsNotReadAgain', { defaultValue: 'Could not read the events again: {{reason}}', reason: diagnosis.eventsError })
              : t('diagnosis.eventsFailed', { defaultValue: 'Could not read the events: {{reason}}', reason: diagnosis.eventsError })}
          </li>
        )}
      </ul>
    </InfoSection>
  )
}
