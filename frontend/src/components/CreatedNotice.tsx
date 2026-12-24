import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { SnackbarNotice } from '@/components/ui/SnackbarNotice'

import { clearCreated, clearDone, clearObjects, createdText, placeNotice, useCreatedNotice, useDoneNotice, doneText, noticesGone, useNoticePlaced, type CreatedObject } from '@/services/createdNoticeStore'

const SHOWN = 5
// what the snackbar has said already: a page drawn again does not say it a second time
const said = new WeakSet<object>()

// Under a page's header (rendered by RefreshFailure, which every list page has there): what a Create from YAML made
// and what a delete removed on this page. One done line or one object is said by the snackbar; a list to read stays here
// until it is closed or another page opens. A page without that place (the Dashboard, Cluster View, the Resource Graph)
// gets it at the top from the layout (`fallback`), drawn only while no page draws its own. The page holding it unmounts
// when another opens, so the address is read as it is (no router needed where a page is drawn on its own); the layout's
// stays and is given the address.
export function CreatedNotice({ fallback = false, pathname: path }: { fallback?: boolean; pathname?: string } = {}) {
  const { t } = useTranslation()
  const pathname = path ?? (typeof window === 'undefined' ? '' : window.location.pathname)
  const notice = useCreatedNotice()
  const placed = useNoticePlaced()
  useEffect(() => (fallback ? undefined : placeNotice()), [fallback])
  const doneNotice = useDoneNotice()
  const here = notice && notice.path === pathname ? notice : null
  const done = doneNotice && doneNotice.path === pathname ? doneNotice : null
  const lastPath = useRef(pathname)
  useEffect(() => {
    if (noticesGone(lastPath.current, pathname, [notice?.path])) clearObjects()
    if (noticesGone(lastPath.current, pathname, [doneNotice?.path])) clearDone()
    lastPath.current = pathname
  }, [notice, doneNotice, pathname])
  if ((!here && !done) || (fallback && placed)) return null
  const names = (list: CreatedObject[]) => list.slice(0, SHOWN).map(createdText).join(', ')
    + (list.length > SHOWN ? ` ${t('yamlCreate.createdMore', { defaultValue: 'and {{count}} more', count: list.length - SHOWN })}` : '')
  const total = here ? here.objects.length + here.deleted.length : 0
  const createdLine = here && here.objects.length > 0 ? t('yamlCreate.created', { defaultValue: 'Created: {{objects}}', objects: names(here.objects) }) : ''
  const deletedLine = here && here.deleted.length > 0 ? t('common.deletedObjects', { defaultValue: 'Deleted: {{objects}}', objects: names(here.deleted) }) : ''
  return (
    <>
      {done && !said.has(done) && <SnackbarNotice message={doneText(t, done)} tone="positive" testId="done-notice" onShown={() => said.add(done)} />}
      {here && total === 1 && !said.has(here) && <SnackbarNotice message={createdLine || deletedLine} tone="positive" testId={createdLine ? 'created-objects' : 'deleted-objects'} onShown={() => said.add(here)} />}
      {here && total > 1 && (
        <Callout
          tone="positive"
          role="status"
          data-testid="yaml-created"
          className={`shrink-0${fallback ? ' mb-4' : ''}`}
          action={(
            <ActionButton size="xsmall" className="hit-area-40" onClick={clearCreated} data-testid="yaml-created-close">
              {t('common.close', { defaultValue: 'Close' })}
            </ActionButton>
          )}
        >
          {createdLine && <p className="break-words" data-testid="created-objects" title={here.objects.map(createdText).join('\n')}>{createdLine}</p>}
          {deletedLine && <p className="break-words" data-testid="deleted-objects" title={here.deleted.map(createdText).join('\n')}>{deletedLine}</p>}
        </Callout>
      )}
    </>
  )
}
