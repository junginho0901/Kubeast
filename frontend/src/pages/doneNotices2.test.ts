import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')
const has = (p: string, ...parts: string[]) => { const s = src(p); for (const x of parts) expect(s, `${p}: ${x}`).toContain(x) }

describe('the rest of the writes say what they did, and refusals keep the server reason', () => {
  it('helm rollback, uninstall and values upgrade', () => {
    has('pages/helm/modals/RollbackModal.tsx', "announceDone(window.location.pathname, 'helmReleaseDetail.rollback.done'")
    has('pages/helm/modals/UninstallModal.tsx', "announceDeleted('/helm/releases', { kind: 'HelmRelease', name, namespace })")
    has('pages/helm/modals/UpgradePreviewModal.tsx', "announceDone(window.location.pathname, 'helmReleaseDetail.upgrade.done'")
  })
  it('silence end, access approve and reject (with the request error)', () => {
    has('pages/alerts/SilenceList.tsx', "'alertInbox.silence.ended'")
    has('pages/admin/AccessRequests.tsx', "'accessRequests.admin.approved'", "'accessRequests.admin.rejected'", 'setError(failureText(err))')
    expect(src('pages/admin/AccessRequests.tsx')).not.toContain("err?.response?.data?.detail ||")
  })
  it('cluster access, role matrix and admin key revoke put a status line up top', () => {
    has('pages/admin/ClusterAccessModal.tsx', 'data-testid="cluster-access-changed"', "'cluster.access.roleSet'", "'cluster.access.removed'")
    const m = src('pages/admin/ClusterAccessModal.tsx')
    expect(m.indexOf('cluster-access-refusal')).toBeLessThan(m.indexOf('cluster-access-list'))
    has('pages/admin/ClusterRoleMatrix.tsx', 'data-testid="cluster-role-matrix-changed"')
    has('pages/admin-users/UserApiKeys.tsx', 'data-testid="admin-api-key-revoked"')
  })
  it('AI models: created, saved, deleted and used-for lines; the create window reason is in the footer', () => {
    has('pages/admin-ai-models/useModelForm.ts', "kind: 'AIModel'", "'admin.aiModels.saved'", 'announceDeleted')
    has('pages/admin-ai-models/ModelUses.tsx', "'admin.aiModels.perUse.chosen'")
    has('pages/AdminAIModels.tsx', 'footerStart={form.saveError ? <SaveFailure')
    has('pages/admin-ai-models/ModelConfigForm.tsx', '{!inModal && <ActionFailure error={saveError}')
  })
  it('bulk role, the request and sign-off reasons, Resize Cancel, investigate note, drain fallback', () => {
    has('pages/AdminUsers.tsx', "'adminUsers.bulkRoleChanged'")
    has('pages/account/ClusterAccessSection.tsx', 'setError(failureText(err))')
    has('pages/admin/AccessReview.tsx', 'setError(failureText(err))')
    has('pages/admin/ClusterHygiene.tsx', 'setError(failureText(err))')
    has('components/resource-detail/pod-info/ContainerResizeModal.tsx', 'disabled={resize.isPending} data-testid="pod-resize-close"')
    has('pages/alerts/AlertInbox.tsx', "start.isError ? 'break-words text-notice-text-failed-detail' : 'truncate text-slate-400'")
    has('components/resource-detail/node-info/useNodeData.ts', "t('common.failed.generic'")
    expect(src('components/resource-detail/node-info/useNodeData.ts')).not.toContain("|| 'Failed')")
  })
})
