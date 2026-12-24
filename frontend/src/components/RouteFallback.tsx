import { LoadingSection } from '@/components/ui/LoadingSection'

// Shown while a lazily loaded route chunk is fetched.
export default function RouteFallback() {
  return <LoadingSection testId="route-loading" className="min-h-[40vh] justify-center" />
}
