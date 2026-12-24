import { useEffect, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ProgressCircle } from './ProgressCircle'

// one live region that stays in the page: a region added together with its words is often not read
let region: HTMLElement | null = null
function liveRegion() {
  if (typeof document === 'undefined' || !document.body?.appendChild) return null
  if (!region || region.isConnected === false) {
    region = document.createElement('div')
    region.setAttribute?.('aria-live', 'polite')
    region.className = 'sr-only'
    document.body.appendChild(region)
  }
  return region
}

/** Says "In progress" while the caller is on screen. The words are not put in the button. */
function useBusySaid() {
  const { t } = useTranslation()
  const said = t('common.inProgress', { defaultValue: 'In progress' })
  useEffect(() => {
    const at = liveRegion()
    if (!at) return
    const timer = setTimeout(() => { at.textContent = said })
    return () => {
      clearTimeout(timer)
      at.textContent = ''
    }
  }, [said])
}

/** The circle beside words that stay on screen: where the icon was, or before words that tell the progress. */
export function BusyBeside({ size, children }: { size: 14 | 16; children: ReactNode }) {
  useBusySaid()
  return <><ProgressCircle size={size} />{children}</>
}

/** A loading control keeps its width: the words stay (and keep naming it) under the circle. */
export function BusyContent({ children }: { children: ReactNode }) {
  useBusySaid()
  return (
    <>
      <span className="btn-content">{children}</span>
      <span className="btn-busy" aria-hidden="true"><ProgressCircle /></span>
    </>
  )
}
