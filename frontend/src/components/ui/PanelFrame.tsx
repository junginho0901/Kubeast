import type { HTMLAttributes, Ref } from 'react'

// The box of a panel whose screen runs its own focus, keys and closing (the detail drawer, the floating chat, the
// lines shown when either could not be drawn, the Dock). A window or side panel that needs those from here is Dialog or
// SidePanel.
const PLACE = {
  // the Dock's panel and its Taskbar, placed by the Dock
  dock: 'dock-frame',
  // against the right edge, the height of the page
  side: 'fixed inset-y-0 right-0 w-full max-w-[740px] side-panel rounded-l-2xl',
  // over the page in its corner, the page behind stays usable
  float: 'fixed bottom-[calc(var(--spacing)*6+var(--app-dock-h,0px))] right-[calc(var(--spacing)*6+var(--app-split-w,0px))] z-1300 w-[min(92vw,440px)] dialog',
} as const

interface PanelFrameProps extends HTMLAttributes<HTMLDivElement> {
  place: keyof typeof PLACE
  ref?: Ref<HTMLDivElement>
}

export default function PanelFrame({ place, className = '', children, ...rest }: PanelFrameProps) {
  return (
    <div {...rest} data-panel={place} className={`${PLACE[place]} ${className}`}>
      {children}
    </div>
  )
}
