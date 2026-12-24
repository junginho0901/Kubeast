import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { SearchInput } from '@/components/ui/SearchInput'
import { SelectBox } from '@/components/ui/SelectBox'

import { commonOf, gallerySections, nextFocus, sectionOf } from './kindList'
import KindSketch from './KindSketch'

interface Props {
  // the kinds the gallery lists (kindList.galleryKinds: the model's list kept to what the cluster can fill)
  kinds: string[]
  kind: string
  // the person's pick: the kind changes, nothing is read
  onPick: (kind: string) => void
}

// The kinds to choose from (2-16): the six most used, and under "All kinds" a search, the sections, a line on each and a
// small drawing. It reads nothing: the names and lines are words, the drawings are made here. Arrow keys move between
// the cards, Home and End go to the first and last, Enter or Space picks, Escape clears the search.
export default function KindGallery({ kinds, kind, onPick }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [active, setActive] = useState<string | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const name = (k: string) => t(`dashboards.edit.wb.kind.${k}`, { defaultValue: k })
  const line = (k: string) => t(`dashboards.edit.gallery.desc.${k}`, { defaultValue: '' })
  const sectionName = (k: string) => t(`dashboards.edit.gallery.section.${sectionOf(k)}`)
  const sections = useMemo(
    () => gallerySections(kinds, search, (k) => `${name(k)} ${line(k)} ${sectionName(k)}`),
    // the words change with the language
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [kinds, search, t],
  )
  const common = commonOf(kinds)
  const showAll = open || search.trim() !== ''
  const tabStop = active ?? (kinds.includes(kind) ? kind : common[0] ?? kinds[0])

  const cards = () => Array.from(root.current?.querySelectorAll<HTMLButtonElement>('button[data-kind-card]') ?? [])
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' && search) {
      e.preventDefault()
      setSearch('')
      return
    }
    const list = cards()
    const at = list.indexOf(document.activeElement as HTMLButtonElement)
    if (e.target instanceof HTMLInputElement) {
      if (e.key === 'ArrowDown' && list[0]) {
        e.preventDefault()
        list[0].focus()
      }
      return
    }
    if (at < 0) return
    // the cards of one row share a top: that count is the columns Up and Down step over
    const columns = list.filter((c) => c.offsetTop === list[at].offsetTop).length
    const to = nextFocus(at, e.key, list.length, columns)
    if (to === null) return
    e.preventDefault()
    list[to].focus()
    setActive(list[to].dataset.kindCard ?? null)
  }

  const card = (k: string, where: string) => (
    <li key={`${where}-${k}`}>
      <SelectBox
        selected={kind === k}
        onSelect={() => { setActive(k); onPick(k) }}
        tabIndex={tabStop === k && (where === 'common' || !common.includes(k)) ? 0 : -1}
        data-kind-card={k}
        onFocus={() => setActive(k)}
        media={<KindSketch kind={k} />}
        title={name(k)}
        description={where === 'all' && line(k) ? <span className={kind === k ? 'text-fg-neutral' : undefined}>{line(k)}</span> : undefined}
        className="h-full w-full flex-col"
        testId={`gallery-${where}-${k}`}
      />
    </li>
  )
  const grid = 'grid grid-cols-2 gap-2 lg:grid-cols-3'

  return (
    <div ref={root} onKeyDown={onKeyDown} className="flex flex-col gap-3" data-testid="kind-gallery">
      <section aria-label={t('dashboards.edit.gallery.common')}>
        <h4 className="mb-1.5 text-label-title text-fg-neutral-muted">{t('dashboards.edit.gallery.common')}</h4>
        <ul className={grid} data-testid="gallery-common">{common.map((k) => card(k, 'common'))}</ul>
      </section>
      <div className="flex items-center gap-2">
        <SearchInput
          size="small"
          className="min-w-0 flex-1"
          value={search}
          onValueChange={setSearch}
          placeholder={t('dashboards.edit.gallery.search')}
          aria-label={t('dashboards.edit.gallery.search')}
          data-testid="gallery-search"
        />
        <ActionButton size="xsmall" aria-expanded={showAll} onClick={() => setOpen(!showAll)} className="shrink-0" data-testid="gallery-toggle">
          {showAll ? t('dashboards.edit.gallery.hide') : t('dashboards.edit.gallery.all', { count: kinds.length })}
        </ActionButton>
      </div>
      {showAll && (
        <div className="flex flex-col gap-3" data-testid="gallery-all">
          {sections.length === 0 && <p className="text-xs text-fg-neutral-muted" data-testid="gallery-none">{t('dashboards.edit.gallery.none')}</p>}
          {sections.map((s) => (
            <section key={s.id} aria-label={t(`dashboards.edit.gallery.section.${s.id}`)}>
              <h4 className="mb-1.5 text-label-title text-fg-neutral-muted">{t(`dashboards.edit.gallery.section.${s.id}`)}</h4>
              <ul className={grid}>{s.kinds.map((k) => card(k, 'all'))}</ul>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
