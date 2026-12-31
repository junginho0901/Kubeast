import type { RegisterCodeMade, RegisterCodeView } from '@/services/api/clusters'
import { contextWord, shellWord } from './rbacPanel'

// The CLI tab of the Register cluster window as a state machine. The window makes a one-time code, shows the command that
// runs the script on the administrator's laptop, and watches the code. When the script has handed over a kubeconfig the
// state is `received`: the window shows which server it is and the administrator presses a button to register it. Nothing
// in this file registers anything: `canRegister` is what enables the button, and only the button's press (`pressed`) starts
// the request. A code that failed and is received again must be pressed again; a different server than before is marked.

export const POLL_MS = 3000
export const TEXT_MAX = 160

export type Phase = 'idle' | 'making' | 'waiting' | 'received' | 'registering' | 'registered' | 'failed' | 'expired' | 'error'

export interface FlowState {
  phase: Phase
  // the code, in the window's memory only: never stored, never put in the address
  code: string
  codeId: string
  expiresAt: string
  // when this window's own clock says the code ends: the time it was made plus the code's lifetime, so a computer whose
  // clock is far from the server's does not end a code at once; 0 = not known
  deadline: number
  serverHost: string
  // the host of an earlier receive of this code, when this one names another
  earlierHost: string
  hostChanged: boolean
  receivedAt: string
  failure: string
  clusterId: string
  // the name the code was made for, as the server gave it back: the registration sends this one, not what the box says now
  madeName: string
  // polls in a row that got no answer; the window says so from POLL_FAILURES_SHOWN on
  pollFailures: number
  // a press is on its way: polls that come meanwhile are not read
  submitting: boolean
  // why the last request of the window did not do what the person asked
  problem: string
  // hosts this code has been received from, in order
  seenHosts: string[]
}

export const initialState: FlowState = {
  phase: 'idle', code: '', codeId: '', expiresAt: '', deadline: 0, serverHost: '', earlierHost: '', hostChanged: false, receivedAt: '',
  failure: '', clusterId: '', madeName: '', pollFailures: 0, submitting: false, problem: '', seenHosts: [],
}

// the window tells the person after this many polls in a row that nothing answered
export const POLL_FAILURES_SHOWN = 3

export type FlowEvent =
  | { type: 'making' }
  | { type: 'made'; made: RegisterCodeMade; now?: number }
  | { type: 'makeFailed'; problem: string }
  | { type: 'polled'; view: RegisterCodeView; at: string }
  | { type: 'pollGone' }
  | { type: 'pollFailed' }
  | { type: 'timeUp' }
  | { type: 'pressed' }
  | { type: 'registered'; clusterId: string }
  | { type: 'refused'; status: number | undefined; problem: string }
  | { type: 'reset' }

export function truncateText(text: string | undefined, max = TEXT_MAX): string {
  const s = text ?? ''
  // by code points: a cut in the middle of a pair leaves half a character, which no request can be written with
  const chars = [...s]
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : s
}

export function reduce(state: FlowState, ev: FlowEvent): FlowState {
  switch (ev.type) {
    case 'reset':
      return initialState
    case 'making':
      return { ...initialState, phase: 'making' }
    case 'makeFailed':
      return { ...initialState, phase: 'error', problem: ev.problem }
    case 'made':
      return { ...initialState, phase: 'waiting', code: ev.made.code, codeId: ev.made.id, expiresAt: ev.made.expires_at, madeName: ev.made.display_name,
        deadline: ev.now && ev.made.ttl_minutes > 0 ? ev.now + ev.made.ttl_minutes * 60_000 : 0 }
    case 'pollGone':
      return state.phase === 'idle' || state.phase === 'making' ? state : { ...state, phase: 'error', submitting: false, code: '', problem: 'gone' }
    case 'pollFailed':
      return shouldPoll(state) ? { ...state, pollFailures: state.pollFailures + 1 } : state
    case 'timeUp':
      // the code's end has come: one being registered goes on past it (the server does not end it), and so does a press on its way
      return ['waiting', 'received', 'failed'].includes(state.phase) && !state.submitting ? { ...state, phase: 'expired', code: '', pollFailures: 0 } : state
    case 'pressed':
      return state.phase === 'received' && !state.submitting ? { ...state, submitting: true, problem: '' } : state
    case 'registered':
      // the code is spent: it is not kept past this
      return { ...state, phase: 'registered', submitting: false, code: '', clusterId: ev.clusterId, problem: '' }
    case 'refused':
      // a refusal keeps the window in the received state with the reason, so the button can be pressed again; for 409
      // and 410 the next poll then says what the code's state is
      return { ...state, submitting: false, problem: ev.problem }
    case 'polled':
      return polled(state, ev.view, ev.at)
  }
}

