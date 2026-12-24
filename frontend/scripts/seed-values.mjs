#!/usr/bin/env node
// The sizes of the console's shared parts against SEED's: each part of src/components/ui is drawn (react-dom/server
// through Vite, no browser), its classes are worked out over index.css, and its height, padding, gap, radius and type are
// held to the same values of its recipe in node_modules/@seed-design/css. Boxes and gaps are SEED's times 0.9 (the
// console's spacing step is a tenth tighter); radius and type are SEED's own. A new release of the package shows its
// changed values here.
//
//   npm run check:seed -- [--all] [--only <text>] [--strict] [--json <out>]     (in frontend)
//
// seed-values-pairs.json says which part, drawn with which props, stands for which recipe, slot and variant.
// seed-values-exempt.json lets a value differ, with why; an entry whose value is no longer drawn fails too.
//   --all     every value read, not only the differing ones
//   --only    pairs whose name holds the text
//   --strict  exit 1 on a difference with no exemption, a stale exemption or a pair that could not be read

import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { matches, nodes, parseHtml, parseSelector, px, resolve, styleOf, stylesheet } from './css-values.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const FRONTEND = join(HERE, '..')
const need = createRequire(join(FRONTEND, 'package.json'))
// what Vite and Tailwind's plugin bring with them
const via = (owner, name) => createRequire(need.resolve(owner))(name)
const SEED = join(FRONTEND, 'node_modules', '@seed-design', 'css')
const PITCH = 0.9
const NEAR = 0.11 // px: 1px borders and rounding of a rem
const read = (path) => readFileSync(path, 'utf8')

function args(argv) {
  const out = { only: '' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--all') out.all = true
    else if (a === '--strict') out.strict = true
    else if (a === '--only') out.only = argv[++i]
    else if (a === '--json') out.json = argv[++i]
    else throw new Error(`unknown argument ${a}`)
  }
  return out
}

// ---- one element's values ----

const num = (style, prop) => { const v = style.own.get(prop); if (v === undefined) return undefined; const r = style.value(v); return r === null ? undefined : px(r) ?? undefined }
const WEIGHT = { normal: 400, bold: 700 }
// font-size, line-height and font-weight as they are in force; the rest as set on the element itself
export function valuesOf(style) {
  const type = (prop) => { const v = style.all.get(prop); return v === undefined ? undefined : prop === 'font-weight' ? WEIGHT[v] ?? Number(v) : px(v) ?? undefined }
  const out = {
    height: num(style, 'height'),
    'min-height': num(style, 'min-height'),
    width: num(style, 'width'),
    'padding-left': num(style, 'padding-left'),
    'padding-right': num(style, 'padding-right'),
    'padding-top': num(style, 'padding-top'),
    'padding-bottom': num(style, 'padding-bottom'),
    gap: num(style, 'column-gap') ?? num(style, 'row-gap'),
    radius: num(style, 'border-top-left-radius'),
    'font-size': type('font-size'),
    'line-height': type('line-height'),
    'font-weight': type('font-weight'),
  }
  // a unitless line-height is a share of the type
  if (out['line-height'] < 4 && out['font-size']) out['line-height'] *= out['font-size']
  return out
}
// the height it is drawn at: its own, or its words with their padding, not under its least
function drawnHeight(v, style) {
  if (v.height !== undefined) return v.height
  const edge = (num(style, 'border-top-width') ?? 0) + (num(style, 'border-bottom-width') ?? 0)
  const words = v['line-height'] === undefined ? undefined : v['line-height'] + (v['padding-top'] ?? 0) + (v['padding-bottom'] ?? 0) + edge
  return words === undefined ? v['min-height'] : Math.max(words, v['min-height'] ?? 0)
}

const SCALED = new Set(['height', 'width', 'padding-left', 'padding-right', 'padding-top', 'padding-bottom', 'gap'])
const round = (x) => (x >= 999 ? 'full' : Math.round(x * 100) / 100)

// ---- SEED: a recipe's class names from its own module, its CSS over base.css ----

