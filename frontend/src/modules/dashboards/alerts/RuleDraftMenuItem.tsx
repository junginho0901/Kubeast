import { useTranslation } from 'react-i18next'

import { WRITE_PERMISSION } from '@/components/alertEngine/model'
import { MenuItem } from '@/components/ui/Menu'
import { useObsSources } from '@/hooks/useObsSources'
import { usePermission } from '@/hooks/usePermission'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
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
  // alerting.mode c makes the rule in Kubeast's engine: no PrometheusRule kind and no AI chat are needed, only the grant
  const engine = useClusterFeatures().data?.alerting?.mode === 'c'
  const { has } = usePermission()
  const crd = useRuleCrd(cluster, !engine && sources.sources.prometheus === 'on' && sources.sources.ai === 'on')
  if (engine ? !(sources.sources.prometheus === 'on' && has(WRITE_PERMISSION, cluster)) : !ruleDraftOn(sources, crd)) return null
  return <MenuItem className={className} onSelect={onOpen} testId="panel-menu-rule-draft">{t('dashboards.panel.ruleDraft')}</MenuItem>
}
