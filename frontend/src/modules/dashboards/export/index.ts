// The one door to the picture export: the menu (W-70) calls `exportPicture`, which loads the drawing code only when a
// picture is asked for, so the first screen carries none of it. It reads nothing from the server.

import { saveBlob } from '@/hooks/useDownload'
import { imageName } from './name'

export type PictureFormat = 'png' | 'pdf'

/** Saves the element as a PNG or PDF named from `title`. Resolves false when the element has no size to draw. */
export async function exportPicture(el: HTMLElement, format: PictureFormat, title: string): Promise<boolean> {
  const blob = format === 'png' ? await (await import('./png')).pngOfElement(el) : await (await import('./pdf')).pdfOfElement(el, title)
  if (!blob) return false
  saveBlob(blob, imageName(title, format, new Date()))
  return true
}