const seedRules = new Map()
async function seedStyle({ recipe, slot, props = {}, attrs = {} }, postcss) {
  const file = join(SEED, 'recipes', `${recipe}.mjs`)
  const source = read(file).replace(/^import '\.\/[\w-]+\.css';$/m, '').replace('"./shared.mjs"', JSON.stringify(pathToFileURL(join(SEED, 'recipes', 'shared.mjs')).href))
  const module = await import(`data:text/javascript,${encodeURIComponent(source)}`)
  const recipeOf = Object.values(module).find((v) => typeof v === 'function')
  const made = recipeOf(props)
  const cls = slot ? made[slot] : made
  if (typeof cls !== 'string') throw new Error(`${recipe} has no slot ${slot ?? '(name one of ' + Object.keys(made).join(', ') + ')'}`)
  if (!seedRules.has(recipe)) seedRules.set(recipe, stylesheet(postcss, `${read(join(SEED, 'base.css'))}\n${read(join(SEED, 'recipes', `${recipe}.css`))}`))
  const list = Object.entries({ class: cls, ...attrs }).map(([k, v]) => `${k}="${v}"`).join(' ')
  const root = parseHtml(`<div ${list}></div>`, { 'data-seed-color-mode': 'dark-only' })
  return styleWith(root.children[0], seedRules.get(recipe))
}

function styleWith(node, rules) {
  const style = styleOf(node, rules)
  return { ...style, value: (value) => resolve(value, style.all) }
}

// ---- ours: the parts drawn by Vite's own module loader ----

async function drawer() {
  const { createServer } = await import('vite')
  const server = await createServer({
    root: FRONTEND, configFile: false, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, resolve: { alias: { '@': join(FRONTEND, 'src') } },
    ssr: { noExternal: ['react-dom'] },
    // a window drawn into document.body is drawn in its place, as react-dom/server knows no portal
    plugins: [{ name: 'portal-in-place', enforce: 'pre', resolveId: (id) => (id === 'react-dom' ? '\0react-dom' : null), load: (id) => (id === '\0react-dom' ? 'export const createPortal = (children) => children; export const flushSync = (f) => f()' : null) }],
  })
  // the modules the drawn parts import, so one i18next and one router serve both
  const [{ createElement }, { renderToStaticMarkup }, { MemoryRouter }, { default: i18next }, { initReactI18next }] =
    await Promise.all(['react', 'react-dom/server', 'react-router-dom', 'i18next', 'react-i18next'].map((name) => import(name)))
  await i18next.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: JSON.parse(read(join(FRONTEND, 'src/i18n/locales/en.json'))) } }, showSupportNotice: false })
  const icons = await server.ssrLoadModule('/src/components/ui/icons.tsx')
  const partOf = async (part, file = part) => {
    const Part = (await server.ssrLoadModule(`/src/components/ui/${file}.tsx`))[part]
    if (!Part) throw new Error(`src/components/ui/${file}.tsx has no ${part}`)
    return Part
  }
  // {"$icon": "Search"} in the props is that icon drawn, {"$part": "MenuItem", props} that part, {"$fn": true} a function that does nothing
  const revive = async (v) => {
    if (Array.isArray(v)) return Promise.all(v.map(revive))
    if (!v || typeof v !== 'object') return v
    if ('$icon' in v) return createElement(icons[v.$icon], { className: 'h-4 w-4' })
    if ('$fn' in v) return () => {}
    if ('$part' in v) return createElement(await partOf(v.$part, v.file), await revive(v.props))
    return Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await revive(x)])))
  }
  return {
    async html({ part, file = part, props = {}, html }) {
      if (html !== undefined) return html
      const [Part, drawn] = [await partOf(part, file), await revive(props)]
      // while it draws only: a part drawn into document.body asks for one, and a module read with one there listens to it
      globalThis.document = { body: {} }
      try { return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(Part, drawn))) } finally { delete globalThis.document }
    },
    close: () => server.close(),
  }
}

