import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { MAX_NAMESPACES, inNamespaces, namespaceRead, namespaceSelect, parseNamespaces, withNamespace } from './useNamespaceParam'

describe('the list namespace in the address', () => {
  it('sets, replaces and drops ?namespace= and keeps the other parameters', () => {
    const at = new URLSearchParams('cluster=self&detail=Pod/kube-system/coredns-1')
    expect(withNamespace(at, 'kube-system').toString()).toBe('cluster=self&detail=Pod%2Fkube-system%2Fcoredns-1&namespace=kube-system')
    const chosen = new URLSearchParams('cluster=self&namespace=kube-system')
    expect(withNamespace(chosen, 'default').get('namespace')).toBe('default')
    expect(withNamespace(chosen, 'all').toString()).toBe('cluster=self')
    expect(withNamespace(chosen, '').has('namespace')).toBe(false)
    // an updater gets the namespace now in the address, 'all' when none
    expect(withNamespace(chosen, (prev) => `${prev}-x`).get('namespace')).toBe('kube-system-x')
    expect(withNamespace(new URLSearchParams(), (prev) => prev).has('namespace')).toBe(false)
    // the address the page was opened with is left as it was
    expect(chosen.get('namespace')).toBe('kube-system')
  })

  it('writes and reads a list as a,b, round trip, without empty names, repeats or "all"', () => {
    const at = new URLSearchParams('cluster=self')
    const written = withNamespace(at, ['b', 'a', 'b', ' ', 'all'])
    expect(written.get('namespace')).toBe('b,a')
    expect(written.get('cluster')).toBe('self')
    expect(parseNamespaces(written.get('namespace'))).toEqual(['b', 'a'])
    expect(withNamespace(written, []).has('namespace')).toBe(false)
    expect(parseNamespaces(' a , ,b,a ')).toEqual(['a', 'b'])
    expect(parseNamespaces(null)).toEqual([])
    expect(parseNamespaces('all')).toEqual([])
  })

  it('takes at most 20 namespaces', () => {
    const many = Array.from({ length: 30 }, (_, i) => `ns-${i}`)
    expect(parseNamespaces(many.join(','))).toHaveLength(MAX_NAMESPACES)
    expect(parseNamespaces(many.join(','))[19]).toBe('ns-19')
    expect(withNamespace(new URLSearchParams(), many).get('namespace')?.split(',')).toHaveLength(MAX_NAMESPACES)
  })

  it('reads one name as that namespace and two or more as all, so the queries and the watch stay as they are', () => {
    expect(namespaceRead([])).toBe('all')
    expect(namespaceRead(['a'])).toBe('a')
    expect(namespaceRead(['a', 'b'])).toBe('all')
  })

  it('cuts rows to two or more namespaces in the browser and leaves one or none to the read', () => {
    const rows = [{ namespace: 'a' }, { namespace: 'b' }, { namespace: 'c' }, {}]
    expect(inNamespaces(rows, ['a', 'c'], (r) => r.namespace)).toEqual([{ namespace: 'a' }, { namespace: 'c' }])
    expect(inNamespaces(rows, ['a'], (r) => r.namespace)).toBe(rows)
    expect(inNamespaces(rows, [], (r) => r.namespace)).toBe(rows)
    expect(inNamespaces(undefined, ['a', 'b'], (r: { namespace?: string }) => r.namespace)).toBeUndefined()
    // a row with no namespace is in none of them
    expect(inNamespaces(rows, ['a', 'b'], (r) => r.namespace)).toHaveLength(2)
    expect(namespaceSelect(['b', 'c'])(rows)).toEqual([{ namespace: 'b' }, { namespace: 'c' }])
    expect(namespaceSelect([])(rows)).toBe(rows)
  })
})

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) sources(path, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path)
  }
  return out
}

describe('every list screen that chooses a namespace uses the shared picker', () => {
  const pages = join(__dirname, '..', 'pages')
  const files = sources(pages)

  it('no screen keeps a namespace dropdown of its own', () => {
    // Cluster View shows one namespace with its own dropdown (the picker takes a list)
    const own = files
      .filter((f) => !f.includes(join(pages, 'cluster-view')))
      .filter((f) => /isNamespaceDropdownOpen|setIsNamespaceDropdownOpen/.test(readFileSync(f, 'utf8')))
    expect(own.map((f) => f.slice(pages.length + 1))).toEqual([])
  })

  it('each screen that reads the namespace from the address takes the list it holds, or says it shows one namespace', () => {
    const users = files.filter((f) => /useNamespaceParam\(/.test(readFileSync(f, 'utf8')))
    expect(users.length).toBeGreaterThan(30)
    const bare = users.filter((f) => {
      const text = readFileSync(f, 'utf8')
      return !/\[\w+, \w+, (selectedNamespaces|chosenNamespaces)\] = useNamespaceParam\(/.test(text) && !/useNamespaceParam\(\{ multi: false \}\)/.test(text)
    })
    expect(bare.map((f) => f.slice(pages.length + 1))).toEqual([])
  })

  it('each of them cuts its rows to the list or hands them to a page that does', () => {
    const users = files.filter((f) => /useNamespaceParam\(/.test(readFileSync(f, 'utf8')) && !/multi: false/.test(readFileSync(f, 'utf8')))
    const loose = users.filter((f) => {
      const text = readFileSync(f, 'utf8')
      // the rows are cut by select (namespaceSelect), in a helper (inNamespaces), or by the server (Pods: namespaces)
      return !/namespaceSelect\(selectedNamespaces\)|inNamespaces\(|namespaces: selectedNamespaces/.test(text) && !/useBackendPoliciesData/.test(text)
    })
    expect(loose.map((f) => f.slice(pages.length + 1))).toEqual([])
  })
})
