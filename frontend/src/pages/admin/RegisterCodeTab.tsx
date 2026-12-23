import { useEffect, useReducer, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'

import { clustersApi } from '@/services/api/clusters'
import { failureText } from '@/utils/failureText'
import { CommandBox } from './PrepareClusterPanel'
import {
  canRegister, expiryClock, initialState, mayMakeCode, POLL_FAILURES_SHOWN, POLL_MS, reduce, refusalKey, scriptCommand, shouldPoll, truncateText,
} from './registerCodeFlow'

interface Props {
  displayName: string
  // true while a code is being made or in use for the name: the window keeps the name from changing under it
  onLocked: (locked: boolean) => void
  // the cluster's id comes with a registration this window made itself; one it only saw finish (from another tab) has none
  onRegistered: (name: string, clusterId?: string) => void
}

const statusOf = (e: unknown): number | undefined => (e as { response?: { status?: number } })?.response?.status

// The CLI tab of Register cluster: a one-time code, the command that runs the script with it, and the server the script
// handed over. The window registers only when its button is pressed, never because the script finished.
export default function RegisterCodeTab({ displayName, onLocked, onRegistered }: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const [state, dispatch] = useReducer(reduce, initialState)
  const [context, setContext] = useState('')
  const stateRef = useRef(state)
  stateRef.current = state
  const onRegisteredRef = useRef(onRegistered)
  onRegisteredRef.current = onRegistered

  const name = displayName.trim()
  const inUse = ['waiting', 'received', 'registering', 'failed'].includes(state.phase)
  // the name is held from the moment the code is asked for, so the code is made for the name that is registered
  const locked = inUse || state.phase === 'making'
  useEffect(() => { onLocked(locked) }, [locked, onLocked])
  // leaving the tab (or the window) lets the name go
  useEffect(() => () => onLocked(false), [onLocked])

  // One poll at a time: the next is asked POLL_MS after the last answer came (or failed), so answers cannot overtake each other.
  const polling = shouldPoll(state)
  useEffect(() => {
    if (!polling) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const id = state.codeId
    const poll = async () => {
      try {
        const view = await clustersApi.getRegisterCode(id)
        if (!live) return
        const before = stateRef.current
        dispatch({ type: 'polled', view, at: new Date().toISOString() })
        // a registration that finished without this window's press (another tab pressed, or the answer to the press was lost)
        if (view.state === 'registered' && shouldPoll(before) && !before.submitting) onRegisteredRef.current(before.madeName)
      } catch (e) {
        if (!live) return
        if (statusOf(e) === 404) { dispatch({ type: 'pollGone' }); return }
        dispatch({ type: 'pollFailed' })
      }
      if (live) timer = setTimeout(poll, POLL_MS)
    }
    timer = setTimeout(poll, POLL_MS)
    return () => { live = false; clearTimeout(timer) }
  }, [polling, state.codeId])

  // the code's end: shown when its time comes, whether or not the server could be reached to say so
  const endsAt = state.deadline
  const timed = ['waiting', 'received', 'failed'].includes(state.phase)
  useEffect(() => {
    if (!timed || !endsAt) return
    const timer = setTimeout(() => dispatch({ type: 'timeUp' }), Math.max(endsAt - Date.now(), 0))
    return () => clearTimeout(timer)
  }, [timed, endsAt])

  const make = async () => {
    dispatch({ type: 'making' })
    try {
      dispatch({ type: 'made', made: await clustersApi.createRegisterCode(name), now: Date.now() })
    } catch (e) {
      dispatch({ type: 'makeFailed', problem: failureText(e) })
    }
  }

  const register = async () => {
    const now = stateRef.current
    if (!canRegister(now)) return
    dispatch({ type: 'pressed' })
    try {
      // the name the code was made for, not what the box says by now
      const registeredName = now.madeName || name
      const made = await clustersApi.registerWithCode(registeredName, now.code)
      dispatch({ type: 'registered', clusterId: made?.id ?? '' })
      onRegistered(made?.display_name || registeredName, made?.id)
    } catch (e) {
      const status = statusOf(e)
      const known = refusalKey(status)
      const ownWords = status === 404 || status === 409 || status === 410
      dispatch({ type: 'refused', status, problem: ownWords ? tr(known.key, known.fallback) : failureText(e) })
    }
  }

  const command = state.code ? scriptCommand(window.location.origin, state.code, context) : null
  const expiry = expiryClock(state.expiresAt)

  return (
    <div className="space-y-3" data-testid="register-cli">
      <p className="text-xs text-slate-400">
        {tr('cluster.register.cli.intro', 'Kubeast makes a one-time code. Run the command on a computer that reaches the cluster: it applies the RBAC, then hands this window the cluster\'s address. Keep this window open.')}
      </p>
      <p className="text-[11px] text-slate-500">
        {tr('cluster.register.cli.tokenOnly', 'This way takes a token kubeconfig only. For an EKS exec kubeconfig use External.')}
      </p>
      <div>
        <label className="block text-xs font-semibold text-slate-400 mb-1">{tr('cluster.register.prepare.context', 'kubeconfig context of the cluster')}</label>
        <input
          data-testid="register-cli-context"
          value={context}
          onChange={(e) => setContext(e.target.value)}
          placeholder="my-cluster"
          className="w-full rounded-lg bg-slate-900 border border-control px-3 py-2 text-sm text-ink focus:outline-hidden focus:ring-2 focus:ring-primary-500"
        />
      </div>

      {mayMakeCode(state) && (
        <button type="button" data-testid="register-cli-make" className="btn-row inline-flex items-center gap-2 px-3 text-sm" disabled={name === ''} onClick={make}>
          {tr('cluster.register.cli.make', 'Make command')}
        </button>
      )}
      {state.phase === 'making' && <Loader2 className="h-4 w-4 animate-spin" aria-label={tr('cluster.register.prepare.loading', 'Loading')} />}
      {state.phase === 'error' && state.problem === 'gone' && (
        <p data-testid="register-cli-problem" className="text-xs text-red-400">{tr('cluster.register.cli.refused404', 'Kubeast does not know this code any more. Make a new command.')}</p>
      )}
      {state.phase === 'error' && state.problem !== 'gone' && (
        <p data-testid="register-cli-problem" className="text-xs text-red-400 break-words">{state.problem}</p>
      )}

      {command && inUse && (
        <div>
          <p className="text-xs font-semibold text-slate-400">{tr('cluster.register.cli.run', 'Run on your computer')}</p>
          <CommandBox text={command} testId="register-cli-command" />
          <p data-testid="register-cli-once" className="mt-1 text-[11px] text-slate-500">
            {tr('cluster.register.cli.once', 'The code works once and ends at {{time}}. It is shown here only; make a new command if you lose it.', { time: expiry })}
          </p>
        </div>
      )}
      {state.code && inUse && !command && (
        <p className="text-xs text-red-400">{tr('cluster.register.cli.noCommand', 'This address cannot be put in a command. Open Kubeast at its https address.')}</p>
      )}

      {inUse && state.pollFailures >= POLL_FAILURES_SHOWN && (
        <p data-testid="register-cli-nopoll" className="text-xs text-amber-300">
          {tr('cluster.register.cli.pollFailing', 'Kubeast did not answer the last {{count}} checks. This window keeps trying; the script may have gone on.', { count: state.pollFailures })}
        </p>
      )}

      {state.phase === 'waiting' && (
        <p data-testid="register-cli-waiting" className="flex items-center gap-2 text-xs text-slate-400">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {tr('cluster.register.cli.waiting', 'Waiting for the script...')}
        </p>
      )}

      {state.phase === 'failed' && (
        <p data-testid="register-cli-failed" className="text-xs text-red-400 break-words">
          {tr('cluster.register.cli.failed', 'Not registered: {{reason}}', { reason: state.failure })}{' '}
          {tr('cluster.register.cli.failedAgain', 'Run the script again with the same command.')}
        </p>
      )}

      {state.phase === 'received' && (
        <div data-testid="register-cli-received" className="rounded-lg border border-hairline bg-slate-900 px-3 py-2 space-y-1">
          <p className="text-xs text-slate-400">{tr('cluster.register.cli.receivedLead', 'The script handed over this server:')}</p>
          <p data-testid="register-cli-host" className="font-mono text-sm text-ink break-all">{truncateText(state.serverHost)}</p>
          <p className="text-[11px] text-slate-500">
            {tr('cluster.register.cli.receivedMeta', 'Name: {{name}} - received {{time}}', { name: state.madeName || name, time: expiryClock(state.receivedAt) })}
          </p>
          {state.hostChanged && (
            <p data-testid="register-cli-changed" className="text-xs text-amber-300 break-all">
              {tr('cluster.register.cli.hostChanged', 'This is not the server of the earlier try: {{earlier}}', { earlier: truncateText(state.earlierHost) })}
            </p>
          )}
          <p className="text-[11px] text-slate-500">{tr('cluster.register.cli.confirm', 'Register it only if this is the cluster you meant.')}</p>
          {state.problem && <p data-testid="register-cli-refused" className="text-xs text-red-400 break-words">{state.problem}</p>}
          <button type="button" data-testid="register-cli-register" className="btn-row inline-flex items-center gap-2 px-3 text-sm" disabled={!canRegister(state)} onClick={register}>
            {state.submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {tr('cluster.register.cli.register', 'Register this server')}
          </button>
        </div>
      )}

      {state.phase === 'registering' && (
        <p data-testid="register-cli-registering" className="flex items-center gap-2 text-xs text-slate-400">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {tr('cluster.register.cli.registering', 'Registering...')}
        </p>
      )}

      {state.phase === 'registered' && (
        <p data-testid="register-cli-registered" className="text-xs text-green-400">{tr('cluster.register.cli.registered', 'Registered.')}</p>
      )}

      {state.phase === 'expired' && (
        <p data-testid="register-cli-expired" className="text-xs text-amber-300">{tr('cluster.register.cli.expired', 'The code ended. Make a new command.')}</p>
      )}
    </div>
  )
}