function polled(state: FlowState, view: RegisterCodeView, at: string): FlowState {
  if (state.submitting || state.phase === 'idle' || state.phase === 'making' || state.phase === 'registered' || state.phase === 'expired') return state
  const host = truncateText(view.server_host, 255)
  const base = { ...state, expiresAt: view.expires_at || state.expiresAt, pollFailures: 0 }
  switch (view.state) {
    case 'waiting':
      return { ...base, phase: 'waiting' }
    case 'received': {
      if (state.phase === 'received' && state.serverHost === host) return base
      const earlier = state.seenHosts.length > 0 ? state.seenHosts[state.seenHosts.length - 1] : ''
      const seen = state.seenHosts[state.seenHosts.length - 1] === host ? state.seenHosts : [...state.seenHosts, host]
      return {
        ...base, phase: 'received', serverHost: host, receivedAt: state.phase === 'received' ? state.receivedAt : at,
        earlierHost: earlier, hostChanged: earlier !== '' && earlier !== host, seenHosts: seen, problem: '',
      }
    }
    case 'registering':
      return { ...base, phase: 'registering' }
    case 'registered':
      // a registered code says its state and nothing more: the cluster is found by the name the code was made for
      return { ...base, phase: 'registered', code: '', problem: '' }
    case 'failed':
      return { ...base, phase: 'failed', failure: truncateText(view.failure) }
    case 'expired':
      return { ...base, phase: 'expired', code: '' }
    default:
      return base
  }
}

// The button is enabled only for a server that was received and no press under way.
export function canRegister(state: FlowState): boolean {
  return state.phase === 'received' && !state.submitting
}

// Polls go on while the code can still change; a registered or expired code, and one the window lost, are left.
export function shouldPoll(state: FlowState): boolean {
  return state.codeId !== '' && ['waiting', 'received', 'registering', 'failed'].includes(state.phase)
}

// A new code is made only before one exists or after the window's code ended: a code in use is never replaced.
export function mayMakeCode(state: FlowState): boolean {
  return ['idle', 'expired', 'error'].includes(state.phase)
}

const CODE_SHAPE = /^kbr_[A-Za-z0-9_-]+$/

// The two lines of the command, with the code in an environment variable and not an argument, so it is not in the process
// list. Null for an address or code that is not of the shape the script takes.
export function scriptCommand(origin: string, code: string, context: string): string | null {
  // the script takes http only for localhost, so the window shows no command it would refuse
  if (!CODE_SHAPE.test(code) || !/^(https:\/\/[^\s'"\\]+|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/[^\s'"\\]*)?)$/.test(origin)) return null
  const base = origin.replace(/\/+$/, '')
  // no context typed: no --context, the script then uses the current one and asks first
  const ctx = context.trim() === '' ? '' : ` --context ${contextWord(context)}`
  return [
    `curl -fsSLo kubeast-cluster-add.sh ${shellWord(`${base}/downloads/kubeast-cluster-add.sh`)}`,
    `KUBEAST_REGISTER_CODE=${code} bash kubeast-cluster-add.sh --url ${shellWord(base)}${ctx}`,
  ].join('\n')
}

export function expiryClock(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}`
}

// What a refused press says, by the status the server answered with.
export function refusalKey(status: number | undefined): { key: string; fallback: string } {
  switch (status) {
    case 409:
      return { key: 'cluster.register.cli.refused409', fallback: 'The code is not in the received state now. Wait for the script, or run it again.' }
    case 410:
      return { key: 'cluster.register.cli.refused410', fallback: 'The code was used or has expired. Make a new command.' }
    case 404:
      return { key: 'cluster.register.cli.refused404', fallback: 'Kubeast does not know this code any more. Make a new command.' }
    default:
      return { key: 'cluster.register.cli.refusedOther', fallback: 'The server could not register it.' }
  }
}
