// What a check answered: its warnings and the yaml the server would write.

import { useTranslation } from 'react-i18next'

import { Box } from '@/components/ui/Box'
import type { AlertingRuleCheck } from '@/services/api/alerting'
import { warningText } from './ruleText'

export function CheckResult({ check, old }: { check: AlertingRuleCheck; old: boolean }) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col gap-1" data-testid="rule-check-result" data-current={old ? 'no' : 'yes'}>
      {old && <p className="text-xs text-fg-warning-contrast">{t('dashboards.rulesEdit.checkOld')}</p>}
      {check.warnings?.length ? (
        <ul className="list-none text-xs text-fg-warning-contrast" data-testid="rule-check-warnings">
          {check.warnings.map((w, n) => <li key={n}>{warningText(t, w.code, w.detail)}</li>)}
        </ul>
      ) : (
        <p role="status" className="text-xs text-fg-neutral">{t('dashboards.rulesEdit.checkOk')}</p>
      )}
      <Box padding="none">
        <pre className="max-h-64 overflow-auto p-2 font-mono text-xs text-fg-neutral" data-testid="rule-check-yaml">{check.yaml}</pre>
      </Box>
    </div>
  )
}
