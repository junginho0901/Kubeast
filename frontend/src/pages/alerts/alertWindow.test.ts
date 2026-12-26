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
    // the eighth marks a row that came from Kubeast's own engine
    expect(source.match(/<Badge[\s>]/g)).toHaveLength(8)
    expect(source).not.toContain('rounded-sm')
  })

  it('draws the Details panels of the modules on above the handling section, none of the console\'s own', () => {
    expect(source).toContain('const extraPanels = alertPanels(enabledModules(MODULES, modulesOn.names))')
    expect(source.indexOf('{extraPanels.map(')).toBeGreaterThan(source.indexOf('data-testid="alert-open-in-dashboards"'))
    expect(source.indexOf('{extraPanels.map(')).toBeLessThan(source.indexOf('data-testid="alert-handling-section"'))
    // what a panel reads (a log, events) is for the person's eyes: it is not handed on to the AI context of the window
    const context = source.slice(source.indexOf('useAIContext(data ?'), source.indexOf('const failed = save.error'))
    expect(context).not.toMatch(/extraPanels|enrich|logs/i)
  })

  it('draws the screen tabs of the modules on only for a grant with no namespace limit, and the panel only once pressed', () => {
    expect(source).toContain('clusterNamespaces?.length ? [] : alertScreenTabs(')
    expect(source).toContain('{activeScreenTab && (')
    expect(source).not.toMatch(/useEffect\([^)]*setScreenTab/)
    // each other tab (status, Incidents, Silences) leaves the module's tab
    expect(source).toContain('setShowSilences(false); setShowIncidents(false); setShowRouting(false); setScreenTab(null) }}')
    expect(source).toContain('setShowIncidents(true); setShowSilences(false); setShowRouting(false); setScreenTab(null) }}')
    expect(source).toContain('setShowSilences(true); setShowIncidents(false); setShowRouting(false); setScreenTab(null) }}')
    expect(source).toContain('setShowRouting(true); setShowSilences(false); setShowIncidents(false); setScreenTab(null) }}')
  })

  it('shows the Routing tab only where the alert store is on and the person reads the whole cluster\'s pods, not to a grant limited to namespaces', () => {
    expect(source).toContain("const storeReadable = storeOn && !clusterNamespaces?.length && has('resource.pod.read')")
    expect(source).toContain('const routingShown = showRouting && storeReadable && !activeScreenTab')
    expect(source).toContain('{storeReadable && (')
    // the Silences tab is held to the same guard, and the inbox-off page says why
    expect(source).toContain('{silencesShown && storeReadable && <SilenceList')
    expect(source).toContain('const storeForbidden = storeOn && !storeReadable')
    expect(source).toContain('(forbidden || (inboxOff && storeForbidden))')
    // another cluster's explain is never read: the tab starts again with the cluster
    expect(source).toContain('<RoutingTab key={currentCluster} />')
  })

  it('gives a user limited to namespaces, or without pod read, no Silences tab and the no-permission notice instead of the list', () => {
    expect(source).toContain("const storeReadable = storeOn && !clusterNamespaces?.length && has('resource.pod.read')")
    expect(source).toMatch(/\{storeReadable && \(\s*<Chip[^>]*\s+type="button"\s+onClick=\{\(\) => \{ setShowSilences\(true\)/)
    expect(source).toContain('{silencesShown && storeReadable && <SilenceList')
    // with the inbox off the page is the silences: the notice stands there; with it on the inbox's own refusal shows it
    expect(source).toMatch(/\{\(forbidden \|\| \(inboxOff && storeForbidden\)\) && \([\s\S]*?\{forbiddenText\}/)
    expect(source).not.toContain('{silencesShown && storeOn && <SilenceList')
  })

  it('tells the floating chat of the refused silences when the inbox is off and the notice stands in place of the list', () => {
    expect(source).toContain('const silencesRefused = inboxOff && storeOn && !storeReadable')
    expect(source).toContain("silences: silencesRefused ? 'refused' : undefined")
    expect(source).toContain("${silencesRefused ? `. ${forbiddenText}` : ''}")
  })

  it("keeps its title's icon in the neutral icon tone", () => {
    expect(source).toContain('icon={<BellRing className="w-5 h-5 text-fg-neutral-muted" />}')
  })
})
