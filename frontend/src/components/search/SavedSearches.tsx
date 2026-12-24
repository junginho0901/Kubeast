import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bookmark, BookmarkPlus, ChevronDown, Pencil, Trash2 } from '@/components/ui/icons'
import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { Field } from '@/components/ui/Field'
import { IconButton } from '@/components/ui/IconButton'
import { ListItem } from '@/components/ui/ListItem'
import Popover from '@/components/ui/Popover'
import { TextField } from '@/components/ui/TextField'
import { useConfirm } from '@/services/confirm'
import { isImeKey } from '@/utils/ime'
import {
  MAX_SAVED,
  addSavedSearch,
  deleteSavedSearch,
  readSavedSearches,
  renameSavedSearch,
  writeSavedSearches,
  type SavedSearch,
} from './savedSearchStore'
import { Divider } from '@/components/ui/Divider'

interface Props {
  query: string
  resources: Set<string>
  namespace: string
  onLoad: (search: SavedSearch) => void
}

// The Advanced Search toolbar's saved queries: "Save search" names the current expression, resource types and
// namespace; the list loads one back, renames or deletes it. Kept in this browser (savedSearchStore.ts).
export default function SavedSearches({ query, resources, namespace, onLoad }: Props) {
  const { t } = useTranslation()
  const confirm = useConfirm()
  const [searches, setSearches] = useState<SavedSearch[]>(() => readSavedSearches())
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<{ id?: string; name: string } | null>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const onlyHere = useRef(false)

  // a change is made to what is kept now, not to what this screen read when it was drawn: another tab, or another
  // person signed in meanwhile, may have written since. A list the store did not take is on this screen alone
  const commit = (change: (kept: SavedSearch[]) => SavedSearch[]) => {
    const next = change(onlyHere.current ? searches : readSavedSearches())
    setSearches(next)
    onlyHere.current = !writeSavedSearches(next)
  }

  const submit = () => {
    if (!editing || !editing.name.trim()) return
    commit((kept) =>
      editing.id
        ? renameSavedSearch(kept, editing.id, editing.name)
        : addSavedSearch(kept, { name: editing.name, query, resources: [...resources], namespace }),
    )
    setEditing(null)
  }

  const remove = async (s: SavedSearch) => {
    setOpen(false)
    const ok = await confirm({
      title: t('advancedSearch.saved.deleteTitle', 'Delete saved search'),
      message: t('advancedSearch.saved.deleteMessage', 'Delete "{{name}}"? It is kept only in this browser.', { name: s.name }),
      confirmLabel: t('advancedSearch.saved.delete', 'Delete'),
      danger: true,
    })
    if (ok) commit((kept) => deleteSavedSearch(kept, s.id))
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <ActionButton
        size="small"
        onClick={() => setEditing({ name: query.trim().slice(0, 60) })}
        disabled={!query.trim()}
        data-testid="saved-search-save"
        prefixIcon={<BookmarkPlus className="w-4 h-4" />}
      >
        {t('advancedSearch.saved.save', 'Save search')}
      </ActionButton>
      <ActionButton
        ref={toggleRef}
        size="small"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        data-testid="saved-search-toggle"
        prefixIcon={<Bookmark className="w-4 h-4" />}
        suffixIcon={<ChevronDown className={`w-4 h-4 text-fg-neutral-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />}
      >
        {t('advancedSearch.saved.list', 'Saved searches')}
        <span className="text-xs text-fg-neutral-muted tabular-nums" data-testid="saved-search-count">{searches.length}</span>
      </ActionButton>
      <Popover
        open={open}
        anchorRef={toggleRef}
        onClose={() => setOpen(false)}
        aria-label={t('advancedSearch.saved.list', 'Saved searches')}
        align="end"
        className="w-[min(28rem,90vw)]"
        testId="saved-search-menu"
      >
        {searches.length === 0 ? (
          <p className="px-4 py-3 text-sm text-fg-neutral-muted">{t('advancedSearch.saved.empty', 'No saved searches yet.')}</p>
        ) : (
          searches.map((s) => (
            <div key={s.id} className="flex items-start gap-2 px-2" data-testid="saved-search-item">
              <ListItem
                onPress={() => {
                  onLoad(s)
                  setOpen(false)
                }}
                detail={<span className="block truncate font-mono text-xs" title={s.query}>{s.query}</span>}
                className="flex-1 min-w-0"
                data-testid="saved-search-load"
              >
                <span className="block truncate text-sm font-medium text-fg-neutral">{s.name}</span>
              </ListItem>
              <IconButton
                size="tiny"
                onClick={() => {
                  setOpen(false)
                  setEditing({ id: s.id, name: s.name })
                }}
                title={t('advancedSearch.saved.rename', 'Rename')}
                aria-label={t('advancedSearch.saved.rename', 'Rename')}
                data-testid="saved-search-rename"
                icon={<Pencil className="w-3.5 h-3.5" />}
              />
              <IconButton
                size="tiny"
                onClick={() => void remove(s)}
                title={t('advancedSearch.saved.delete', 'Delete')}
                aria-label={t('advancedSearch.saved.delete', 'Delete')}
                data-testid="saved-search-delete"
                icon={<Trash2 className="w-3.5 h-3.5" />}
              />
            </div>
          ))
        )}
        <Divider />
        <p className="px-4 py-2 text-xs text-fg-neutral-muted">
          {t('advancedSearch.saved.hint', 'Kept in this browser, up to {{max}}.', { max: MAX_SAVED })}
        </p>
      </Popover>

      {editing && (
        <Dialog
          size="sm"
          title={editing.id ? t('advancedSearch.saved.renameTitle', 'Rename saved search') : t('advancedSearch.saved.saveTitle', 'Save this search')}
          onClose={() => setEditing(null)}
          testId="saved-search-dialog"
          footer={
            <>
              <ActionButton size="small" className="hit-area-40" onClick={() => setEditing(null)}>
                {t('common.cancel', 'Cancel')}
              </ActionButton>
              <ActionButton size="small" variant="brandSolid" onClick={submit} disabled={!editing.name.trim()} data-testid="saved-search-confirm">
                {editing.id ? t('advancedSearch.saved.rename', 'Rename') : t('advancedSearch.saved.save', 'Save search')}
              </ActionButton>
            </>
          }
        >
          <Field label={t('advancedSearch.saved.nameLabel', 'Name')}>
            {(ids) => (
              <TextField
                {...ids}
                autoFocus
                value={editing.name}
                maxLength={120}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !isImeKey(e)) submit()
                }}
                data-testid="saved-search-name"
                className="w-full"
              />
            )}
          </Field>
        </Dialog>
      )}
    </div>
  )
}
