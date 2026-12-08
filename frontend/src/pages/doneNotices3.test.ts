import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { announceDeleted, announceDone, clearObjects, createdNoticeNow, doneNoticeNow, doneText, noticesGone } from '@/services/createdNoticeStore'

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')

describe('a done line is cleared by a new attempt or a real move, not by the first render of a page', () => {
  it('keeps a line announced for the page being left until the address really changes', () => {
    expect(noticesGone('/helm/releases/x', '/helm/releases/x', ['/helm/releases'])).toBe(false)
    expect(noticesGone('/helm/releases/x', '/helm/releases', ['/helm/releases'])).toBe(false)
    expect(noticesGone('/helm/releases', '/clusters', ['/helm/releases'])).toBe(true)
    expect(noticesGone('/a', '/a', [undefined, undefined])).toBe(false)
  })
  it('every write that says it is done starts by clearing the last line', () => {
    for (const [p, n] of [
      ['pages/AdminRoles.tsx', 1], ['pages/admin/AccessRequests.tsx', 2], ['pages/alerts/SilenceList.tsx', 1], ['pages/admin-ai-models/useModelForm.ts', 1],
      ['pages/admin-ai-models/ModelUses.tsx', 1], ['pages/helm/modals/UpgradePreviewModal.tsx', 1], ['pages/helm/modals/RollbackModal.tsx', 1], ['pages/AdminUsers.tsx', 4],
    ] as const) expect(src(p).split('clearDone()').length - 1, p).toBeGreaterThanOrEqual(n)
  })
  it('the use name in the line is translated through the use key', () => {
    announceDone('/x', 'admin.aiModels.perUse.chosen', 'x {{use}}', { useKey: 'chat', use: 'Chat', model: 'm' })
    const d = doneNoticeNow()!
    const t = (k: string, o: Record<string, unknown>) => (k === 'admin.aiModels.use.chat' ? '채팅' : `${k}:${String(o.use)}`)
    expect(doneText(t, d)).toBe('admin.aiModels.perUse.chosen:채팅')
  })
})

describe('a done line and a deleted line each go on their own address', () => {
  it('the notice clears the two separately, and the uninstall starts by clearing the last done line', () => {
    const c = readFileSync(join(__dirname, '..', 'components/CreatedNotice.tsx'), 'utf8')
    expect(c).toContain('noticesGone(lastPath.current, pathname, [notice?.path])) clearObjects()')
    expect(c).toContain('noticesGone(lastPath.current, pathname, [doneNotice?.path])) clearDone()')
    expect(src('pages/helm/modals/UninstallModal.tsx')).toContain('onMutate: () => clearDone()')
  })
  it('a done line for the detail is gone on the list while the delete line for the list stays', () => {
    announceDone('/helm/releases/x', 'k', 'f')
    announceDeleted('/helm/releases', { kind: 'HelmRelease', name: 'x' })
    expect(noticesGone('/helm/releases/x', '/helm/releases', [doneNoticeNow()?.path])).toBe(true)
    expect(noticesGone('/helm/releases/x', '/helm/releases', [createdNoticeNow()?.path])).toBe(false)
    clearObjects()
    expect(createdNoticeNow()).toBeNull()
    expect(doneNoticeNow()).not.toBeNull()
  })
})
