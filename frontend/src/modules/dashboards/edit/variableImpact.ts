import type { Dashboard, Variable } from '../model'
import { ROW_SELECT_KEY } from '../panels/dataLinks'

/** What a variable's name is read in: the dashboard's panels, layout and links, its annotations and its variables. */
export type DocParts = Pick<Dashboard['spec'], 'panels' | 'layout' | 'links' | 'annotations'> & { variables: Variable[] }

// How a use is treated by a rename: tick = rewritten when ticked, required = rewritten always (the service refuses a
// save that names a variable no longer there), library = a library panel's text, which is changed in the library.
export type UseMode = 'tick' | 'required' | 'library'

// One place that reads the variable's name. `key` and `params` word it (dashboards.edit.variables.impact.where.<key>),
// `id` names it for the ticks, `rewrite` writes the new name into a copy of the document.
export interface Use {
  id: string
  key: string
  params: Record<string, string>
  mode: UseMode
  rewrite: (d: DocParts, from: string, to: string) => void
}

function pattern(name: string): RegExp {
  return new RegExp(`(\\$\\{?|\\[\\[)${name}(?![A-Za-z0-9_])`, 'g')
}

function reads(text: unknown, name: string): boolean {
  return typeof text === 'string' && new RegExp(pattern(name).source).test(text)
}

function renamed(text: string, from: string, to: string): string {
  return text.replace(pattern(from), (_m, open: string) => `${open}${to}`)
}

const titleOf = (key: string, d: { panels: DocParts['panels'] }) => d.panels[key]?.title || key

