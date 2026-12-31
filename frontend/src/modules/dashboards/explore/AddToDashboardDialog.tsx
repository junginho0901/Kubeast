import { useId, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { LayoutGrid } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { Box } from '@/components/ui/Box'
import { Dialog } from '@/components/ui/Dialog'
import { Field, Fieldset } from '@/components/ui/Field'
import { ListItem } from '@/components/ui/ListItem'
import { LinkButton } from '@/components/ui/LinkButton'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { SearchInput } from '@/components/ui/SearchInput'
import { TextField } from '@/components/ui/TextField'
import { Segmented } from '../edit/controls'
import { readList } from '../api'
import { errorText } from '../variableState'
import { refusedViewOnlyBy } from '../writes'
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
      // "view only" turned on since the list was read: said in the console's words, and the list is read again
      const viewOnly = refusedViewOnlyBy(err)
      if (viewOnly) void queryClient.invalidateQueries({ queryKey: ['dashboards'], predicate: (q) => ['list', 'one'].includes(String(q.queryKey[1])) })
      setStatus({ kind: 'failed', reason: viewOnly ? t('dashboards.viewOnly.ask') : saveFailure(err) })
    }
  }

  if (status.kind === 'done') {
    return (
      <Dialog
        title={words.title}
        icon={<LayoutGrid aria-hidden className="h-5 w-5 text-fg-neutral-muted" />}
        onClose={onClose}
        describedBy={describedBy}
        testId={`${testId}-dialog`}
        zIndex={zIndex}
        footer={<ActionButton variant="brandSolid" size="small" onClick={onClose} data-testid={`${testId}-close`}>{t('common.close')}</ActionButton>}
      >
        <p id={describedBy} className="text-sm text-fg-neutral" data-testid={`${testId}-done`}>{t('dashboards.explore.add.added', { title: status.added.title })}</p>
        <LinkButton to={`/dashboards/${encodeURIComponent(status.added.id)}`} size="sm" className="mt-2 inline-block" data-testid={`${testId}-open`}>
          {t('dashboards.explore.add.open')}
        </LinkButton>
      </Dialog>
    )
  }

  return (
    <Dialog
      title={words.title}
      subtitle={<span id={describedBy}>{words.subtitle}</span>}
      icon={<LayoutGrid aria-hidden className="h-5 w-5 text-fg-neutral-muted" />}
      onClose={onClose}
      busy={busy}
      describedBy={describedBy}
      testId={`${testId}-dialog`}
      zIndex={zIndex}
      footerStart={status.kind === 'failed' ? <span className="text-fg-critical" role="alert" data-testid={`${testId}-failed`}>{t('dashboards.explore.add.failed', { reason: status.reason })}</span> : undefined}
      footer={(
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={busy} data-testid={`${testId}-cancel`}>{t('common.cancel')}</ActionButton>
          <ActionButton variant="brandSolid" size="small" onClick={() => void save()} disabled={!ready || busy} progressWords loading={busy} data-testid={`${testId}-save`}>
            {busy ? words.adding : words.save}
          </ActionButton>
        </>
      )}
    >
      <div className="flex flex-col gap-4">
        {note && <p className="text-xs text-fg-neutral" data-testid={`${testId}-note`}>{note}</p>}
        <Field label={t('dashboards.explore.add.panelTitle')}>
          {(ids) => <TextField {...ids} size="small" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={100} data-testid={`${testId}-panel-title`} data-initial-focus />}
        </Field>

        <Fieldset label={t('dashboards.explore.add.target')}>
          <Segmented
            label={t('dashboards.explore.add.target')}
            value={mode}
            onChange={(m) => setMode(m as typeof mode)}
            options={(['existing', 'new'] as const).map((m) => ({ value: m, label: t(m === 'existing' ? 'dashboards.explore.add.existing' : 'dashboards.explore.add.new'), testId: `${testId}-mode-${m}` }))}
          />
        </Fieldset>

        {mode === 'existing' ? (
          <div className="flex flex-col gap-2">
            <p className="text-xs text-fg-neutral-muted">{t('dashboards.explore.add.listNote', { cluster })}</p>
            <SearchInput
              size="small"
              value={filter}
              onValueChange={setFilter}
              placeholder={t('dashboards.explore.add.filter')}
              aria-label={t('dashboards.explore.add.filter')}
              data-testid={`${testId}-filter`}
            />
            {list.isPending && <LoadingSection size={24} label={t('dashboards.explore.add.listLoading')} testId={`${testId}-list-loading`} />}
            {list.isError && <p className="text-xs text-fg-critical" data-testid={`${testId}-list-failed`}>{t('dashboards.explore.add.listFailed', { reason: errorText(list.error) })}</p>}
            {list.data && (
              <Box padding="none" role="group" aria-label={t('dashboards.explore.add.target')} className="max-h-60 overflow-y-auto p-1" data-list-bounded="the dashboards of one cluster the person may change, of at most 50000 read" data-testid={`${testId}-targets`}>
                {shown.map((d) => (
                  <ListItem key={d.id} selected={picked === d.id} onPress={() => setPicked(d.id)} data-testid={`${testId}-target`}
                    suffix={<span className="text-xs text-fg-neutral-muted">{[d.folder, d.scope.cluster === '*' ? t('dashboards.list.anyCluster') : d.scope.cluster].filter(Boolean).join(' · ')}</span>}>
                    <span className="block truncate">{d.title}</span>
                  </ListItem>
                ))}
                {shown.length === 0 && <p className="px-2 py-1 text-xs text-fg-neutral-muted" data-testid={`${testId}-no-targets`}>{targets.length === 0 ? t('dashboards.explore.add.noDashboards') : t('common.none')}</p>}
              </Box>
            )}
            {list.data?.more && <p className="text-xs text-fg-neutral-muted" data-testid={`${testId}-more`}>{t('dashboards.explore.add.more', { rows: list.data.items.length.toLocaleString() })}</p>}
          </div>
        ) : (
          <Field label={t('dashboards.explore.add.newTitle')}>
            {(ids) => <TextField {...ids} size="small" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} maxLength={100} data-testid={`${testId}-new-title`} />}
          </Field>
        )}
      </div>
    </Dialog>
  )
}
