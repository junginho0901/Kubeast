import { BarChart3, Compass, ScrollText, Waypoints } from '@/components/ui/icons'

// The icon of Explore and of each signal screen: the sidebar's line and the page's title read this one map.
export const EXPLORE_ICON = Compass
export const SIGNAL_ICONS = { metrics: BarChart3, logs: ScrollText, traces: Waypoints } as const
