import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import type { TransferAnswer } from './adminApi'
import type { Person } from './folders'
import PersonSearch from './PersonSearch'
import { isRefreshKey } from './queries'
import { failureOf, reasonOf } from './writes'

export interface TransferTarget {
  id: string
  title: string
}

// unknown: the write may have been made although no answer says so
type Outcome = { target: TransferTarget; answer: TransferAnswer } | { target: TransferTarget; failed: string; unknown: boolean }

/**
 * Gives one or several dashboards or library items another owner, one at a time: one that is refused does not stop the
 * others, and is listed with the service's reason.
 */
export default function TransferDialog({ targets, keeps, send, onDone, onClose }: {
  targets: readonly TransferTarget[]
  // the sentence on what the old owner keeps
  keeps: string
  send: (id: string, owner: string) => Promise<TransferAnswer>
  // when the window is closed after the writes; gave: at least one of them was taken
  onDone?: (gave: boolean) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [to, setTo] = useState<Person | null>(null)
  const [busy, setBusy] = useState(false)
  const [outcomes, setOutcomes] = useState<Outcome[] | null>(null)
  // The lists are read again when the window goes, not while it shows the results: what they then answer takes away
  // the button or the window the results are in.
  const wrote = useRef(false)
  const gone = useRef(false)
  const refresh = useCallback(() => queryClient.invalidateQueries({ queryKey: ['dashboards'], predicate: (q) => !isRefreshKey(q.queryKey) }), [queryClient])
  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      if (wrote.current) void refresh()
    }
  }, [refresh])
  const close = () => {
    if (wrote.current) onDone?.(!!outcomes?.some((o) => 'answer' in o))
    onClose()
  }
  const run = async (person: Person) => {
    setBusy(true)
    const done: Outcome[] = []
    for (const target of targets) {
      try {
        done.push({ target, answer: await send(target.id, person.id) })
      } catch (err) {
        // a 4xx refuses before anything is written (408 and 429 are answered in front of the handler)
        const status = failureOf(err).status
        done.push({ target, failed: reasonOf(err), unknown: status === undefined || status >= 500 })
      }
    }
    wrote.current = true
    // who has one that was or may have been given is read from nothing again: the old owner is not shown
    for (const o of done) if ('answer' in o || o.unknown) void queryClient.resetQueries({ queryKey: ['dashboards', 'access', o.target.id], exact: true })
    // left while the writes were out: nothing is left to show them in
    if (gone.current) {
      void refresh()
      return
    }
    setBusy(false)
    setOutcomes(done)
  }
  return (
    <Dialog
      size="md"
      body="scroll"
      title={t('dashboards.transfer.title')}
      subtitle={targets.length === 1 ? targets[0].title : t('dashboards.transfer.many', { count: targets.length })}
      onClose={close}
      busy={busy}
      testId="transfer-dialog"
      footer={(
        <>
          <ActionButton size="small" className="hit-area-40" onClick={close} disabled={busy} data-testid="transfer-close">{outcomes ? t('common.close', { defaultValue: 'Close' }) : t('common.cancel', { defaultValue: 'Cancel' })}</ActionButton>
          {!outcomes && <ActionButton size="small" variant="brandSolid" disabled={!to || busy} loading={busy} onClick={() => { if (to) void run(to) }} data-testid="transfer-confirm">{t('dashboards.transfer.confirm')}</ActionButton>}
        </>
      )}
    >
      <div className="flex flex-col gap-3 text-sm">
        {!outcomes && (
          <>
            <p className="text-xs text-fg-neutral-muted">{keeps}</p>
            <PersonSearch label={t('dashboards.transfer.newOwner')} chosen={to} onChoose={setTo} />
          </>
        )}
        {outcomes && (
          <ul className="flex flex-col gap-2" aria-live="polite" data-testid="transfer-results">
            {outcomes.map((o) => (
              <li key={o.target.id} data-testid={`transfer-result-${o.target.id}`}>
                {'failed' in o
                  ? <p className={o.unknown ? 'text-fg-warning-contrast' : 'text-fg-critical'}>{t(o.unknown ? 'dashboards.transfer.unknown' : 'dashboards.transfer.failed', { title: o.target.title, reason: o.failed })}</p>
                  : (
                    <>
                      <p>{t('dashboards.transfer.done', { title: o.target.title, name: o.answer.owner.name || o.answer.owner.email || o.answer.owner.id })}</p>
                      {o.answer.renamed_from && <p className="text-xs text-fg-neutral-muted">{t('dashboards.transfer.renamed', { from: o.answer.renamed_from, to: o.answer.name })}</p>}
                      {!!o.answer.unlinked && <p className="text-xs text-fg-neutral-muted">{t('dashboards.transfer.unlinked', { count: o.answer.unlinked })}</p>}
                      {!!o.answer.private_panels?.length && <p className="text-xs text-fg-warning-contrast">{t('dashboards.transfer.privatePanels', { panels: o.answer.private_panels.join(', ') })}</p>}
                    </>
                  )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  )
}
