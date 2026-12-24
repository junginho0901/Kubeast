// The notices that travel with the frontend image: what the repository's file says of the bundle's packages, and what
// the collector writes from the installed ones.

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const file = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

describe('the notices', () => {
  it('the notices name the source of elkjs and every Apache 2.0 package of the bundle, at the installed version', () => {
    const notices = file('../../../../../THIRD_PARTY_NOTICES.md')
    const version = (name: string) => (JSON.parse(file(`../../../../node_modules/${name}/package.json`)) as { version: string }).version
    expect(notices).toContain(`\`elkjs\` ${version('elkjs')}`)
    expect(notices).toContain('EPL-2.0')
    expect(notices).toContain('https://github.com/kieler/elkjs')
    for (const name of ['@prometheus-io/lezer-promql', '@grafana/lezer-logql', '@grafana/lezer-traceql', 'asciinema-player', '@profoundlogic/hogan', '@seed-design/css', '@karrotmarket/react-monochrome-icon']) {
      expect(notices).toContain(`| \`${name}\` | ${version(name)} |`)
    }
  })
  it('the bundled font and the icons keep their notices', () => {
    expect(file('../../../../public/fonts/pretendard/LICENSE.txt')).toContain('SIL OPEN FONT LICENSE Version 1.1')
    expect(file('../../../../public/fonts/pretendard/LICENSE.txt')).toContain('OTHER DEALINGS IN THE FONT SOFTWARE.')
    expect(file('../../../../node_modules/@karrotmarket/react-monochrome-icon/NOTICE')).toContain('Seed Icon')
  })
  it('the collected notices hold third party files and the licence a README carries', () => {
    const root = mkdtempSync(join(tmpdir(), 'licences-'))
    const put = (path: string, text: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    const pkg = (name: string, files: Record<string, string>) => {
      put(`node_modules/${name}/package.json`, JSON.stringify({ name, version: '1.0.0', license: 'MIT' }))
      for (const [f, text] of Object.entries(files)) put(`node_modules/${name}/${f}`, text)
    }
    put('package-lock.json', JSON.stringify({ packages: { '': {}, 'node_modules/a': {}, 'node_modules/b': {}, 'node_modules/c': {}, 'node_modules/d': {} } }))
    pkg('a', { LICENSE: 'LICENCE OF A', 'ThirdPartyNotices.txt': 'BUNDLED INSIDE A', 'README.md': '## License\nnot read' })
    pkg('b', { 'README.md': '# b\n\n## Usage\nuse it\n\nLicense\n-------\n\nPermission is granted to B\n\n## Other\nafter' })
    pkg('c', { 'README.md': '# c\n\n## License\n\nMIT text of C' })
    pkg('d', { 'README.md': '# d\nnothing' })
    const out = join(root, 'out', 'npm.txt')
    execFileSync(process.execPath, [fileURLToPath(new URL('../../../../scripts/collect-licenses.mjs', import.meta.url)), root, out], { stdio: 'pipe' })
    const text = readFileSync(out, 'utf8')
    for (const want of ['LICENCE OF A', 'BUNDLED INSIDE A', 'Permission is granted to B', 'MIT text of C', 'The package carries no licence file.']) expect(text).toContain(want)
    for (const not of ['not read', 'use it', 'after', 'nothing']) expect(text).not.toContain(not)
  })
})
