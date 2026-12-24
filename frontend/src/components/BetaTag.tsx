import { Badge } from '@/components/ui/Badge'

// The small label after a screen name that is still in beta: the sidebar item and
// the page title show the same one.
export function BetaTag({ label, size = 'sm' }: { label: string; size?: 'sm' | 'md' }) {
  const box = size === 'md' ? 'text-xs px-2' : 'text-t1 px-1.5'
  return <Badge className={`${box} py-0.5`}>{label}</Badge>
}
