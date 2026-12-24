// The file name of a picture export.

/** A file name from a title: letters, digits and dashes, with the extension. */
export function imageName(title: string, ext: 'png' | 'pdf', at: Date): string {
  const slug = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
  const stamp = at.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
  return `${slug || 'dashboard'}-${stamp}.${ext}`
}
