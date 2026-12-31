import { readFileSync } from 'node:fs'
import { srcSources } from '@/testing/srcFiles'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import consoleEn from './locales/en.json'
import consoleKo from './locales/ko.json'
import { enWithModules as en, koWithModules as ko, moduleCatalogFiles } from '@/testing/catalogs'

// Every static key the UI passes to t() / tr() / i18next.t() / <Trans i18nKey> needs a Korean entry:
// without one the English default shows in the Korean UI. Kubernetes field names keep their English
// text as the Korean value on purpose (the entry is still there). The catalogs are the console's with each module's
// own (src/testing/catalogs), as the screens read them.

const SRC = join(process.cwd(), 'src')
const files = srcSources().filter((f) => /\.tsx?$/.test(f.rel))

const KEY = [/\b(?:tr|t|i18next\.t)\(\s*'([a-zA-Z]\w*\.[\w.]+)'/g, /<Trans i18nKey="([\w.]+)"/g]
const used = new Map<string, string>()
for (const f of files) {
  for (const re of KEY) for (const m of f.text.matchAll(re)) if (!used.has(m[1])) used.set(m[1], f.rel)
}

const lookup = (key: string): unknown =>
  key.split('.').reduce<unknown>((o, p) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[p] : undefined), ko)

describe('English catalog', () => {
  const blocks = [['cluster.access', '../pages/admin/ClusterAccessModal.tsx'], ['cluster.noAccess', '../components/Layout.tsx'], ['cluster.noAccess', '../components/AccessHelp.tsx']]
  const block = (cat: unknown, key: string) =>
    (key.split('.').reduce<unknown>((o, p) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[p] : undefined), cat) ?? {}) as Record<string, string>

  it('has the entries of the cluster access window and of the notice for a user with no cluster', () => {
    for (const [key] of blocks) expect(Object.keys(block(en, key)).sort(), key).toEqual(Object.keys(block(ko, key)).sort())
  })

  it('says what the screens have written beside each of those calls', () => {
    for (const [key, file] of blocks) {
      const src = readFileSync(join(SRC, 'i18n', file), 'utf8')
      for (const m of src.matchAll(new RegExp(`\\btr\\(\\s*'${key}\\.(\\w+)'\\s*,\\s*'((?:[^'\\\\]|\\\\.)*)'`, 'g'))) expect(block(en, key)[m[1]], m[1]).toBe(m[2])
      for (const m of src.matchAll(new RegExp(`\\bt\\(\\s*'${key}\\.(\\w+)'\\s*,\\s*\\{\\s*defaultValue:\\s*'((?:[^'\\\\]|\\\\.)*)'`, 'g'))) expect(block(en, key)[m[1]], m[1]).toBe(m[2])
    }
  })
})

