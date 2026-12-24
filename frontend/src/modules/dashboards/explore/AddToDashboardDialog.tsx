import { useId, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { LayoutGrid } from 'lucide-react'

import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import { Segmented } from '../edit/controls'
import { readList } from '../api'
import { errorText } from '../variableState'
import type { Panel } from '../model'
import { addToDashboard, saveFailure, targetsFor, type Added } from './addToDashboard'

// The words of the window where it differs from Explore's: its title, what it says it does, its save button and the
// message of the version it saves.
export interface AddTexts {
  title: string
  subtitle: string
  save: string
  adding: string
  versionMessage: string
}

interface Props {
  // the panel as Explore drew it, without its title
  panel: Panel
  cluster: string
  range: { from: string; to: string }
  defaultTitle: string
  // resource.dashboard.write on a cluster, and a grant there that is not limited to namespaces (the service's rule)
  mayWrite: (cluster: string) => boolean
  onClose: () => void
  // opened from elsewhere than Explore (a chat graph): its words, where the panel came from (explore when not given),
  // the start of its test ids (explore-add when not given) and its layer (the floating chat's 1300 is above the modal
  // stack's first window, so a window opened from it takes the layer of the chat graph's own window)
  texts?: AddTexts
  prefix?: string
  testId?: string
  zIndex?: number
  // one line above the form (a chat graph's: its conversation is of another cluster than the one selected)
  note?: string
}

type Status = { kind: 'idle' } | { kind: 'saving' } | { kind: 'done'; added: Added } | { kind: 'failed'; reason: string }

// The window of "Add to dashboard": an existing dashboard of the cluster Explore read (or of the cluster each viewer
// picks) the person may change, or a new one of their own; the panel's title; then the save, whose outcome it says.
// The dashboards offered come from every page the service answers (readList), as the list screen reads them.
export default function AddToDashboardDialog({ panel, cluster, range, defaultTitle, mayWrite, onClose, texts, prefix = 'explore', testId = 'explore-add', zIndex, note }: Props) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const list = useQuery({ queryKey: ['dashboards', 'list', 'explore-targets'], queryFn: ({ signal }) => readList({}, signal), retry: false })
  const [mode, setMode] = useState<'existing' | 'new'>('existing')
  const [filter, setFilter] = useState('')
  const [picked, setPicked] = useState('')
  const [title, setTitle] = useState(defaultTitle)
  const [newTitle, setNewTitle] = useState('')
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const radios = useId()
  const describedBy = useId()
  const words: AddTexts = texts ?? {
    title: t('dashboards.explore.add.title'),
    subtitle: t('dashboards.explore.add.subtitle'),
    save: t('dashboards.explore.add.save'),
    adding: t('dashboards.explore.add.adding'),
    versionMessage: t('dashboards.explore.add.versionMessage'),
  }

  const targets = useMemo(() => targetsFor(list.data?.items ?? [], cluster, mayWrite), [list.data, cluster, mayWrite])
  const f = filter.trim().toLowerCase()
  const shown = f ? targets.filter((d) => d.title.toLowerCase().includes(f) || (d.folder ?? '').toLowerCase().includes(f)) : targets
  const busy = status.kind === 'saving'
  const ready = !!title.trim() && (mode === 'existing' ? !!picked : !!newTitle.trim())

  const save = async () => {
    if (!ready || busy) return
    setStatus({ kind: 'saving' })
    const named: Panel = { ...panel, title: title.trim() }
    try {
      const added = await addToDashboard(
        mode === 'existing' ? { kind: 'existing', id: picked } : { kind: 'new', title: newTitle.trim(), cluster, range },
        named,
        words.versionMessage,
        Date.now,
        prefix,
      )
      void queryClient.invalidateQueries({ queryKey: ['dashboards'], predicate: (q) => ['list', 'one'].includes(String(q.queryKey[1])) })
      setStatus({ kind: 'done', added })
    } catch (err) {
      setStatus({ kind: 'failed', reason: saveFailure(err) })
    }
  }

  const label = 'block text-xs font-semibold text-slate-400 mb-1'
  const input = 'h-10 w-full rounded-lg border border-control bg-slate-700 px-3 text-sm text-ink placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-primary-500'
  const choice = 'flex min-h-6 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm text-ink hover:bg-slate-700 has-focus-visible:outline-2 has-focus-visible:outline-primary-400'

  if (status.kind === 'done') {
    return (
      <ModalFrame
        title={words.title}
        icon={<LayoutGrid aria-hidden className="h-5 w-5 text-slate-400" />}
        onClose={onClose}
        describedBy={describedBy}
        testId={`${testId}-dialog`}
        zIndex={zIndex}
        footer={<button type="button" className={modalButton.primary} onClick={onClose} data-testid={`${testId}-close`}>{t('common.close')}</button>}
      >
        <p id={describedBy} className="text-sm text-ink" data-testid={`${testId}-done`}>{t('dashboards.explore.add.added', { title: status.added.title })}</p>
        <Link to={`/dashboards/${encodeURIComponent(status.added.id)}`} className="mt-2 inline-block rounded-sm text-sm text-primary-400 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400" data-testid={`${testId}-open`}>
          {t('dashboards.explore.add.open')}
        </Link>
      </ModalFrame>
    )
  }

  return (
    <ModalFrame
      title={words.title}
      subtitle={<span id={describedBy}>{words.subtitle}</span>}
      icon={<LayoutGrid aria-hidden className="h-5 w-5 text-slate-400" />}
      onClose={onClose}
      busy={busy}
      describedBy={describedBy}
      testId={`${testId}-dialog`}
      zIndex={zIndex}
      footerStart={status.kind === 'failed' ? <span className="text-notice-text-failed" role="alert" data-testid={`${testId}-failed`}>{t('dashboards.explore.add.failed', { reason: status.reason })}</span> : undefined}
      footer={(
        <>
          <button type="button" className={modalButton.cancel} onClick={onClose} disabled={busy} data-testid={`${testId}-cancel`}>{t('common.cancel')}</button>
          <button type="button" className={modalButton.primary} onClick={() => void save()} disabled={!ready || busy} data-testid={`${testId}-save`}>
            {busy ? words.adding : words.save}
          </button>
        </>
      )}
    >
      <div className="flex flex-col gap-4">
        {note && <p className="text-xs text-ink" data-testid={`${testId}-note`}>{note}</p>}
        <div>
          <label className={label} htmlFor={`${radios}-title`}>{t('dashboards.explore.add.panelTitle')}</label>
          <input id={`${radios}-title`} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={100} className={input} data-testid={`${testId}-panel-title`} data-initial-focus />
        </div>

        <fieldset>
          <legend className={label}>{t('dashboards.explore.add.target')}</legend>
          <Segmented
            label={t('dashboards.explore.add.target')}
            value={mode}
            onChange={(m) => setMode(m as typeof mode)}
            options={(['existing', 'new'] as const).map((m) => ({ value: m, label: t(m === 'existing' ? 'dashboards.explore.add.existing' : 'dashboards.explore.add.new'), testId: `${testId}-mode-${m}` }))}
          />
        </fieldset>

        {mode === 'existing' ? (
          <div className="flex flex-col gap-2">
            <p className="text-xs text-slate-400">{t('dashboards.explore.add.listNote', { cluster })}</p>
            <input
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t('dashboards.explore.add.filter')}
              aria-label={t('dashboards.explore.add.filter')}
              className={input}
              data-testid={`${testId}-filter`}
            />
            {list.isPending && <p className="text-xs text-slate-400" data-testid={`${testId}-list-loading`}>{t('dashboards.explore.add.listLoading')}</p>}
            {list.isError && <p className="text-xs text-notice-text-failed" data-testid={`${testId}-list-failed`}>{t('dashboards.explore.add.listFailed', { reason: errorText(list.error) })}</p>}
            {list.data && (
              <fieldset className="max-h-60 overflow-y-auto rounded-lg border border-control p-1" data-list-bounded="the dashboards of one cluster the person may change, of at most 50000 read" data-testid={`${testId}-targets`}>
                <legend className="sr-only">{t('dashboards.explore.add.target')}</legend>
                {shown.map((d) => (
                  <button key={d.id} type="button" aria-pressed={picked === d.id} onClick={() => setPicked(d.id)} className={`${choice} w-full text-left aria-pressed:bg-slate-700 aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-primary-400`} data-testid={`${testId}-target`}>
                    <span className="min-w-0 flex-1 truncate">{d.title}</span>
                    <span className="shrink-0 text-xs text-slate-400">{[d.folder, d.scope.cluster === '*' ? t('dashboards.list.anyCluster') : d.scope.cluster].filter(Boolean).join(' · ')}</span>
                  </button>
                ))}
                {shown.length === 0 && <p className="px-2 py-1 text-xs text-slate-400" data-testid={`${testId}-no-targets`}>{targets.length === 0 ? t('dashboards.explore.add.noDashboards') : t('common.none')}</p>}
              </fieldset>
            )}
            {list.data?.more && <p className="text-xs text-slate-400" data-testid={`${testId}-more`}>{t('dashboards.explore.add.more', { rows: list.data.items.length.toLocaleString() })}</p>}
          </div>
        ) : (
          <div>
            <label className={label} htmlFor={`${radios}-new`}>{t('dashboards.explore.add.newTitle')}</label>
            <input id={`${radios}-new`} value={newTitle} onChange={(e) => setNewTitle(e.target.value)} maxLength={100} className={input} data-testid={`${testId}-new-title`} />
          </div>
        )}
      </div>
    </ModalFrame>
  )
}