/** Every place that reads the variable `name`, panels in key order, then the rows, the links and the other variables. */
export function variableUses(name: string, parts: DocParts, self?: { row: number; index: number }): Use[] {
  const out: Use[] = []
  const { panels, layout, links, variables, annotations } = parts
  for (const key of Object.keys(panels).sort()) {
    const p = panels[key]
    const panel = titleOf(key, parts)
    const content = p.kind === 'text' ? p.options?.content : undefined
    const own: Use[] = []
    ;(p.queries ?? []).forEach((q, index) => {
      const ref = q.refId
      if (reads(q.expr, name)) own.push({ id: `q:${key}:${index}:expr`, key: 'query.expr', params: { panel, ref }, mode: 'tick', rewrite: (d, f, t) => { const x = d.panels[key].queries?.[index]; if (x?.expr) x.expr = renamed(x.expr, f, t) } })
      if (reads(q.legend, name)) own.push({ id: `q:${key}:${index}:legend`, key: 'query.legend', params: { panel, ref }, mode: 'tick', rewrite: (d, f, t) => { const x = d.panels[key].queries?.[index]; if (x?.legend) x.legend = renamed(x.legend, f, t) } })
    })
    if (reads(p.title, name)) own.push({ id: `t:${key}`, key: 'title', params: { panel }, mode: 'tick', rewrite: (d, f, t) => { const x = d.panels[key]; if (x.title) x.title = renamed(x.title, f, t) } })
    if (reads(p.description, name)) own.push({ id: `d:${key}`, key: 'description', params: { panel }, mode: 'tick', rewrite: (d, f, t) => { const x = d.panels[key]; if (x.description) x.description = renamed(x.description, f, t) } })
    if (reads(content, name)) own.push({ id: `c:${key}`, key: 'content', params: { panel }, mode: 'tick', rewrite: (d, f, t) => { const o = d.panels[key].options; if (o && typeof o.content === 'string') o.content = renamed(o.content, f, t) } })
    // the panel's data links, in the field defaults and in the overrides' `links`
    const linkSets: Array<{ id: string; list: (d: DocParts) => Array<{ title?: string; url?: string }> | undefined; at: Array<{ title?: string; url?: string }> | undefined }> = [
      { id: 'f', list: (d) => d.panels[key].fieldDefaults?.links, at: p.fieldDefaults?.links },
      ...(p.overrides ?? []).map((o, k) => ({ id: `o${k}`, list: (d: DocParts) => d.panels[key].overrides?.[k]?.set.links as Array<{ title?: string; url?: string }> | undefined, at: o.set.links as Array<{ title?: string; url?: string }> | undefined })),
    ]
    for (const set of linkSets) {
      ;(Array.isArray(set.at) ? set.at : []).forEach((l, i) => {
        for (const field of ['title', 'url'] as const) {
          if (reads(l?.[field], name)) own.push({ id: `pl:${key}:${set.id}:${i}:${field}`, key: `panelLink.${field}`, params: { panel, link: l.title || l.url || String(i + 1) }, mode: 'tick', rewrite: (d, f, t) => { const x = set.list(d)?.[i]; if (x?.[field]) x[field] = renamed(x[field] as string, f, t) } })
        }
      })
    }
    // the variable a click on a row, slice or bar sets: a name that is no variable any more would end the click silently
    if ((p.ext?.[ROW_SELECT_KEY] as { variable?: unknown } | undefined)?.variable === name) own.push({ id: `rs:${key}:select`, key: 'rowSelect', params: { panel }, mode: 'tick', rewrite: (d, _f, t) => { const x = d.panels[key]; x.ext = { ...x.ext, [ROW_SELECT_KEY]: { ...(x.ext?.[ROW_SELECT_KEY] as object), variable: t } } } })
    if (p.libraryPanel) {
      // a linked panel's queries, title and text are the library panel's: a save sends the link only, so they are not rewritten here
      if (own.length > 0) out.push({ id: `lib:${key}`, key: 'library', params: { panel }, mode: 'library', rewrite: () => {} })
    } else {
      out.push(...own)
    }
    if (p.repeat?.variable === name) out.push({ id: `r:${key}`, key: 'repeat', params: { panel }, mode: 'required', rewrite: (d, _f, t) => { const x = d.panels[key]; if (x.repeat) x.repeat = { ...x.repeat, variable: t } } })
    ;(p.show?.conditions ?? []).forEach((c, j) => {
      if (c.variable === name) out.push({ id: `s:${key}:${j}`, key: 'show', params: { panel }, mode: 'required', rewrite: (d, _f, t) => { const x = d.panels[key].show?.conditions[j]; if (x) x.variable = t } })
    })
  }
  ;(layout.rows ?? []).forEach((row, i) => {
    const label = row.title || String(i + 1)
    if (reads(row.title, name)) out.push({ id: `rt:${i}`, key: 'rowTitle', params: { row: label }, mode: 'tick', rewrite: (d, f, t) => { const x = d.layout.rows?.[i]; if (x?.title) x.title = renamed(x.title, f, t) } })
    if (row.repeat === name) out.push({ id: `rr:${i}`, key: 'rowRepeat', params: { row: label }, mode: 'required', rewrite: (d, _f, t) => { const x = d.layout.rows?.[i]; if (x) x.repeat = t } })
    ;(row.show?.conditions ?? []).forEach((c, j) => {
      if (c.variable === name) out.push({ id: `rs:${i}:${j}`, key: 'rowShow', params: { row: label }, mode: 'required', rewrite: (d, _f, t) => { const x = d.layout.rows?.[i]?.show?.conditions[j]; if (x) x.variable = t } })
    })
    ;(row.variables ?? []).forEach((v, j) => {
      if (self && self.row === i && self.index === j) return
      for (const field of ['expr', 'regex', 'allValue'] as const) {
        const text = field === 'expr' ? v.query?.expr : v[field]
        if (reads(text, name)) out.push({ id: `sv:${i}:${j}:${field}`, key: `sectionVariable.${field}`, params: { row: label, name: v.name }, mode: 'tick', rewrite: (d, f, t) => setVariableText(d.layout.rows?.[i]?.variables?.[j], field, f, t) })
      }
    })
  })
  ;(annotations ?? []).forEach((a, i) => {
    const target = a.ext?.target as { expr?: unknown } | undefined
    if (reads(a.expr, name) || reads(target?.expr, name)) out.push({ id: `an:${i}`, key: 'annotation', params: { name: a.name }, mode: 'tick', rewrite: (d, f, t) => {
      const x = d.annotations?.[i]
      if (!x) return
      if (x.expr) x.expr = renamed(x.expr, f, t)
      const own = x.ext?.target as { expr?: unknown } | undefined
      if (typeof own?.expr === 'string') x.ext = { ...x.ext, target: { ...own, expr: renamed(own.expr, f, t) } }
    } })
  })
  ;(links ?? []).forEach((l, i) => {
    const label = l.title || l.url
    if (reads(l.title, name)) out.push({ id: `l:${i}:title`, key: 'link.title', params: { link: label }, mode: 'tick', rewrite: (d, f, t) => { const x = d.links?.[i]; if (x?.title) x.title = renamed(x.title, f, t) } })
    if (reads(l.url, name)) out.push({ id: `l:${i}:url`, key: 'link.url', params: { link: label }, mode: 'tick', rewrite: (d, f, t) => { const x = d.links?.[i]; if (x) x.url = renamed(x.url, f, t) } })
  })
  for (const v of variables) {
    if (v.name === name && !self) continue
    // a linked variable's definition is the library variable's: a save sends the link only, so it is not rewritten here
    if (v.libraryVariable) {
      if ([v.query?.expr, v.regex, v.allValue].some((text) => reads(text, name))) out.push({ id: `v:${v.name}:library`, key: 'variable.library', params: { name: v.name }, mode: 'library', rewrite: () => {} })
      continue
    }
    for (const field of ['expr', 'regex', 'allValue'] as const) {
      const text = field === 'expr' ? v.query?.expr : v[field]
      if (reads(text, name)) out.push({ id: `v:${v.name}:${field}`, key: `variable.${field}`, params: { name: v.name }, mode: 'tick', rewrite: (d, f, t) => setVariableText(d.variables.find((x) => x.name === v.name), field, f, t) })
    }
  }
  return out
}

function setVariableText(v: Variable | undefined, field: 'expr' | 'regex' | 'allValue', from: string, to: string) {
  if (!v) return
  if (field === 'expr') {
    if (v.query?.expr) v.query.expr = renamed(v.query.expr, from, to)
  } else if (v[field]) {
    v[field] = renamed(v[field] as string, from, to)
  }
}

/** "__" starts the built-in variables' names (__from, __interval): a variable of the dashboard's own may not be given one, but a stored one keeps the name it has. */
export function reservedVariableName(name: string, original?: string): boolean {
  return name.startsWith('__') && name !== original
}

/** The layout with the variables of row `row` replaced (a row variable's rename is written into the layout before its uses are rewritten). */
export function withRowVariables(layout: DocParts['layout'], row: number, variables: Variable[]): DocParts['layout'] {
  return { ...layout, rows: (layout.rows ?? []).map((r, i) => (i === row ? { ...r, variables } : r)) }
}

/**
 * The document parts with `from` written as `to` in the ticked uses and in every required one, on a copy: the input is
 * not changed and what is not rewritten stays as it was. A library use is never rewritten.
 */
export function renameUses(uses: Use[], chosen: ReadonlySet<string>, from: string, to: string, parts: DocParts): DocParts {
  const copy = JSON.parse(JSON.stringify(parts)) as DocParts
  for (const u of uses) {
    if (u.mode === 'library') continue
    if (u.mode === 'tick' && !chosen.has(u.id)) continue
    u.rewrite(copy, from, to)
  }
  return copy
}
