import { inputClass } from '../edit/formText'

// Explore's control height is one value (32 px) and its spacing steps are multiples of 4.
export const CTL = 'btn-row h-8'
export const CTL_ICON = 'btn-row h-8 w-8 justify-center px-0'
export const CTL_PRIMARY = 'btn btn-primary flex h-[32px] shrink-0 items-center justify-center gap-2 px-3 py-0 text-sm'
export const FIELD_MONO = `${inputClass} font-mono`
export const LABEL = 'text-xs font-bold text-ink'
export const HELP = 'text-xs text-slate-400'
export const QUERY_GRID = 'grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-2 max-sm:flex max-sm:flex-col max-sm:items-stretch'
// The builders' rows stand on one frame each, so every field of a second row starts where a column of the first does.
export const LOG_GRID = 'grid grid-cols-[minmax(0,12rem)_minmax(0,5rem)_minmax(0,16rem)_auto_auto] items-end gap-2'
export const TEMPO_GRID = 'grid grid-cols-[minmax(0,12rem)_minmax(0,12rem)_minmax(0,10rem)_minmax(0,10rem)_minmax(0,8rem)_auto_auto] items-end gap-2'
