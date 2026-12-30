import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { TextField } from '@/components/ui/TextField'
import { useConfirm } from '@/services/confirm'
import { libraryClosed } from '../access'
import { libraryPanelsApi, contentOf, refOf, saveToLibrary, type LibraryVisibility } from '../libraryPanels'
import type { LibraryRef, Panel } from '../model'
import { reasonOf, refusedViewOnlyBy } from '../writes'
import { FieldSelect } from './controls'
import { Field } from './fields'
import { SnackbarNotice } from '@/components/ui/SnackbarNotice'

interface Props {
  // the panel's link as the editor holds it, or none
  link: LibraryRef | null
  // the panel as the form now writes it
  written: Panel
  // the form differs from the library panel as it was read
  changed: boolean
  // the cluster a new library panel is for: the dashboard's scope
  cluster: string
  defaultName: string
  onLink: (ref: LibraryRef) => void
  onUnlink: () => void
  // the library panel saved: its new link, the form now being its content
  onSaved: (ref: LibraryRef) => void
}

// The panel editor's library part: a panel that is not one can be saved as one, a panel that is one says how many
// dashboards use it, saves its changes to the library panel (which changes all of them, asked first) or is unlinked
// (it stays as it is here, and nothing else changes). The dashboard is saved only by its own Save.
export default function LibrarySection({ link, written, changed, cluster, defaultName, onLink, onUnlink, onSaved }: Props) {
  const { t } = useTranslation()
  const [told, tell] = useState<{ message: string; testId: string } | null>(null)
  const confirm = useConfirm()
  const [name, setName] = useState(defaultName)
  const [visibility, setVisibility] = useState<LibraryVisibility>('shared')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  // a library panel that is "view only" for this person takes no save: asked only when there is a change to save
  const queryClient = useQueryClient()
  const keptKey = ['dashboards', 'library', 'one', link?.id]
  const kept = useQuery({ queryKey: keptKey, queryFn: () => libraryPanelsApi.get(link!.id), enabled: !!link && !link.missing && !link.tooLarge && changed, retry: false, staleTime: 15_000 })
  const closed = libraryClosed(kept.data)

  const run = async (fn: () => Promise<string>, told?: (err: unknown) => string | null) => {
    setBusy(true)
    setMessage(null)
    try {
      const text = await fn()
      if (text) setMessage({ ok: true, text })
    } catch (err) {
      setMessage({ ok: false, text: told?.(err) ?? t('dashboards.library.failed', { reason: reasonOf(err) }) })
    } finally {
      setBusy(false)
    }
  }

  const create = () => run(async () => {
    const made = await libraryPanelsApi.create({ name: name.trim(), cluster: cluster || '*', visibility, panel: contentOf(written) })
    onLink({ ...refOf(made), uses: 0 })
    return t('dashboards.library.created', { name: made.name })
  })

  const saveChanges = async () => {
    if (!link) return
    if (!(await confirm({ title: t('dashboards.library.saveTitle'), message: t('dashboards.library.saveMessage', { name: link.name ?? '', count: link.uses ?? 0 }), confirmLabel: t('dashboards.library.saveConfirm'), danger: true }))) return
    await run(async () => {
      const saved = await saveToLibrary(libraryPanelsApi, link, contentOf(written))
      onSaved(refOf(saved))
      tell({ message: t('dashboards.library.saved', { version: saved.version }), testId: 'library-saved' })
      return ''
    }, (err) => {
      // "view only" turned on since it was read: said in the console's words, and the library panel is read again
      if (refusedViewOnlyBy(err)) {
        void queryClient.invalidateQueries({ queryKey: keptKey })
        return t('dashboards.viewOnly.libraryAsk')
      }
      return (err as { response?: { status?: number } })?.response?.status === 409 ? t('dashboards.library.conflict') : null
    })
  }

  return (
    <Card as="section" padding="sm" className="flex flex-col gap-2" aria-label={t('dashboards.library.heading')} data-testid="library-section">
      <h3 className="text-subsection-title text-fg-neutral">{t('dashboards.library.heading')}</h3>
      {link ? (
        <>
          <p className="text-xs text-fg-neutral" data-testid="library-linked">
            {link.missing
              ? t('dashboards.library.missing')
              : link.tooLarge ? t('dashboards.library.tooLarge')
              : (link.uses ?? 0) > 0 ? t('dashboards.library.linked', { name: link.name ?? '', version: link.version ?? 1, count: link.uses ?? 0 }) : t('dashboards.library.linkedNew', { name: link.name ?? '' })}
          </p>
          {changed && !link.missing && !link.tooLarge && <p role="status" className="text-xs text-fg-warning-contrast" data-testid="library-changed">{closed ? t(`dashboards.viewOnly.${closed}`) : t('dashboards.library.changed', { count: link.uses ?? 0 })}</p>}
          <div className="flex flex-wrap items-center gap-2">
            {changed && !closed && !link.missing && !link.tooLarge && (
              <ActionButton size="xsmall" onClick={() => void saveChanges()} loading={busy} disabled={busy} data-testid="library-save-changes">{t('dashboards.library.saveChanges')}</ActionButton>
            )}
            {!link.missing && <ActionButton size="xsmall" onClick={onUnlink} disabled={busy} data-testid="library-unlink">{t('dashboards.library.unlink')}</ActionButton>}
          </div>
          {!link.missing && <p className="text-xs text-fg-neutral-muted">{t('dashboards.library.unlinkHint')}</p>}
        </>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Field label={t('dashboards.library.name')}>
              {(ids) => <TextField {...ids} className="w-full min-w-0" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} data-testid="library-name" />}
            </Field>
            <Field label={t('dashboards.library.visibility')}>
              {(ids) => (
                <FieldSelect
                  ids={ids}
                  value={visibility}
                  onChange={(v) => setVisibility(v as LibraryVisibility)}
                  options={[{ value: 'shared', label: t('dashboards.library.shared') }, { value: 'private', label: t('dashboards.library.private') }]}
                  testId="library-visibility"
                />
              )}
            </Field>
          </div>
          <div>
            <ActionButton size="xsmall" onClick={() => void create()} loading={busy} disabled={busy || name.trim() === ''} data-testid="library-create">{t('dashboards.library.create')}</ActionButton>
          </div>
        </div>
      )}
      {told && <SnackbarNotice message={told.message} tone="positive" testId={told.testId} onShown={() => tell(null)} />}
      {message && <p role={message.ok ? 'status' : 'alert'} className={`text-xs ${message.ok ? 'text-fg-neutral-muted' : 'text-fg-critical'}`} data-testid="library-message">{message.text}</p>}
    </Card>
  )
}
