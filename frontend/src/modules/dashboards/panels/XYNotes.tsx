import { useTranslation } from 'react-i18next'

import type { XYPairs } from './xy'

/** What a trend or XY chart says it did not draw as asked: an x or y series the answer does not hold, clusters left out. */
export default function XYNotes({ pairs }: { pairs: XYPairs }) {
  const { t } = useTranslation()
  return (
    <>
      {pairs.xMissing && <p className="text-xs text-fg-warning-contrast" data-testid="xy-x-missing">{pairs.byTime ? t('dashboards.panel.xMissingTime', { name: pairs.xMissing }) : t('dashboards.panel.xMissing', { name: pairs.xMissing, used: pairs.xName })}</p>}
      {pairs.yMissing && <p className="text-xs text-fg-warning-contrast" data-testid="xy-y-missing">{t('dashboards.panel.yMissing', { name: pairs.yMissing })}</p>}
      {pairs.left && <p className="text-xs text-fg-warning-contrast" data-testid="xy-clusters-left">{t('dashboards.panel.xClustersLeft', { clusters: pairs.left.join(', ') })}</p>}
    </>
  )
}
