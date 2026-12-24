// The console's shared parts, run by `npm run lint:ui`: a screen draws with src/components/ui and takes its icons from
// components/ui/icons, so it imports no icon or SEED package, writes no raw control or table and names no class of a
// part.
// eslint-ui-exempt.json holds the raw elements that stay, each with why and how many; such an element may take a part's class.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, globalIgnores } from 'eslint/config'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import { reactRefresh } from 'eslint-plugin-react-refresh'

const ROOT = dirname(fileURLToPath(import.meta.url))
const EXEMPT_FILE = 'eslint-ui-exempt.json'

// the raw elements with a part of their own, and the part
export const PARTS = {
  button: 'ActionButton, IconButton, LinkButton, Chip or MenuItem',
  input: 'TextField, SearchInput, Checkbox, Switch, RadioGroup or FilePicker',
  textarea: 'Textarea of TextField',
  select: 'Select',
  dialog: 'Dialog or AlertDialog',
  table: 'Table',
  details: 'Accordion',
}

// The classes of ui-components.css that a part writes. LOOSE ones are plain words too: outside a class attribute they
// count only in a string that otherwise reads as classes.
const STRICT = new RegExp(`^(?:${[
  'btn(?:-[a-z]+)*', 'link-button(?:-critical|-neutral)?', 'floating-button(?:-[a-z]+)?', 'reaction-(?:button|count|positive|critical)',
  'badge-(?:success|warning|error|info|neutral|brand|solid|outline)', 'notification-badge', 'callout-(?:info|positive|warning|critical|magic|title)', 'page-banner(?:-solid)?',
  'chip-(?:small|medium|count|group|remove)', 'tag-(?:group|remove)', 'value-chip', 'choice-card', 'check-label', 'switch-(?:field|label|hint|small)',
  'field-(?:affix|box|input|label)', 'search-(?:field|clear)', 'calendar(?:-[a-z]+)?', 'time-list',
  'menu-(?:item(?:-danger)?|label|divider|float)', 'dialog-(?:header|title|description|body|footer)', 'side-panel(?:-[a-z]+)?', 'popover-panel', 'help-bubble(?:-[a-z]+)?', 'snackbar-(?:action|close|region)',
  'list-(?:row|header|header-bold)', 'section-head', 'page-head', 'divider(?:-subtle|-v)?', 'accordion(?:-[a-z]+)?', 'tabs-(?:count|indicator)', 'seg-(?:content|indicator)', 'sidenav-[a-z-]+',
  'stat-(?:label|value)', 'state-(?:title|error)', 'skeleton-row', 'scroll-fog', 'avatar', 'editor-frame', 'terminal-frame',
].join('|')})$`)
const LOOSE = /^(?:field|chip|seg|tabs|badge|callout|menu|dialog|switch|snackbar|tooltip|hovercard|card|box|stat|state|tile|disclosure|progress|skeleton)$/
const UTILITY = /^!?(?:[\w-]+:)*(?:-?[a-z]+-[\w./%()[\]:,#-]+|flex|grid|block|inline|hidden|relative|absolute|fixed|sticky|truncate|uppercase|italic|underline|border|rounded|shadow|shrink|grow|\[.+\])$/

/** the part classes in a string of code: `asClass` when it stands where only classes stand */
export function partClasses(text, asClass) {
  const words = text.split(/\s+/).filter(Boolean)
  const strict = words.filter((w) => STRICT.test(w))
  const loose = words.filter((w) => LOOSE.test(w))
  if (loose.length === 0 || asClass || strict.length > 0) return [...strict, ...loose]
  return words.length > 1 && words.every((w) => LOOSE.test(w) || UTILITY.test(w)) ? loose : []
}

function readExempt() {
  const byFile = new Map()
  for (const r of JSON.parse(readFileSync(join(ROOT, EXEMPT_FILE), 'utf8')).rules) {
    const at = `${EXEMPT_FILE}: ${r.file} <${r.element}>`
    if (!(r.element in PARTS) || !Number.isInteger(r.count) || r.count < 1) throw new Error(`${at} needs one of ${Object.keys(PARTS).join(', ')} and a count`)
    if (!r.why?.trim()) throw new Error(`${at} needs a why`)
    if (!existsSync(join(ROOT, r.file))) throw new Error(`${at}: no such file`)
    const of = byFile.get(r.file) ?? new Map()
    if (of.has(r.element)) throw new Error(`${at} is there twice`)
    byFile.set(r.file, of.set(r.element, r.count))
  }
  return byFile
}
const exempt = readExempt()
const exemptIn = (context) => exempt.get(relative(ROOT, context.filename).split(sep).join('/')) ?? new Map()

const rawElement = {
  meta: { type: 'problem', schema: [], messages: {
    raw: 'A screen draws no raw <{{name}}>: use {{part}} of components/ui.',
    over: `<{{name}}>: ${EXEMPT_FILE} lets {{count}} of this file stay raw and this is one more; use {{part}} of components/ui.`,
    stale: `${EXEMPT_FILE} lets {{count}} raw <{{name}}> stay in this file and it has {{found}}: lower the count or take the entry out.`,
  } },
  create(context) {
    const allowed = exemptIn(context)
    const found = new Map([...allowed.keys()].map((name) => [name, []]))
    const see = (name, node) => { if (Object.hasOwn(PARTS, name)) found.set(name, [...(found.get(name) ?? []), node]) }
    return {
      JSXOpeningElement(node) { if (node.name.type === 'JSXIdentifier') see(node.name.name, node) },
      CallExpression(node) {
        const { callee, arguments: [first] } = node
        const make = callee.type === 'Identifier' ? callee.name : callee.type === 'MemberExpression' && callee.object.name === 'React' ? callee.property.name : ''
        if (make === 'createElement' && first?.type === 'Literal') see(first.value, node)
      },
      'Program:exit'(program) {
        for (const [name, nodes] of found) {
          const count = allowed.get(name) ?? 0
          const data = { name, count, part: PARTS[name], found: nodes.length }
          for (const node of nodes.slice(count)) context.report({ node, messageId: count ? 'over' : 'raw', data })
          if (nodes.length < count) context.report({ node: program, messageId: 'stale', data })
        }
      },
    }
  },
}

const CLASS_NAME = /class(?:name)?$/i
const NOT_A_CLASS = /^(?:data-|aria-)|^(?:id|key|name|role|title|type|href|to|htmlFor|testId)$/
const partClass = {
  meta: { type: 'problem', schema: [], messages: { part: 'A screen names no class of a shared part ({{names}}): use the part of components/ui.' } },
  create(context) {
    const allowed = exemptIn(context)
    // 'yes' in a class attribute or property, 'no' where a string is a value and not a class (compared, a key, a path)
    const place = (node) => {
      for (let child = node, p = node.parent; p; child = p, p = p.parent) {
        if (/^(?:Import|Export)/.test(p.type) && p.source === child) return 'no'
        if (p.type === 'BinaryExpression' && p.operator !== '+') return 'no'
        if (p.type === 'SwitchCase' && p.test === child) return 'no'
        if (p.type === 'MemberExpression' && p.property === child) return 'no'
        if (p.type === 'TSLiteralType') return 'no'
        if (p.type === 'ConditionalExpression' && p.test === child) return 'no'
        if (p.type === 'Property') return p.key === child ? 'no' : CLASS_NAME.test(p.key.name ?? p.key.value ?? '') ? 'yes' : 'maybe'
        // an element that may stay raw keeps the shared look by its class
        if (p.type === 'JSXAttribute' && allowed.has(p.parent.name.name)) return 'no'
        if (p.type === 'JSXAttribute') return CLASS_NAME.test(p.name.name) ? 'yes' : NOT_A_CLASS.test(p.name.name) ? 'no' : 'maybe'
        if (/Statement$|Declaration$|Function|^JSXElement$|^Program$/.test(p.type)) return 'maybe'
      }
      return 'maybe'
    }
    const read = (node, text) => {
      const at = place(node)
      const names = at === 'no' ? [] : partClasses(text, at === 'yes')
      if (names.length > 0) context.report({ node, messageId: 'part', data: { names: names.join(', ') } })
    }
    return {
      Literal(node) { if (typeof node.value === 'string') read(node, node.value) },
      TemplateElement(node) { read(node.parent, node.value.cooked ?? '') },
    }
  },
}

const iconPackages = ['lucide-react', 'lucide-react/**', '@karrotmarket/**']
const seedReact = { group: ['@seed-design/react', '@seed-design/react/**'], message: 'The parts are our own, shaped after SEED (DESIGN.md "Shared parts").' }
const icons = { group: iconPackages, message: 'Take the icon from components/ui/icons.' }
const seed = { group: ['@seed-design/**'], message: 'SEED is read in components/ui only.' }
const imports = (...patterns) => ({ 'no-restricted-imports': ['error', { patterns }] })

export default defineConfig([
  globalIgnores(['dist']),
  {
    name: 'ui/screens',
    files: ['src/**/*.{ts,tsx,js,jsx,mjs}'],
    ignores: ['src/**/*.test.{ts,tsx}', 'src/testing/**'],
    // the plugins and the parser only so that the other configs' disable comments in a file are known here
    plugins: { ui: { rules: { 'raw-element': rawElement, 'part-class': partClass } }, 'react-hooks': reactHooks, 'react-refresh': reactRefresh.plugin, '@typescript-eslint': tseslint.plugin },
    languageOptions: { parser: tseslint.parser },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: { ...imports(icons, seed), 'ui/raw-element': 'error', 'ui/part-class': 'error' },
  },
  {
    name: 'ui/parts',
    files: ['src/components/ui/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}'],
    rules: { ...imports(icons, seedReact), 'ui/raw-element': 'off', 'ui/part-class': 'off' },
  },
  {
    // the one door to the icon packages: icons.tsx, icon-base.tsx, icon-kinds.ts, icon-glyphs/
    name: 'ui/icons',
    files: ['src/components/ui/icon*.{ts,tsx}', 'src/components/ui/icon*/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}'],
    rules: imports(seedReact),
  },
])
