// What a stylesheet gives an element, worked out without a browser: the cascade of flat CSS (layers, specificity,
// order) over a small tree, variables and lengths resolved. For seed-values.mjs, which asks two stylesheets the same
// questions: a 1440×900 screen with a mouse, no wish for less motion or more contrast, nothing hovered or pressed.

const SCREEN = { width: 1440, height: 900 }
const REM = 16

// ---- the tree: markup as React writes it (each tag closed, attributes in double quotes) ----

const VOID = new Set(['input', 'br', 'hr', 'img', 'path', 'circle', 'rect', 'line'])
export function parseHtml(html, root = {}) {
  const top = { tag: 'html', attrs: root, children: [], parent: null }
  let at = top
  for (const m of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>/g)) {
    if (m[1]) { at = at.parent ?? at; continue }
    const attrs = Object.fromEntries([...m[3].matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map((a) => [a[1], (a[2] ?? '').replaceAll('&#x27;', "'").replaceAll('&quot;', '"').replaceAll('&gt;', '>').replaceAll('&amp;', '&')]))
    const node = { tag: m[2].toLowerCase(), attrs, children: [], parent: at }
    at.children.push(node)
    if (!m[4] && !VOID.has(node.tag)) at = node
  }
  return top
}
export function* nodes(node) { for (const c of node.children) { yield c; yield* nodes(c) } }

// ---- selectors ----

// each character outside quotes and escapes, with the depth of the brackets around it
function* bare(text) {
  let depth = 0
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\') { i += 1; continue }
    if (quote) { if (ch === quote) quote = ''; continue }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '(' || ch === '[') depth += 1
    if (ch === ')' || ch === ']') depth -= 1
    yield { ch, i, depth }
  }
}
function splitTop(text, sep = ',') {
  const cuts = [...bare(text)].filter((c) => c.ch === sep && c.depth === 0).map((c) => c.i)
  return [-1, ...cuts].map((from, n) => text.slice(from + 1, cuts[n] ?? text.length).trim()).filter(Boolean)
}

