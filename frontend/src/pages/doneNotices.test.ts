import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')

describe('windows that close on success say what they did, and refusals sit in the footer', () => {
  it('Silence: footer reason with the request error, Cancel off while it runs, success announced', () => {
    const s = src('pages/alerts/SilenceModal.tsx')
    expect(s).toMatch(/footerStart=\{create\.error \? <SaveFailure text=\{tr\('alertInbox\.silence\.failedWith'/)
    expect(s).toContain('failureText(create.error)')
    expect(s).toMatch(/disabled=\{create\.isPending\} className=\{modalButton\.cancel\}/)
    expect(s).toContain("announceCreated(window.location.pathname, [{ kind: 'Silence', name: silenceID }])")
    expect(s).not.toContain('silence-error')
  })
  it('Namespace create announces the new Namespace; no Korean is hard-coded in AI summaries', () => {
    expect(src('components/../pages/namespaces/NamespaceCreateDialog.tsx')).toContain("announceCreated(window.location.pathname, [{ kind: 'Namespace', name: newNsName }])")
    for (const f of ['pages/namespaces/NamespaceCreateDialog.tsx', 'pages/monitoring/MonitoringNodes.tsx', 'components/ResourceYamlCreateDialog.tsx']) {
      expect(src(f).split('\n').filter((l) => /summary/.test(l) && /[가-힣]/.test(l))).toEqual([])
    }
  })
})

describe('role, team, user and workload actions', () => {
  it('Role save, Role delete, Team add and delete, User unlock, delete, role change and detail save are announced', () => {
    const roles = src('pages/AdminRoles.tsx')
    expect(roles).toContain("announceDone(window.location.pathname, tr('adminRoles.saved'")
    expect(roles).toContain("announceDeleted(window.location.pathname, { kind: 'Role', name: vars.name })")
    const orgs = src('pages/AdminOrganizations.tsx')
    expect(orgs).toContain("announceCreated(window.location.pathname, [{ kind: 'Team', name: vars.name }])")
    expect(orgs).toContain("announceDeleted(window.location.pathname, { kind: 'Team'")
    const users = src('pages/AdminUsers.tsx')
    for (const k of ['adminUsers.unlocked', 'adminUsers.roleChanged', 'adminUsers.userSaved']) expect(users).toContain(`announceDone(window.location.pathname, tr('${k}'`)
    expect(users).toContain("announceDeleted(window.location.pathname, { kind: 'User', name: userLabel(vars.userId) })")
  })
  it('the workload action line stays until closed (no timer)', () => {
    const s = src('components/resource-detail/workload-actions/useWorkloadActions.tsx')
    expect(s).not.toMatch(/setTimeout/)
    expect(s).toContain('data-testid="workload-action-done"')
  })
  it('NetworkPolicy check: the reason is in the footer and the answer is scrolled to', () => {
    const s = src('components/resource-detail/NetworkPolicyCheckModal.tsx')
    expect(s).toContain('footerStart={errorText ? <SaveFailure text={errorText} testId="netpol-check-error" /> : undefined}')
    expect(s).toContain('scrollIntoView')
    expect(s).not.toMatch(/\{errorText && <p/)
  })
})
