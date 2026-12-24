import { createElement, act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  createRegisterCode: vi.fn(),
  getRegisterCode: vi.fn(),
  registerWithCode: vi.fn(),
  targetRbac: vi.fn(),
  getDeploymentMode: vi.fn(),
  registerCluster: vi.fn(),
  validateCluster: vi.fn(),
}))
vi.mock('@/services/api/clusters', async (original) => {
  const real = await original<typeof import('@/services/api/clusters')>()
  return { ...real, clustersApi: { ...real.clustersApi, ...api } }
})
vi.mock('@/components/ui/DialogOverlay', () => ({
  DialogOverlay: (p: { children?: unknown }) => p.children,
}))

import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import en from '@/i18n/locales/en.json'
import { mount, type Mounted } from '@/testing/renderTest'
import RegisterClusterDialog from './RegisterClusterDialog'
import type { RegisterCodeView } from '@/services/api/clusters'

// The Register cluster window on its own path: the CLI tab is there only with the switch on, the window registers the
// server a script handed over only when its button is pressed (once per press, again for every receive), and the command
// holds the code as an environment variable.

let mounted: Mounted | null = null
const onRegistered = vi.fn()

afterEach(async () => { await mounted?.unmount(); mounted = null; vi.useRealTimers() })
beforeAll(async () => {
  // the words as the catalog gives them, with their {{values}} filled in
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => {
  Object.assign(window.location, { origin: 'https://kubeast.example.com' })
  // the polls are one setTimeout after another; the clock also moves with real time, which the test renderer's settle() needs
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  for (const f of Object.values(api)) f.mockReset()
  onRegistered.mockReset()
  api.targetRbac.mockResolvedValue({ available: true, rbac: 'kind: ClusterRole\nmetadata:\n  name: kubeast-impersonator', credential: 'kind: ServiceAccount', chart_version: '0.9.0' })
  api.createRegisterCode.mockResolvedValue({ id: 'id1', code: 'kbr_Secret-code_1', display_name: 'prod', expires_at: new Date(Date.now() + 15 * 60_000).toISOString(), ttl_minutes: 15 })
})

async function open(codesOn: boolean) {
  api.getDeploymentMode.mockResolvedValue({ mode: 'k8s', clusterRegisterCodes: codesOn })
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  mounted = await mount(createElement(QueryClientProvider, { client: qc }, createElement(RegisterClusterDialog, { onClose: () => {}, onRegistered })))
  await mounted.settle()
  return mounted
}

const view = (over: Partial<RegisterCodeView>): RegisterCodeView => ({ id: 'id1', display_name: 'prod', state: 'waiting', expires_at: new Date(Date.now() + 10 * 60_000).toISOString(), ...over })
const tick = async (m: Mounted, times = 1) => {
  for (let i = 0; i < times; i++) {
    await act(async () => { vi.advanceTimersByTime(3000) })
    await m.settle()
  }
}
const text = (m: Mounted, id: string) => m.find(id)?.textContent ?? ''

async function toTheCommand(m: Mounted) {
  await m.click(m.find('register-tab-cli'))
  await m.change(m.find('register-name'), 'prod')
  await m.change(m.find('register-cli-context'), 'prod-seoul')
  await m.click(m.find('register-cli-make'))
  await m.settle()
}

describe('with the switch off', () => {
  it('draws the window as it was: no CLI tab, the Register button, nothing of the code flow', async () => {
    const m = await open(false)
    expect(api.getDeploymentMode).toHaveBeenCalledTimes(1)
    expect(m.find('register-tab-cli')).toBeNull()
    expect(m.find('register-cli')).toBeNull()
    expect(m.find('register-submit')).not.toBeNull()
    expect(m.find('register-tab-self')).not.toBeNull()
    expect(api.createRegisterCode).not.toHaveBeenCalled()
  })
})

describe('with the switch on', () => {
  it('draws the CLI tab beside External and This cluster, and no Register button inside it', async () => {
    const m = await open(true)
    expect(m.find('register-submit')).not.toBeNull()
    await m.click(m.find('register-tab-cli'))
    expect(m.find('register-cli')).not.toBeNull()
    expect(m.find('register-submit')).toBeNull()
    expect(m.text()).toContain('token kubeconfig only')
  })

  it('makes the code for the typed name and shows the command with the code in an environment variable, once', async () => {
    const m = await open(true)
    await toTheCommand(m)
    expect(api.createRegisterCode).toHaveBeenCalledWith('prod')
    const cmd = text(m, 'register-cli-command')
    expect(cmd).toContain('KUBEAST_REGISTER_CODE=kbr_Secret-code_1 bash kubeast-cluster-add.sh --url ')
    expect(cmd).toContain('--context prod-seoul')
    expect(cmd).not.toContain('--code')
    expect(text(m, 'register-cli-once')).toContain('works once')
    // the name stays while the code is in use
    expect(m.props(m.find('register-name')).disabled).toBe(true)
    expect(m.find('register-cli-make')).toBeNull()
  })

  it('shows the server a script handed over and registers nothing until the button is pressed', async () => {
    const m = await open(true)
    await toTheCommand(m)
    api.getRegisterCode.mockResolvedValue(view({ state: 'received', server_host: 'api.example:6443' }))
    await tick(m, 4)
    expect(text(m, 'register-cli-host')).toBe('api.example:6443')
    expect(api.registerWithCode).not.toHaveBeenCalled()
    expect(m.props(m.find('register-cli-register')).disabled).toBe(false)
    await m.click(m.find('register-cli-register'))
    await m.settle()
    expect(api.registerWithCode).toHaveBeenCalledTimes(1)
    expect(api.registerWithCode).toHaveBeenCalledWith('prod', 'kbr_Secret-code_1')
  })

  it('registers, tells the page, and lets go of the code', async () => {
    const m = await open(true)
    await toTheCommand(m)
    api.getRegisterCode.mockResolvedValue(view({ state: 'received', server_host: 'h:6443' }))
    api.registerWithCode.mockResolvedValue({ id: 'prod', display_name: 'prod' })
    await tick(m)
    await m.click(m.find('register-cli-register'))
    await m.settle()
    // the id comes with it, so the page can open the cluster's Check
    expect(onRegistered).toHaveBeenCalledWith('prod', 'prod')
    expect(m.find('register-cli-registered')).not.toBeNull()
    expect(m.find('register-cli-command')).toBeNull()
  })

  it('does not press again after a failed press, nor when the script hands over again: each receive waits for its own press', async () => {
    const m = await open(true)
    await toTheCommand(m)
    api.getRegisterCode.mockResolvedValue(view({ state: 'received', server_host: 'a.example:6443' }))
    api.registerWithCode.mockRejectedValue({ response: { status: 500, data: { detail: 'boom' } } })
    await tick(m)
    await m.click(m.find('register-cli-register'))
    await m.settle()
    expect(api.registerWithCode).toHaveBeenCalledTimes(1)
    // a failed press: the window stays, polls go on, nothing is sent
    await tick(m, 3)
    expect(api.registerWithCode).toHaveBeenCalledTimes(1)
    expect(m.find('register-cli-register')).not.toBeNull()
    // the server says the try failed, then the script hands over another server
    api.getRegisterCode.mockResolvedValue(view({ state: 'failed', failure: 'Kubeast could not reach https://127.0.0.1:6443' }))
    await tick(m)
    expect(text(m, 'register-cli-failed')).toContain('could not reach')
    api.getRegisterCode.mockResolvedValue(view({ state: 'received', server_host: 'b.example:6443' }))
    await tick(m, 3)
    expect(text(m, 'register-cli-host')).toBe('b.example:6443')
    expect(m.find('register-cli-changed')).not.toBeNull()
    expect(api.registerWithCode).toHaveBeenCalledTimes(1)
    await m.click(m.find('register-cli-register'))
    await m.settle()
    expect(api.registerWithCode).toHaveBeenCalledTimes(2)
  })

  it('draws the server host and the failure as text, not as markup', async () => {
    const m = await open(true)
    await toTheCommand(m)
    api.getRegisterCode.mockResolvedValue(view({ state: 'received', server_host: '<img src=x onerror=alert(1)>' }))
    await tick(m)
    const host = m.find('register-cli-host')
    expect(host?.textContent).toBe('<img src=x onerror=alert(1)>')
    expect(host?.childNodes.every((c) => c.nodeType === 3)).toBe(true)
  })

  it('says a code that ended and offers a new command', async () => {
    const m = await open(true)
    await toTheCommand(m)
    api.getRegisterCode.mockResolvedValue(view({ state: 'expired' }))
    await tick(m)
    expect(m.find('register-cli-expired')).not.toBeNull()
    expect(m.find('register-cli-make')).not.toBeNull()
    expect(m.find('register-cli-command')).toBeNull()
  })

  it('does not keep the code in the address, history, either storage or the console', async () => {
    const win = window as unknown as Record<string, unknown>
    const session = { setItem: () => {}, getItem: () => null, removeItem: () => {} }
    const history = { pushState: () => {}, replaceState: () => {} }
    win.sessionStorage = session
    win.history = history
    const spies = [
      vi.spyOn(window.localStorage, 'setItem'), vi.spyOn(session, 'setItem'),
      vi.spyOn(history, 'pushState'), vi.spyOn(history, 'replaceState'),
      vi.spyOn(console, 'log'), vi.spyOn(console, 'info'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error'),
    ]
    const m = await open(true)
    await toTheCommand(m)
    api.getRegisterCode.mockResolvedValue(view({ state: 'received', server_host: 'h:6443' }))
    await tick(m, 2)
    expect(text(m, 'register-cli-command')).toContain('kbr_Secret-code_1')
    for (const s of spies) expect(JSON.stringify(s.mock.calls), String(s.getMockName())).not.toContain('kbr_')
    expect(window.location.search).toBe('')
    expect(String((window.location as { hash?: string }).hash ?? '')).not.toContain('kbr_')
    for (const s of spies) s.mockRestore()
  })

  it('does not ask a write route when the window opens, with the tab on or off', async () => {
    for (const on of [false, true]) {
      await open(on)
      expect(api.createRegisterCode).not.toHaveBeenCalled()
      expect(api.registerWithCode).not.toHaveBeenCalled()
      await mounted?.unmount()
      mounted = null
    }
  })

  it('leaves --context out of the command while no context is typed', async () => {
    const m = await open(true)
    await m.click(m.find('register-tab-cli'))
    await m.change(m.find('register-name'), 'prod')
    await m.click(m.find('register-cli-make'))
    await m.settle()
    const cmd = text(m, 'register-cli-command')
    expect(cmd).toContain('--url https://kubeast.example.com')
    expect(cmd).not.toContain('--context')
  })
})

describe('the CLI tab while a code is in use', () => {
  it('keeps the other tabs shut and the name fixed, so the window holds one code', async () => {
    const m = await open(true)
    await toTheCommand(m)
    expect(m.props(m.find('register-tab-external')).disabled).toBe(true)
    expect(m.props(m.find('register-tab-self')).disabled).toBe(true)
    expect(m.find('register-cli')).not.toBeNull()
    expect(m.find('register-cli-make')).toBeNull()
    expect(api.createRegisterCode).toHaveBeenCalledTimes(1)
  })

  it('opens the tabs and the name again once the code has ended', async () => {
    const m = await open(true)
    await toTheCommand(m)
    api.getRegisterCode.mockResolvedValue(view({ state: 'expired' }))
    await tick(m)
    expect(m.props(m.find('register-tab-external')).disabled).toBe(false)
    expect(m.props(m.find('register-name')).disabled).toBe(false)
  })
})

describe('what a refused press says', () => {
  const cases: Array<[number, string]> = [
    [404, 'Kubeast does not know this code any more. Make a new command.'],
    [409, 'The code is not in the received state now. Wait for the script, or run it again.'],
    [410, 'The code was used or has expired. Make a new command.'],
    [400, 'display_name is not the name of the code'],
    [500, 'registration failed; see the Register window'],
    [503, 'audit unavailable'],
  ]
  for (const [status, words] of cases) {
    it(`draws, for ${status}, ${words}`, async () => {
      const m = await open(true)
      await toTheCommand(m)
      api.getRegisterCode.mockResolvedValue(view({ state: 'received', server_host: 'h:6443' }))
      await tick(m)
      api.registerWithCode.mockRejectedValue({ response: { status, data: { detail: words } } })
      await m.click(m.find('register-cli-register'))
      await m.settle()
      expect(text(m, 'register-cli-refused')).toBe(words)
      expect(m.props(m.find('register-cli-register')).disabled).toBe(false)
    })
  }
})

describe('the polling of a code', () => {
  const calls = () => api.getRegisterCode.mock.calls.length

  it('stops once the cluster is registered', async () => {
    const m = await open(true)
    await toTheCommand(m)
    api.getRegisterCode.mockResolvedValue(view({ state: 'received', server_host: 'h:6443' }))
    api.registerWithCode.mockResolvedValue({ id: 'prod', display_name: 'prod' })
    await tick(m, 2)
    await m.click(m.find('register-cli-register'))
    await m.settle()
    const seen = calls()
    await tick(m, 4)
    expect(calls()).toBe(seen)
  })

  it('stops once the code has expired', async () => {
    const m = await open(true)
    await toTheCommand(m)
    api.getRegisterCode.mockResolvedValue(view({ state: 'expired' }))
    await tick(m)
    const seen = calls()
    expect(seen).toBeGreaterThan(0)
    await tick(m, 4)
    expect(calls()).toBe(seen)
  })

  it('stops when the window closes', async () => {
    const m = await open(true)
    await toTheCommand(m)
    api.getRegisterCode.mockResolvedValue(view({ state: 'waiting' }))
    await tick(m, 2)
    const seen = calls()
    expect(seen).toBeGreaterThan(0)
    await m.unmount()
    mounted = null
    await act(async () => { vi.advanceTimersByTime(30_000) })
    expect(calls()).toBe(seen)
  })
})

describe('the CLI tab: the end of a code, a poll that gets no answer, the name, a registration seen by the poll', () => {
  const calls = () => api.getRegisterCode.mock.calls.length

  it('asks the next poll only after the last one has answered', async () => {
    const m = await open(true)
    await toTheCommand(m)
    let answer: (v: RegisterCodeView) => void = () => {}
    api.getRegisterCode.mockReturnValue(new Promise<RegisterCodeView>((resolve) => { answer = resolve }))
    await tick(m)
    expect(calls()).toBe(1)
    // a slow answer is waited for: three more intervals ask nothing
    await tick(m, 3)
    expect(calls()).toBe(1)
    api.getRegisterCode.mockResolvedValue(view({ state: 'waiting' }))
    answer(view({ state: 'waiting' }))
    await m.settle()
    await tick(m)
    expect(calls()).toBe(2)
  })

  it('ends a code at its time, shown with no answer from the server, and opens the name and tabs again', async () => {
    const m = await open(true)
    api.createRegisterCode.mockResolvedValue({ id: 'id1', code: 'kbr_Secret-code_1', display_name: 'prod', expires_at: new Date(Date.now() + 60_000).toISOString(), ttl_minutes: 1 })
    await toTheCommand(m)
    api.getRegisterCode.mockRejectedValue({ response: { status: 500 } })
    expect(m.find('register-cli-expired')).toBeNull()
    await act(async () => { vi.advanceTimersByTime(61_000) })
    await m.settle()
    expect(m.find('register-cli-expired')).not.toBeNull()
    expect(m.find('register-cli-command')).toBeNull()
    expect(m.props(m.find('register-name')).disabled).toBe(false)
  })

  it('times the code from when it was made, not by the server\'s end on this computer\'s clock', async () => {
    const m = await open(true)
    // this computer's clock is ahead of the server's: the end the server names is already past here
    const past = new Date(Date.now() - 3_600_000).toISOString()
    api.createRegisterCode.mockResolvedValue({ id: 'id1', code: 'kbr_Secret-code_1', display_name: 'prod', expires_at: past, ttl_minutes: 15 })
    await toTheCommand(m)
    api.getRegisterCode.mockResolvedValue(view({ state: 'waiting', expires_at: past }))
    await tick(m, 2)
    await m.settle()
    expect(m.find('register-cli-expired')).toBeNull()
    expect(m.find('register-cli-command')).not.toBeNull()
    await act(async () => { vi.advanceTimersByTime(15 * 60_000 + 1000) })
    await m.settle()
    expect(m.find('register-cli-expired')).not.toBeNull()
  })

  it('says after three polls in a row with no answer that Kubeast is not answering, and stops saying it once one comes', async () => {
    const m = await open(true)
    await toTheCommand(m)
    api.getRegisterCode.mockRejectedValue({ response: { status: 503 } })
    await tick(m, 2)
    expect(m.find('register-cli-nopoll')).toBeNull()
    await tick(m)
    expect(text(m, 'register-cli-nopoll')).toContain('did not answer the last 3 checks')
    api.getRegisterCode.mockResolvedValue(view({ state: 'waiting' }))
    await tick(m)
    expect(m.find('register-cli-nopoll')).toBeNull()
    // the command is still there: a poll that fails ends nothing
    expect(m.find('register-cli-command')).not.toBeNull()
  })

  it('holds the name from the moment the code is asked for, and registers the name the server gave back', async () => {
    const m = await open(true)
    await m.click(m.find('register-tab-cli'))
    await m.change(m.find('register-name'), 'prod')
    let made: (v: unknown) => void = () => {}
    api.createRegisterCode.mockReturnValue(new Promise((resolve) => { made = resolve }))
    await m.click(m.find('register-cli-make'))
    expect(m.props(m.find('register-name')).disabled).toBe(true)
    made({ id: 'id1', code: 'kbr_Secret-code_1', display_name: 'prod-as-made', expires_at: new Date(Date.now() + 15 * 60_000).toISOString(), ttl_minutes: 15 })
    await m.settle()
    api.getRegisterCode.mockResolvedValue(view({ state: 'received', server_host: 'h:6443' }))
    api.registerWithCode.mockResolvedValue({ id: 'prod-as-made', display_name: 'prod-as-made' })
    await tick(m)
    expect(text(m, 'register-cli-received')).toContain('Name: prod-as-made')
    await m.click(m.find('register-cli-register'))
    await m.settle()
    expect(api.registerWithCode).toHaveBeenCalledWith('prod-as-made', 'kbr_Secret-code_1')
  })

  it('tells the page when a poll sees the cluster registered (the press was lost or came from another tab), once, with no id', async () => {
    const m = await open(true)
    await toTheCommand(m)
    api.getRegisterCode.mockResolvedValue(view({ state: 'received', server_host: 'h:6443' }))
    await tick(m)
    api.getRegisterCode.mockResolvedValue({ id: 'id1', state: 'registered', expires_at: new Date(Date.now() + 60_000).toISOString() })
    await tick(m)
    expect(onRegistered).toHaveBeenCalledTimes(1)
    expect(onRegistered).toHaveBeenCalledWith('prod')
    expect(m.find('register-cli-registered')).not.toBeNull()
    const seen = calls()
    await tick(m, 3)
    expect(calls()).toBe(seen)
    expect(onRegistered).toHaveBeenCalledTimes(1)
  })

  it('does not tell the page twice when the press itself registered the cluster while a poll was on its way', async () => {
    const m = await open(true)
    await toTheCommand(m)
    api.getRegisterCode.mockResolvedValue(view({ state: 'received', server_host: 'h:6443' }))
    await tick(m)
    let finish: (v: unknown) => void = () => {}
    api.registerWithCode.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    await m.click(m.find('register-cli-register'))
    api.getRegisterCode.mockResolvedValue({ id: 'id1', state: 'registered', expires_at: new Date(Date.now() + 60_000).toISOString() })
    await tick(m)
    finish({ id: 'prod', display_name: 'prod' })
    await m.settle()
    expect(onRegistered).toHaveBeenCalledTimes(1)
    expect(onRegistered).toHaveBeenCalledWith('prod', 'prod')
  })
})

describe('Prepare the cluster', () => {
  it('opens the panel with the chart\'s text, and the EKS access entry beside it for an exec kubeconfig', async () => {
    const m = await open(false)
    expect(m.find('register-prepare-panel')).toBeNull()
    expect(api.targetRbac).not.toHaveBeenCalled()
    await m.click(m.find('register-prepare-toggle'))
    await m.settle()
    expect(text(m, 'register-prepare-text')).toContain('kubeast-impersonator')
    expect(text(m, 'register-prepare-command-rbac-0')).toBe('kubectl --context <context> apply -f kubeast-rbac.yaml')
    expect(m.find('register-prepare-eks-entry')).toBeNull()
    await m.click(m.find('register-prepare-tab-credential'))
    expect(text(m, 'register-prepare-text')).toContain('ServiceAccount')
  })

  it('says why there is no text where the chart did not render it', async () => {
    api.targetRbac.mockResolvedValue({ available: false, reason: 'Rendered by the Helm chart.' })
    const m = await open(false)
    await m.click(m.find('register-prepare-toggle'))
    await m.settle()
    expect(text(m, 'register-prepare-unavailable')).toBe('Rendered by the Helm chart.')
    expect(m.find('register-prepare-download')).toBeNull()
  })

  it('shows the access entry as a pair with the RBAC once Test named an EKS cluster and role', async () => {
    api.validateCluster.mockResolvedValue({ healthy: false, message: 'unauthorized', eks_cluster: 'prod', eks_role_arn: 'arn:aws:iam::111122223333:role/kubeast' })
    const m = await open(false)
    await m.change(m.find('register-name'), 'prod')
    const box = m.findAll((n) => n.nodeName === 'TEXTAREA')[0]
    await m.change(box, 'apiVersion: v1')
    const test = m.findAll((n) => n.nodeName === 'BUTTON' && n.textContent === 'Test connection')[0]
    await m.click(test)
    await m.settle()
    await m.click(m.find('register-prepare-toggle'))
    await m.settle()
    expect(text(m, 'register-prepare-eks-entry')).toBe('aws eks create-access-entry --cluster-name prod --principal-arn arn:aws:iam::111122223333:role/kubeast --kubernetes-groups kubeast:impersonator')
  })
})
