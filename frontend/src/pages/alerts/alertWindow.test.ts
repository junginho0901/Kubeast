import { describe, expect, it } from 'vitest'
import source from './AlertInbox.tsx?raw'

// The alert window follows ?alert=, which back, forward and a link change while it is open. Each alert gets a window of
// its own, so a note being typed, the report and silence windows and a save under way do not carry over to the next
// alert (alert-inbox.spec.ts moves the window with a note typed).
describe('the alert window', () => {
  it('is one window per alert', () => {
    expect(source).toMatch(/<AlertDetailModal key=\{openId\} id=\{openId\}/)
  })

  it('writes a save\'s or an investigation\'s answer to the alert it was asked for, not the one open when it comes', () => {
    expect(source).toContain('mutationFn: ({ alert, marks }: { alert: string; marks: AlertInboxMarks }) => api.setAlertInboxMarks(alert, marks),')
    expect(source).toContain('mutationFn: (alert: string) => api.investigateAlertInboxItem(alert),')
    expect(source.match(/queryClient\.setQueryData\(\['alert-inbox', 'one', alert\], fresh\)/g)).toHaveLength(2)
    expect(source).not.toContain("setQueryData(['alert-inbox', 'one', id]")
    for (const call of source.match(/save\.mutate\([^)]*\)/g) ?? []) expect(call).toContain('alert: id')
    expect(source).toContain('start.mutate(id)')
  })

  it('draws the status, investigation and handling badges of the list and the window as pills', () => {
    expect(source.match(/rounded-full border/g)).toHaveLength(7)
    expect(source).not.toContain('rounded-sm')
  })

  it('gives a user limited to namespaces, or without pod read, no Silences tab and the no-permission notice instead of the list', () => {
    expect(source).toContain("const storeReadable = storeOn && has('resource.pod.read') && !clusterNamespaces?.length")
    expect(source).toMatch(/\{storeReadable && \(\s*<button[^>]*\s+type="button"\s+onClick=\{\(\) => \{ setShowSilences\(true\)/)
    expect(source).toContain('{silencesShown && storeReadable && <SilenceList')
    expect(source).toMatch(/silencesShown && storeOn && !storeReadable && \([\s\S]*?data-testid="alert-silences-forbidden"[\s\S]*?\{forbiddenText\}/)
    expect(source).not.toContain('{silencesShown && storeOn && <SilenceList')
  })

  it('tells the floating chat of the refused silences when the inbox is off and the notice stands in place of the list', () => {
    expect(source).toContain('const silencesRefused = inboxOff && storeOn && !storeReadable')
    expect(source).toContain("silences: silencesRefused ? 'refused' : undefined")
    expect(source).toContain("${silencesRefused ? `. ${forbiddenText}` : ''}")
  })

  it("keeps its title's icon in the neutral icon tone", () => {
    expect(source).toContain('icon={<BellRing className="w-5 h-5 text-slate-400" />}')
  })
})