const PART = /^(?:(\*|[a-zA-Z][\w-]*)|\.((?:\\.|[\w-])+)|#((?:\\.|[\w-])+)|\[\s*([\w-]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([\w-]+))\s*[is]?\s*)?\]|(::?)([\w-]+))/
// one complex selector as compounds from the right: [{ comb: how it sits to the one on its right, tests }]
function parseSelector(text) {
  const list = [{ comb: null, tests: [] }]
  let rest = text.trim()
  while (rest) {
    const gap = /^\s*([>+~])\s*|^\s+/.exec(rest)
    if (gap) { list.push({ comb: gap[1] ?? ' ', tests: [] }); rest = rest.slice(gap[0].length); continue }
    const m = PART.exec(rest)
    if (!m) throw new Error(`a selector this script does not read: ${text}`)
    rest = rest.slice(m[0].length)
    let arg
    if (m[9] && rest[0] === '(') {
      const end = [...bare(rest)].find((c) => c.depth === 0).i
      arg = rest.slice(1, end)
      rest = rest.slice(end + 1)
    }
    const clean = (s) => s?.replace(/\\(.)/g, '$1')
    list.at(-1).tests.push(m[1] ? { tag: m[1] } : m[2] ? { cls: clean(m[2]) } : m[3] ? { id: clean(m[3]) } : m[4] ? { attr: m[4], op: m[5], value: m[6] ?? m[7] ?? m[8] }
      : m[9] === '::' || ['before', 'after', 'placeholder'].includes(m[10]) ? { element: m[10] }
        : { pseudo: m[10], args: arg !== undefined && /^(?:is|where|not|has|any|matches)$/.test(m[10]) ? splitTop(arg).map(parseSelector) : arg })
  }
  // the combinator written before a compound joins it to the one on its left: turned round so each names its right side
  const right = list.map((c, i) => ({ comb: list[i + 1]?.comb ?? null, tests: c.tests }))
  return right.reverse()
}

const classOf = (n) => (n.attrs.class ?? '').split(/\s+/)
const siblings = (n) => n.parent?.children ?? [n]
const OF_ATTR = { disabled: (n) => 'disabled' in n.attrs, checked: (n) => 'checked' in n.attrs, enabled: (n) => !('disabled' in n.attrs), 'read-only': (n) => 'readonly' in n.attrs, required: (n) => 'required' in n.attrs }
const OF_PLACE = {
  root: (n) => n.parent === null,
  'first-child': (n) => siblings(n)[0] === n,
  'last-child': (n) => siblings(n).at(-1) === n,
  'only-child': (n) => siblings(n).length === 1,
  empty: (n) => n.children.length === 0,
}
function test(n, t) {
  if (t.tag) return t.tag === '*' || t.tag.toLowerCase() === n.tag
  if (t.cls) return classOf(n).includes(t.cls)
  if (t.id) return n.attrs.id === t.id
  if (t.element) return false
  if (t.attr) {
    if (!(t.attr in n.attrs)) return false
    const v = n.attrs[t.attr]
    return !t.op || ({ '=': v === t.value, '~=': v.split(/\s+/).includes(t.value), '^=': v.startsWith(t.value), '$=': v.endsWith(t.value), '*=': v.includes(t.value), '|=': v === t.value || v.startsWith(`${t.value}-`) })[t.op]
  }
  if (t.pseudo === 'not') return !t.args.some((s) => matches(n, s))
  if (t.pseudo === 'has') return t.args.some((s) => [...nodes(n)].some((d) => matches(d, s)))
  if (Array.isArray(t.args)) return t.args.some((s) => matches(n, s))
  // a state (:hover, :active, :focus-visible …) is not on; one it does not know is not either
  return (OF_ATTR[t.pseudo] ?? OF_PLACE[t.pseudo])?.(n) ?? false
}
function matches(n, compounds, i = 0) {
  if (!compounds[i].tests.every((t) => test(n, t))) return false
  if (i === compounds.length - 1) return true
  const comb = compounds[i + 1].comb
  if (comb === '>') return !!n.parent && matches(n.parent, compounds, i + 1)
  if (comb === ' ') { for (let p = n.parent; p; p = p.parent) if (matches(p, compounds, i + 1)) return true; return false }
  const before = siblings(n).slice(0, siblings(n).indexOf(n))
  return (comb === '+' ? before.slice(-1) : before).some((s) => matches(s, compounds, i + 1))
}
function weight(compounds) {
  const sum = [0, 0, 0]
  const add = (w) => w.forEach((x, i) => { sum[i] += x })
  for (const { tests } of compounds) for (const t of tests) {
    if (t.id) add([1, 0, 0])
    else if (t.cls || t.attr) add([0, 1, 0])
    else if (t.tag ? t.tag !== '*' : t.element) add([0, 0, 1])
    else if (t.pseudo && Array.isArray(t.args)) { if (t.pseudo !== 'where') add(t.args.map(weight).sort(compare).at(-1) ?? [0, 0, 0]) }
    else if (t.pseudo) add([0, 1, 0])
  }
  return sum
}
const compare = (a, b) => a.map((x, i) => x - b[i]).find((d) => d !== 0) ?? 0

// ---- at-rules ----

const MEDIA = { hover: 'hover', 'any-hover': 'hover', pointer: 'fine', 'any-pointer': 'fine', 'prefers-reduced-motion': 'no-preference', 'prefers-contrast': 'no-preference', 'forced-colors': 'none', 'prefers-color-scheme': 'dark', 'prefers-reduced-transparency': 'no-preference', scripting: 'enabled', 'display-mode': 'browser' }
function mediaFeature(text) {
  const named = /^([\w-]+)\s*:\s*(.+)$/.exec(text)
  if (named) {
    const [, name, value] = named
    if (name in MEDIA) return MEDIA[name] === value
    const size = /^(min|max)-(width|height)$/.exec(name)
    if (size) return size[1] === 'min' ? SCREEN[size[2]] >= px(value) : SCREEN[size[2]] <= px(value)
  }
  const range = /^(width|height)\s*(>=|<=|>|<)\s*(.+)$/.exec(text)
  if (range) { const [a, b] = [SCREEN[range[1]], px(range[3])]; return { '>=': a >= b, '<=': a <= b, '>': a > b, '<': a < b }[range[2]] }
  if (text in MEDIA) return MEDIA[text] !== 'none'
  throw new Error(`a media feature this script does not read: (${text})`)
}
function mediaOn(params) {
  return splitTop(params).some((query) => {
    const no = /^not\s+/.test(query)
    const parts = query.replace(/^(?:not|only)\s+/, '').split(/\s+and\s+/)
    const on = parts.every((p) => (p === 'all' || p === 'screen' ? true : p === 'print' ? false : /^not\s*\(/.test(p) ? !mediaFeature(p.replace(/^not\s*\(|\)$/g, '')) : mediaFeature(p.replace(/^\(|\)$/g, ''))))
    return no ? !on : on
  })
}

// ---- a stylesheet: its declarations with their weight ----

const SIDES = ['top', 'right', 'bottom', 'left']
const CORNERS = ['top-left', 'top-right', 'bottom-right', 'bottom-left']
const spread = (v) => { const [a, b = a, c = a, d = b] = splitTop(v.replace(/\s+/g, ' '), ' '); return [a, b, c, d] }
// a shorthand as the sides it sets
function longhands(prop, value) {
  if (prop === 'padding') return SIDES.map((s, i) => [`padding-${s}`, spread(value)[i]])
  const pad = /^padding-(inline|block)(?:-(start|end))?$/.exec(prop)
  if (pad) {
    const [from, to] = pad[1] === 'inline' ? ['left', 'right'] : ['top', 'bottom']
    const [a, b] = spread(value)
    return pad[2] ? [[`padding-${pad[2] === 'start' ? from : to}`, value]] : [[`padding-${from}`, a], [`padding-${to}`, b]]
  }
  if (prop === 'border-radius') return CORNERS.map((c, i) => [`border-${c}-radius`, spread(value.split('/')[0])[i]])
  if (prop === 'gap') return [['row-gap', spread(value)[0]], ['column-gap', spread(value)[1]]]
  if (prop === 'border' || prop === 'border-width') {
    const words = splitTop(value, ' ')
    const wide = prop === 'border' ? [words.find((w) => /^[\d.]|^calc|^var/.test(w)) ?? '0'] : words
    return SIDES.map((s, i) => [`border-${s}-width`, spread(wide.join(' '))[i]])
  }
  if (prop === 'block-size' || prop === 'min-block-size') return [[prop.replace('block-size', 'height'), value]]
  if (prop === 'inline-size') return [['width', value]]
  return [[prop, value]]
}

export function stylesheet(postcss, css) {
  const rules = []
  const layers = []
  const layerAt = (name) => { let i = layers.indexOf(name); if (i < 0) i = layers.push(name) - 1; return i }
  const walk = (box, layer) => box.each((node) => {
    if (node.type === 'atrule') {
      if (node.name === 'layer') {
        if (!node.nodes) { splitTop(node.params).forEach(layerAt); return }
        const name = [layer, node.params].filter(Boolean).join('.')
        layerAt(name)
        walk(node, name)
      } else if (node.name === 'media') { if (mediaOn(node.params)) walk(node, layer) }
      else if (node.name === 'supports') { if (!/^\(?\(?not|-moz-|-webkit-hyphens/.test(node.params)) walk(node, layer) }
      return
    }
    if (node.type !== 'rule' || /^[\d.]+%|^from$|^to$/.test(node.selector)) return
    const decls = node.nodes.filter((d) => d.type === 'decl').flatMap((d) => longhands(d.prop, d.value).map(([prop, value]) => ({ prop, value, important: !!d.important })))
    for (const text of splitTop(node.selector)) rules.push({ compounds: parseSelector(text), layer, decls, order: rules.length })
  })
  walk(postcss.parse(css), '')
  for (const r of rules) { r.rank = r.layer ? layers.indexOf(r.layer) : layers.length; r.weight = weight(r.compounds) }
  return rules
}

const INHERITED = new Set(['font-size', 'line-height', 'font-weight'])
/** the declarations in force on `node`, custom properties and type inherited; `own` = set on the node itself */
export function styleOf(node, rules, cache = new Map()) {
  if (cache.has(node)) return cache.get(node)
  const from = node.parent ? styleOf(node.parent, rules, cache) : { all: new Map(), own: new Map() }
  const won = new Map()
  const inline = (node.attrs.style ?? '').split(';').map((d) => d.split(/:(.*)/s)).filter(([, v]) => v).flatMap(([k, v]) => longhands(k.trim(), v.trim()).map(([prop, value]) => ({ prop, value, important: false })))
  for (const r of [...rules.filter((x) => matches(node, x.compounds)), { decls: inline, rank: Infinity, weight: [0, 0, 0], order: Infinity }]) {
    for (const d of r.decls) {
      const had = won.get(d.prop)
      const over = !had || (d.important !== had.important ? d.important : ((d.important ? had.rank - r.rank : r.rank - had.rank) || compare(r.weight, had.weight) || r.order - had.order) >= 0)
      if (over) won.set(d.prop, { ...d, rank: r.rank, weight: r.weight, order: r.order })
    }
  }
  const own = new Map([...won].map(([k, d]) => [k, d.value]))
  const all = new Map([...[...from.all].filter(([k]) => (k.startsWith('--') && !k.startsWith('--tw-')) || INHERITED.has(k)), ...own])
  // a variable is worked out where it is set, and its value is what is inherited (Tailwind's own --tw-* are not)
  const vars = new Map(all)
  for (const [k, v] of own) if (k.startsWith('--')) all.set(k, resolve(v, vars) ?? 'initial')
  for (const k of INHERITED) if (all.has(k)) all.set(k, resolve(all.get(k), all) ?? (from.all.get(k) ?? ''))
  const out = { all, own }
  cache.set(node, out)
  return out
}

/** `value` with its variables put in, or null when one has no value */
export function resolve(value, vars, seen = []) {
  let out = value.trim()
  for (let i = 0; i < 200; i++) {
    const at = out.search(/var\(/)
    if (at < 0) return out
    let depth = 0
    let end = at + 3
    for (; end < out.length; end++) { if (out[end] === '(') depth += 1; if (out[end] === ')' && --depth === 0) break }
    const [name, ...rest] = splitTop(out.slice(at + 4, end))
    const own = seen.includes(name) ? undefined : vars.get(name)
    const found = own !== undefined && own.trim() !== 'initial' ? resolve(own, vars, [...seen, name]) : null
    const value2 = found ?? (rest.length > 0 ? resolve(rest.join(', '), vars, seen) : null)
    if (value2 === null) return null
    out = out.slice(0, at) + value2 + out.slice(end + 1)
  }
  throw new Error(`variables without an end: ${value}`)
}

/** a length in px (a bare number as it is); null for auto, none, a percentage and the like */
export function px(value) {
  const words = value.match(/[\d.]+(?:e-?\d+)?[a-z%]*|[a-z-]+\(|infinity|[-+*/(),]|[a-z%]+/gi) ?? []
  let i = 0
  const fail = () => { throw new RangeError('not a length') }
  const atom = () => {
    const w = words[i++]
    if (w === undefined) return fail()
    if (w === '-') return -atom()
    if (w === '+') return atom()
    if (/^infinity$/i.test(w)) return Infinity
    if (w === '(' || w === 'calc(') { const v = sum(); if (words[i++] !== ')') fail(); return v }
    if (/^(?:min|max|clamp)\($/.test(w)) {
      const list = [sum()]
      while (words[i] === ',') { i++; list.push(sum()) }
      if (words[i++] !== ')') fail()
      return w === 'min(' ? Math.min(...list) : w === 'max(' ? Math.max(...list) : Math.max(list[0], Math.min(list[1], list[2]))
    }
    const n = /^([\d.]+(?:e-?\d+)?)(px|rem|vh|vw)?$/i.exec(w) ?? fail()
    return Number(n[1]) * ({ rem: REM, vh: SCREEN.height / 100, vw: SCREEN.width / 100 }[n[2]] ?? 1)
  }
  const product = () => { let v = atom(); while (words[i] === '*' || words[i] === '/') v = words[i++] === '*' ? v * atom() : v / atom(); return v }
  const sum = () => { let v = product(); while (words[i] === '+' || words[i] === '-') v = words[i++] === '+' ? v + product() : v - product(); return v }
  try {
    const v = sum()
    return i === words.length ? v : null
  } catch (e) {
    if (e instanceof RangeError) return null
    throw e
  }
}
export { matches, parseSelector }
