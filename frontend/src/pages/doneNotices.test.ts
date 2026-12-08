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
