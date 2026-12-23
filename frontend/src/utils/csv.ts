// CSV text pieces shared by the screens that write a file (a panel's CSV, Advanced Search's). A text cell that starts as
// a spreadsheet formula (= + - @ or a tab) gets a quote in front, so a name, a label or a log line opens as text.

const FORMULA = /^[=+\-@\t\r]/

/** One CSV cell: a number as it is, text quoted when it holds a comma, a semicolon (a spreadsheet's separator in some regions), a quote or a line break, a formula's start defused. */
export function cell(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return ''
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : ''
  const text = FORMULA.test(v) ? `'${v}` : v
  return /[",;\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** A row of cells. */
export const csvLine = (cells: (string | number | null | undefined)[]) => cells.map(cell).join(',')

/** A file name from a title: letters, digits and dashes. */
export function csvName(title: string, fallback = 'panel'): string {
  const slug = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
  return `${slug || fallback}.csv`
}

/** The text as a file the browser saves, with a byte order mark so a spreadsheet reads it as UTF-8. */
export function saveCsv(text: string, file: string): void {
  const url = URL.createObjectURL(new Blob(['﻿', text], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = file
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}