async function ourRules(postcss, markup) {
  const { compile, optimize } = await import(pathToFileURL(createRequire(need.resolve('@tailwindcss/vite')).resolve('@tailwindcss/node')).href)
  const compiler = await compile(read(join(FRONTEND, 'src/index.css')), { base: join(FRONTEND, 'src'), onDependency() {} })
  const classes = new Set(markup.flatMap((html) => [...html.matchAll(/ class="([^"]*)"/g)].flatMap((m) => m[1].replaceAll('&gt;', '>').replaceAll('&amp;', '&').replaceAll('&#x27;', "'").split(/\s+/))))
  return stylesheet(postcss, optimize(compiler.build([...classes]), { minify: false }).code)
}

// ---- run ----

async function main() {
  const o = args(process.argv.slice(2))
  const postcss = via('vite', 'postcss')
  const pairs = JSON.parse(read(join(HERE, 'seed-values-pairs.json'))).pairs.filter((p) => p.name.includes(o.only))
  const exempt = JSON.parse(read(join(HERE, 'seed-values-exempt.json'))).rules.map((r, i) => {
    if (!r.pair || !r.value || r.ours === undefined || !r.why?.trim()) throw new Error(`exempt rule ${i} needs a pair, a value, ours and a why`)
    return { ...r, used: false }
  })
  const draw = await drawer()
  const rows = []
  const broken = []
  try {
    const drawn = []
    for (const p of pairs) {
      try { drawn.push({ ...p, markup: await draw.html(p.ours) }) } catch (e) { broken.push(`${p.name}: ${e.message.split('\n')[0]}`) }
    }
    const rules = await ourRules(postcss, drawn.map((p) => p.markup))
    for (const p of drawn) {
      try {
        const root = parseHtml(p.markup)
        const at = p.ours.at ? parseSelector(p.ours.at) : null
        const node = at ? [...nodes(root)].find((n) => matches(n, at)) : root.children[0]
        if (!node) throw new Error(`nothing drawn at ${p.ours.at ?? 'the top'}`)
        const style = styleWith(node, rules)
        const seedOwn = await seedStyle(p.seed, postcss)
        const [ours, { 'min-height': least, ...seed }] = [valuesOf(style), valuesOf(seedOwn)]
        if (seed.height === undefined && least > 0) seed.height = drawnHeight({ ...seed, 'min-height': least }, seedOwn)
        for (const [value, theirs] of Object.entries(seed)) {
          if (theirs === undefined || (p.skip ?? []).includes(value)) continue
          // where SEED sets the height, the padding and the line box of the middled words are not seen
          if (seed.height !== undefined && ['padding-top', 'padding-bottom', 'line-height'].includes(value)) continue
          const want = SCALED.has(value) ? theirs * PITCH : theirs
          const have = value === 'height' ? drawnHeight(ours, style) : value === 'width' ? ours.width ?? num(style, 'min-width') : ours[value]
          const same = have !== undefined && (Math.abs(have - want) <= NEAR || (have >= 999 && want >= 999))
          rows.push({ pair: p.name, value, seed: round(theirs), want: round(want), ours: have === undefined ? 'none' : round(have), same })
        }
      } catch (e) { broken.push(`${p.name}: ${e.message.split('\n')[0]}`) }
    }
  } finally { await draw.close() }

  for (const r of rows.filter((x) => !x.same)) {
    const e = exempt.find((x) => x.pair === r.pair && x.value === r.value && x.ours === r.ours)
    if (e) { e.used = true; r.why = e.why }
  }
  const differ = rows.filter((r) => !r.same && !r.why)
  const stale = exempt.filter((e) => !e.used && e.pair.includes(o.only))
  const version = JSON.parse(read(join(SEED, 'package.json'))).version
  console.log(`# part values against @seed-design/css ${version}: ${pairs.length} pairs, ${rows.length} values, ${rows.filter((r) => r.same).length} the same, ${rows.filter((r) => r.why).length} exempt, ${differ.length} differ\n`)
  const shown = o.all ? rows : differ
  if (shown.length > 0) {
    console.log('| part | value | SEED | wanted | ours | |\n|---|---|---|---|---|---|')
    for (const r of shown) console.log(`| ${r.pair} | ${r.value} | ${r.seed} | ${r.want} | ${r.ours} | ${r.same ? 'ok' : r.why ? `exempt: ${r.why}` : 'DIFFERS'} |`)
  }
  if (stale.length > 0) console.log(`\n## exemptions whose value is not drawn\n\n${stale.map((e) => `- ${e.pair} ${e.value} ${e.ours}`).join('\n')}`)
  if (broken.length > 0) console.log(`\n## pairs not read\n\n${broken.map((b) => `- ${b}`).join('\n')}`)
  if (o.json) writeFileSync(o.json, JSON.stringify({ version, rows, stale, broken }, null, 1))
  if (o.strict && (differ.length > 0 || stale.length > 0 || broken.length > 0 || rows.length === 0)) process.exit(1)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
