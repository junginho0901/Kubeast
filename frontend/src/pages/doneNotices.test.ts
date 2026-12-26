import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')

describe('windows that close on success say what they did, and refusals sit in the footer', () => {
  it('Silence: footer reason with the request error, Cancel off while it runs, success announced', () => {
    const s = src('pages/alerts/SilenceModal.tsx')
    expect(s).toMatch(/footerStart=\{create\.error \? <SaveFailure text=\{tr\('alertInbox\.silence\.failedWith'/)
    expect(s).toContain('failureText(create.error)')
    expect(s).toMatch(/onClick=\{onClose\} disabled=\{create\.isPending\}>\{tr\('common\.cancel'/)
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
    expect(roles).toContain("announceDone(window.location.pathname, 'adminRoles.saved'")
    expect(roles).toContain("announceDeleted(window.location.pathname, { kind: 'Role', name: vars.name })")
    const orgs = src('pages/AdminOrganizations.tsx')
    expect(orgs).toContain("announceCreated(window.location.pathname, [{ kind: 'Team', name: vars.name }])")
    expect(orgs).toContain("announceDeleted(window.location.pathname, { kind: 'Team'")
    const users = src('pages/AdminUsers.tsx')
    for (const k of ['adminUsers.unlocked', 'adminUsers.roleChanged', 'adminUsers.userSaved']) expect(users).toContain(`announceDone(window.location.pathname, '${k}'`)
    expect(users).toContain("announceDeleted(window.location.pathname, { kind: 'User', name: userLabel(vars.userId) })")
  })
  // the shared snackbar times it: a success goes after 4 s, a failure stays until closed (floating.test)
  it('the workload action line is the shared snackbar, with no timer of its own', () => {
    const s = src('components/resource-detail/workload-actions/useWorkloadActions.tsx')
    expect(s).not.toMatch(/setTimeout/)
    expect(s).toContain('<SnackbarNotice message={done} tone="positive" testId="workload-action-done"')
  })
  it('NetworkPolicy check: the reason is in the footer and the answer is scrolled to', () => {
    const s = src('components/resource-detail/NetworkPolicyCheckModal.tsx')
    expect(s).toContain('footerStart={errorText ? <SaveFailure text={errorText} testId="netpol-check-error" /> : undefined}')
    expect(s).toContain('scrollIntoView')
    expect(s).not.toMatch(/\{errorText && <p/)
  })
})

describe('review follow-ups A to E', () => {
  it('A: the two action lines sit above the AI toggle; the CronJob lines have no timer of their own', () => {
    for (const f of ['components/resource-detail/workload-actions/useWorkloadActions.tsx', 'components/resource-detail/workload-info/WorkloadDialogs.tsx']) expect(src(f)).toContain('<SnackbarNotice')
    expect(src('ui-components.css')).toMatch(/\.snackbar-region \{\s*position: fixed;\s*right: calc\(1rem \+ var\(--app-split-w, 0px\)\);[^}]*bottom: min\(calc\(5rem \+ var\(--app-dock-h, 0px\)\), calc\(100dvh - 5rem\)\);/)
    // no wider than the bar: the clear part of a wider box took the clicks of the buttons under it
    expect(src('ui-components.css')).toMatch(/\.snackbar-region \{[^}]*width: fit-content;/)
    expect(src('components/resource-detail/workload-info/useWorkloadData.ts')).not.toMatch(/setTimeout\(\(\) => setTriggerToast/)
  })
  it('C: the detail save names the new name; D: a new try clears the old line', () => {
    expect(src('pages/AdminUsers.tsx')).toContain('userLabel(vars.userId, vars.payload.name)')
    for (const f of ['pages/admin/EditClusterDialog.tsx', 'pages/admin/RegisterClusterDialog.tsx', 'pages/alerts/SilenceModal.tsx']) expect(src(f)).toContain('clearCreated()')
  })
})
