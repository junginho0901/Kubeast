import { FIELD_SIZE } from '@/components/ui/fieldSize'

// Explore's spacing steps are multiples of 4; its fields are the small size (32.4 px).
export const FIELD_MONO = `field ${FIELD_SIZE.small} w-full min-w-0 font-mono`
export const LABEL = 'text-xs font-bold text-fg-neutral'
export const HELP = 'text-xs text-fg-neutral-muted'
export const QUERY_GRID = 'grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-2 max-sm:flex max-sm:flex-col max-sm:items-stretch'
// The builders' rows stand on one frame each, so every field of a second row starts where a column of the first does.
export const LOG_GRID = 'grid grid-cols-[minmax(0,12rem)_minmax(0,5rem)_minmax(0,16rem)_auto_auto] items-end gap-2'
export const TEMPO_GRID = 'grid grid-cols-[minmax(0,12rem)_minmax(0,12rem)_minmax(0,10rem)_minmax(0,10rem)_minmax(0,8rem)_auto_auto] items-end gap-2'
