import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, Search } from 'lucide-react'
import { useAIContext } from '@/hooks/useAIContext'
import { classifyReadFailure, failureFieldsOf } from '@/utils/aiContext/readFailure'
import { candidatesOf, readServices, type Candidate } from './storeCandidates'

// "Find in the cluster" beside the Service field of a log or trace store: one read of the cluster's Services as the
// person, when the button is pressed, ended when the window closes; the list is what the names and ports suggest, and
// picking one only fills the kind and the Service, saving stays the person's.
type Found =
  | { state: 'idle' }
  | { state: 'reading' }
  | { state: 'refused'; reason: string }
  | { state: 'failed'; reason: string; status?: number }
  | { state: 'none' }
  | { state: 'list'; items: Candidate[] }

export default function StoreFinder({ cluster, signal, registered, picked, onPick }: {
  cluster: string
  signal: string
  registered: string[]
  picked: string
  onPick: (c: Candidate) => void
}) {
  const { t } = useTranslation()
  const tr = (k: string, d: string, opts?: Record<string, unknown>) => t(k, { defaultValue: d, ...opts })
  const [found, setFound] = useState<Found>({ state: 'idle' })
  const abort = useRef<AbortController | null>(null)
  useEffect(() => () => abort.current?.abort(), [])

  const find = async () => {
    abort.current?.abort()
    const ac = new AbortController()
    abort.current = ac
    setFound({ state: 'reading' })
    try {
      const services = await readServices(cluster, { signal: ac.signal, fresh: found.state !== 'idle' })
      if (ac.signal.aborted) return
      const items = candidatesOf(signal, services, registered)
      setFound(items.length === 0 ? { state: 'none' } : { state: 'list', items })
    } catch (e) {
      if (ac.signal.aborted) return
      const r = classifyReadFailure(e)
      setFound(r.refused ? { state: 'refused', reason: r.reason } : { state: 'failed', reason: r.reason, status: r.status })
    }
  }

  // state, count and the Service the person picked go to the chat; the Services the cluster has stay out
  useAIContext(found.state === 'idle' ? null : {
    source: 'StoreFinder', part: true, // a section inside the store window, not a window of its own
    summary: `store candidates — ${signal} on ${cluster}: ${found.state === 'list' ? `${found.items.length} found` : found.state === 'none' ? 'none found' : found.state === 'reading' ? 'reading...' : found.state}`,
    data: {
      cluster, signal, state: found.state,
      ...(found.state === 'list' ? { candidates: found.items.length, picked: picked || undefined, connected: false } : {}),
      ...(found.state === 'refused' || found.state === 'failed' ? failureFieldsOf('read', found.state === 'refused' ? { refused: true, reason: found.reason } : { status: found.status, reason: found.reason }) : {}),
    },
  }, [found, signal, cluster, picked])

  return (
    <div className="mt-2" data-testid="cluster-store-finder">
      <button type="button" data-testid="cluster-store-find" onClick={() => void find()} disabled={found.state === 'reading'} className="btn-row disabled:opacity-50">
        {found.state === 'reading' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
        {tr('cluster.stores.find', 'Find in the cluster')}
      </button>
      {found.state === 'reading' && <p role="status" data-testid="cluster-store-find-reading" className="mt-1 text-[11px] text-slate-400">{tr('cluster.stores.finding', 'Reading the cluster\'s Services...')}</p>}
      {found.state === 'refused' && <p role="alert" data-testid="cluster-store-find-refused" className="mt-1 text-[11px] text-amber-300">{tr('cluster.stores.findRefused', 'The cluster does not let you list its Services: {{reason}} Type the Service by hand.', { reason: found.reason })}</p>}
      {found.state === 'failed' && <p role="alert" data-testid="cluster-store-find-failed" className="mt-1 text-[11px] text-red-400">{tr('cluster.stores.findFailed', 'The Services could not be read: {{reason}}', { reason: found.reason })}</p>}
      {found.state === 'none' && <p role="status" data-testid="cluster-store-find-none" className="mt-1 text-[11px] text-slate-400">{tr('cluster.stores.findNone', 'No Service looks like a store of this signal. Type the Service by hand.')}</p>}
      {found.state === 'list' && (
        <div className="mt-1">
          <p data-testid="cluster-store-find-note" className="text-[11px] text-slate-400">{tr('cluster.stores.findNote', 'Found by name and port only. Nothing was connected to yet: use Check connection after saving.')}</p>
          <ul className="mt-1 divide-y divide-slate-700 rounded-lg border border-slate-700">
            {found.items.map((c) => (
              <li key={c.service} className="flex flex-wrap items-center gap-2 px-2 py-1.5" data-testid={`cluster-store-candidate-${c.service}`}>
                <span className="min-w-0 flex-1 truncate text-xs text-ink">{c.kind} · {c.service}</span>
                {c.registered && <span className="text-[11px] text-slate-400">{tr('cluster.stores.findRegistered', 'Registered')}</span>}
                <button type="button" data-testid={`cluster-store-pick-${c.service}`} onClick={() => onPick(c)} disabled={c.registered} className="btn-row disabled:opacity-50">{tr('cluster.stores.findPick', 'Use')}</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
