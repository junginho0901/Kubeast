// The editor's form classes and problem words, apart from its components (fields.tsx), so a component file exports
// components only.

import type { TFunction } from 'i18next'

import type { FieldProblem } from './draft'

export const inputClass = 'h-8 w-full min-w-0 rounded-lg border border-control bg-slate-700 px-2.5 text-xs text-ink placeholder-slate-400 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary-500 aria-invalid:border-red-500 disabled:opacity-60'
export const areaClass = 'w-full min-w-0 rounded-lg border border-control bg-slate-700 px-2.5 py-1.5 font-mono text-xs text-ink placeholder-slate-400 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary-500 aria-invalid:border-red-500'
// a small icon button: a 24 × 24 target
export const iconButtonClass = 'flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 hover:bg-slate-700 hover:text-ink focus-visible:outline-2 focus-visible:outline-primary-400 disabled:opacity-40'

/** The service's limits on tags: how many, and how long each is. */
export const TAGS_MAX = 20
export const TAG_CHARS_MAX = 50

/** Which tag limit a text of commas is over (a warning: a stored dashboard may already be over it and still saves as it is). */
export function tagLimitIssue(text: string): 'tooMany' | 'tooLong' | undefined {
  const tags = text.split(',').map((x) => x.trim()).filter(Boolean)
  if (tags.length > TAGS_MAX) return 'tooMany'
  if (tags.some((x) => [...x].length > TAG_CHARS_MAX)) return 'tooLong'
  return undefined
}

/** The tags of a text of commas. */
export function tagsOf(text: string): string[] {
  return text.split(',').map((x) => x.trim()).filter(Boolean)
}

/** A field problem in words. */
export function problemText(t: TFunction, code: FieldProblem['code'], zone = ''): string {
  switch (code) {
    case 'required': return t('dashboards.edit.problem.required')
    case 'taken': return t('dashboards.edit.problem.taken')
    case 'name': return t('dashboards.edit.problem.name')
    case 'slug': return t('dashboards.edit.problem.slug')
    case 'number': return t('dashboards.edit.problem.number')
    case 'whole': return t('dashboards.edit.problem.whole')
    case 'range': return t('dashboards.edit.problem.range')
    case 'order': return t('dashboards.edit.problem.order')
    case 'json': return t('dashboards.edit.problem.json')
    case 'tooLong': return t('dashboards.edit.problem.tooLong')
    case 'refresh': return t('dashboards.edit.problem.refresh')
    case 'gridWidth': return t('dashboards.edit.problem.gridWidth')
    case 'day': return t('dashboards.edit.problem.day')
    case 'zone': return t('dashboards.edit.problem.zone')
    case 'regexp': return t('dashboards.edit.problem.regexp')
    case 'tooMany': return t('dashboards.edit.problem.tooMany')
    case 'variable': return t('dashboards.edit.problem.variable')
    case 'decimalsMax': return t('dashboards.edit.problem.decimalsMax')
    case 'minMax': return t('dashboards.edit.problem.minMax')
    case 'url': return t('dashboards.edit.problem.url')
    case 'nowDelay': return t('dashboards.edit.problem.nowDelay')
    case 'span': return t('dashboards.edit.problem.span')
    case 'skipped': return t('dashboards.view.problem.skipped', { zone })
  }
}

/** Why a read of names did not come, in words: the limit on reads in its own sentence, any other reason as the store gave it. */
export function readFailedText(t: TFunction, failed: string): string {
  return failed === 'budget' ? t('dashboards.builder.budget') : t('dashboards.builder.readFailed', { reason: failed })
}

/** The problem of one field of a form, in words. */
export function problemOf(t: TFunction, problems: FieldProblem[], field: string): string | undefined {
  const p = problems.find((x) => x.field === field)
  return p ? problemText(t, p.code) : undefined
}
