import { useTranslation } from 'react-i18next'

import { useObsSources } from '@/hooks/useObsSources'
import { ruleDraftOn } from './ruleDraft'
import { useRuleCrd } from './useRuleCrd'

/**
 * The panel menu's "Make an alert rule" line. It is drawn only inside an open menu, so the source reads it needs (the
 * cluster's features, which the console holds, the Prometheus status once a minute and the cluster's CRD list once in ten
 * minutes) are made when a person opens a menu and never for a dashboard that is only looked at. It draws nothing until
 * Prometheus, the AI chat and the PrometheusRule kind are all known to be there.
 */
export default function RuleDraftMenuItem({ cluster, className, onOpen }: { cluster: string; className: string; onOpen: () => void }) {
  const { t } = useTranslation()
  const sources = useObsSources(cluster)
  const crd = useRuleCrd(cluster, sources.sources.prometheus === 'on' && sources.sources.ai === 'on')
  if (!ruleDraftOn(sources, crd)) return null
  return <button type="button" className={className} onClick={onOpen} data-testid="panel-menu-rule-draft">{t('dashboards.panel.ruleDraft')}</button>
}
