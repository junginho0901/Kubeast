import { useTranslation } from 'react-i18next'

import '../../strings'
import type { RouteCheck } from './routeCheck'

const P = 'dashboards.guided.routes'

// The route step's card: how many Services, HTTPRoutes and Ingresses reach the workload, then one line a finding, the
// problems first in red and the notes in amber. The words are fixed per code (an unknown code shows as the code).
export default function RouteCheckCard({ check, reads }: { check: RouteCheck; reads: number }) {
  const { t } = useTranslation()
  const problems = check.findings.filter((f) => f.severity === 'problem')
  return (
    <div className="space-y-1" data-testid="guided-routes">
      <p className="text-xs text-fg-neutral" data-testid="guided-routes-summary">
        {t(`${P}.summary`, { services: check.services.length, httproutes: check.httproutes.length, ingresses: check.ingresses.length })}
      </p>
      {problems.length === 0 && (
        <p className="text-xs text-fg-neutral-muted" data-testid="guided-routes-clear">
          {check.httproutes.length + check.ingresses.length === 0 ? t(`${P}.none`) : t(`${P}.clear`)}
        </p>
      )}
      {check.findings.length > 0 && (
        <ul className="space-y-0.5" data-testid="guided-routes-findings">
          {check.findings.map((f, i) => (
            <li key={`${f.code}-${f.name}-${f.detail}-${i}`} data-code={f.code} data-severity={f.severity}
              className={`text-xs ${f.severity === 'problem' ? 'text-fg-critical-contrast' : 'text-fg-warning-contrast'}`}>
              {t(`${P}.code.${f.code}`, { name: f.name, detail: f.detail, kind: f.kind, defaultValue: f.code })}
            </li>
          ))}
        </ul>
      )}
      {check.truncated && <p className="text-t1 text-fg-neutral-subtle">{t(`${P}.truncated`)}</p>}
      <p className="text-t1 text-fg-neutral-subtle" data-testid="guided-reads">{t('dashboards.guided.readCountObjects', { count: reads })}</p>
    </div>
  )
}
