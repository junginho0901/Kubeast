import { useTranslation } from 'react-i18next'

// Previous and next for the rows of a state panel that hold more rows than a page (Grafana's perPage).
export default function RowPager({ page, pages, onPage }: { page: number; pages: number; onPage: (p: number) => void }) {
  const { t } = useTranslation()
  if (pages <= 1) return null
  return (
    <div className="flex items-center justify-end gap-2 text-xs text-slate-400" data-testid="row-pager">
      <button type="button" className="btn-row" disabled={page === 0} onClick={() => onPage(page - 1)}>{t('dashboards.chart.pagePrev')}</button>
      <span>{t('dashboards.chart.pageOf', { page: page + 1, pages })}</span>
      <button type="button" className="btn-row" disabled={page >= pages - 1} onClick={() => onPage(page + 1)}>{t('dashboards.chart.pageNext')}</button>
    </div>
  )
}