describe('Korean catalog', () => {
  it('finds the keys the UI uses', () => {
    expect(used.size).toBeGreaterThan(1000)
  })

  it('has a Korean entry for every key the UI uses', () => {
    // a list read with returnObjects (aiChat.quickQuestions) counts as an entry
    const missing = [...used].filter(([k]) => lookup(k) === undefined || (typeof lookup(k) === 'object' && !Array.isArray(lookup(k)))).map(([k, f]) => `${k} (${f})`)
    expect(missing).toEqual([])
  })

  // i18next reads some option names itself: `ns` picks the catalog namespace, `lng` the language — passed as a
  // value (`t(key, { ns: namespace })`) the lookup goes elsewhere and the raw key shows (the Helm rollback window).
  it('never uses an i18next option name as a placeholder', () => {
    const reserved = /\{\{\s*(ns|lng|lngs|defaultValue|keySeparator|nsSeparator|returnObjects)\s*[},]/
    const bad: string[] = []
    const walkCat = (o: unknown, path: string) => {
      if (typeof o === 'string') { if (reserved.test(o)) bad.push(path) } else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) walkCat(v, path ? `${path}.${k}` : k)
    }
    walkCat(en, 'en'); walkCat(ko, 'ko')
    const calls = files.flatMap((f) => [...f.text.matchAll(/\b(?:tr|t)\(\s*'[\w.]+'\s*,\s*\{[^}]*\bns:\s*(?!DETAIL_NS)/g)].map(() => f.rel))
    expect([...bad, ...calls]).toEqual([])
  })

  // A call's English default and its catalog entries take the same placeholders: Advanced Search passed start, end
  // and total to a pager entry written with current and total ("Page  / 523"), and two loading lines lost their count.
  // `suffix` is an English plural ending ("lease{{suffix}}") the Korean entries leave out.
  it("gives each call's default and its catalog entries the same placeholders", () => {
    const names = (s: string) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).filter((n) => n !== 'suffix').sort().join(',')
    const at = (cat: unknown, key: string) =>
      key.split('.').reduce<unknown>((o, p) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[p] : undefined), cat)
    const bad: string[] = []
    for (const f of files) {
      for (const m of f.text.matchAll(/\b(?:tr|t)\(\s*'([\w.:-]+)'\s*,\s*'((?:[^'\\]|\\.)*)'/g)) {
        for (const [lang, cat] of [['en', en], ['ko', ko]] as const) {
          const entry = at(cat, m[1])
          if (typeof entry === 'string' && names(entry) !== names(m[2])) bad.push(`${lang} ${m[1]} (${f.rel})`)
        }
      }
    }
    expect(bad).toEqual([])
  })

  it('never uses a key both as a label and as the parent of other keys', () => {
    const keys = [...used.keys()]
    expect(keys.filter((k) => keys.some((o) => o.startsWith(`${k}.`)))).toEqual([])
  }, 30_000)

  // A key built from a value (`adminRoles.catalog.permission.${key}`) is not in the list above: every
  // entry the English catalog has under such a prefix needs its Korean entry too (seven permission
  // descriptions were English in the Korean UI because of this gap).
  it('has a Korean entry for every English entry under a key built from a value', () => {
    const prefixes = new Set<string>()
    for (const f of files) {
      for (const m of f.text.matchAll(/\b(?:tr|t|i18next\.t)\(\s*`([a-zA-Z][\w.]*)\.\$\{/g)) prefixes.add(m[1])
    }
    expect(prefixes.size).toBeGreaterThan(20)
    const leaves = (o: unknown, p = ''): string[] =>
      o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => leaves(v, p ? `${p}.${k}` : k)) : [p]
    const enLookup = (key: string): unknown =>
      key.split('.').reduce<unknown>((o, p) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[p] : undefined), en)
    const missing: string[] = []
    for (const prefix of prefixes) {
      if (typeof lookup(prefix) !== 'object') {
        missing.push(`${prefix} (no Korean block)`)
        continue
      }
      // a plural's _one form is English only
      for (const leaf of leaves(enLookup(prefix))) if (leaf && !leaf.endsWith('_one') && lookup(`${prefix}.${leaf}`) === undefined) missing.push(`${prefix}.${leaf}`)
    }
    expect(missing).toEqual([])
  })

  // The confirmed term table (kubeast/records/terms-pr8-20261009.md in the playground): kubernetes.io/ko terms,
  // "아니요", "삭제" for helm uninstall, empty values without parentheses, and the polite form for sentences.
  it('keeps the agreed Korean terms', () => {
    const banned = ['라벨', '수명주기', '모든 Namespace', '아니오', '언인스톨', '(없음)', '비가용', '을(를)']
    const values = (o: unknown, p = ''): [string, string][] =>
      o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => values(v, p ? `${p}.${k}` : k)) : [[p, String(o)]]
    const all = values(ko)
    expect(all.filter(([, v]) => banned.some((b) => v.includes(b))).map(([k, v]) => `${k}: ${v}`)).toEqual([])
    // a sentence ends in "…니다." — "…한다." / "…모은다." is the written-report form
    expect(all.filter(([, v]) => /[가-힣](?<![니습])다\.(\s|$)/.test(v)).map(([k, v]) => `${k}: ${v}`)).toEqual([])
  })

  // kubeast/records/change-checklist.md D4: the names of Kubernetes kinds stay English in a Korean text (Pod, Node, Namespace),
  // as v0.8.3's catalog had them. 노드 stays only where it is no kind: the dots of a node graph.
  it('writes the Kubernetes kinds Pod, Node and Namespace in English', () => {
    const values = (o: unknown, p = ''): [string, string][] =>
      o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => values(v, p ? `${p}.${k}` : k)) : [[p, String(o)]]
    const mayKeepNode = ['nodeGraph']
    const found = values(ko).filter(([k, v]) => /파드|네임스페이스/.test(v) || (/노드/.test(v) && !mayKeepNode.some((a) => k.endsWith(`.${a}`))))
    expect(found.map(([k, v]) => `${k}: ${v}`)).toEqual([])
  })

  it('has a Korean entry for every drawer section title', () => {
    const detail = (ko as { detail: Record<string, string> }).detail
    const missing: string[] = []
    for (const f of files) {
      for (const m of f.text.matchAll(/<InfoSection\b[^>]*?\btitle="([^"]+)"/g)) {
        if (detail[`section:${m[1]}`] === undefined && detail[m[1]] === undefined) missing.push(`${m[1]} (${f.rel})`)
      }
    }
    expect(missing).toEqual([])
  })
})

// The keys written twice in one object of a JSON text, as `parent.key`: JSON.parse keeps the last value, so only the
// text shows them.
function repeatedKeys(text: string): string[] {
  type Frame = { object: boolean; keys: Set<string>; path: string; last: string }
  const stack: Frame[] = []
  const repeated: string[] = []
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"') {
      let end = i + 1
      while (text[end] !== '"') end += text[end] === '\\' ? 2 : 1
      const word = JSON.parse(text.slice(i, end + 1)) as string
      i = end
      let next = end + 1
      while (/\s/.test(text[next] ?? '')) next++
      const top = stack[stack.length - 1]
      if (text[next] === ':' && top?.object) {
        if (top.keys.has(word)) repeated.push(top.path ? `${top.path}.${word}` : word)
        top.keys.add(word)
        top.last = word
      }
    } else if (c === '{' || c === '[') {
      const top = stack[stack.length - 1]
      const path = !top ? '' : top.object ? (top.path ? `${top.path}.${top.last}` : top.last) : `${top.path}[]`
      stack.push({ object: c === '{', keys: new Set(), path, last: '' })
    } else if (c === '}' || c === ']') stack.pop()
  }
  return repeated
}

describe('Catalog files', () => {
  // Screen names stay in English in Korean; a button is a Korean word, save on the Receivers tab, whose buttons are all
  // English (receiversTab.test.ts).
  it('writes the Refresh button in Korean wherever it is named', () => {
    const found: string[] = []
    for (const f of [join(SRC, 'i18n', 'locales', 'ko.json'), ...moduleCatalogFiles('ko')]) {
      const catalog = JSON.parse(readFileSync(f, 'utf8')) as { alertReceivers?: { refresh?: string } }
      delete catalog.alertReceivers?.refresh
      JSON.stringify(catalog, (key, value: unknown) => {
        if (typeof value === 'string' && /\bRefresh\b/.test(value)) found.push(`${key}: ${value}`)
        return value
      })
    }
    expect(found).toEqual([])
  })

  // ko.json had setup.submitLoading twice (the same words): an edit to the first would never have shown.
  it('write no key twice in one object', () => {
    const files = [...['en.json', 'ko.json'].map((name) => join(SRC, 'i18n', 'locales', name)), ...moduleCatalogFiles('en'), ...moduleCatalogFiles('ko')]
    for (const f of files) expect(repeatedKeys(readFileSync(f, 'utf8')), relative(SRC, f)).toEqual([])
  })

  // A module's strings load with its chunks (the dashboards module: modules/dashboards/strings.ts): its catalog holds
  // keys of its own, which the console's catalog does not hold, and each English entry has its Korean one (a plural's
  // _one form is English only).
  it("keep a module's strings in its own catalog, in both languages", () => {
    expect(moduleCatalogFiles('en').length).toBeGreaterThan(0)
    const leaves = (o: unknown, p = ''): string[] =>
      o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => leaves(v, p ? `${p}.${k}` : k)) : [p]
    for (const enFile of moduleCatalogFiles('en')) {
      const own = JSON.parse(readFileSync(enFile, 'utf8')) as Record<string, unknown>
      const koOwn = JSON.parse(readFileSync(enFile.replace(/en\.json$/, 'ko.json'), 'utf8')) as Record<string, unknown>
      const where = relative(SRC, enFile)
      expect(Object.keys(own).filter((k) => k in consoleEn || k in consoleKo), where).toEqual([])
      expect(Object.keys(koOwn).sort(), where).toEqual(Object.keys(own).sort())
      const koLeaves = new Set(leaves(koOwn))
      expect(leaves(own).filter((k) => !k.endsWith('_one') && !koLeaves.has(k)), where).toEqual([])
      expect([...koLeaves].filter((k) => !leaves(own).includes(k)), where).toEqual([])
    }
  }, 30_000)

  it('are read for repeated keys by place, not by name alone, and not inside a value', () => {
    expect(repeatedKeys('{"a": {"x": 1, "y": "x", "x": 2}, "b": {"x": [{"x": 1}, {"x": 2}]}, "c": "\\"x\\": 1", "d": {"e": {"x": 1, "x": 1}}}'))
      .toEqual(['a.x', 'd.e.x'])
  })
})
