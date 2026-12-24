import { Check, ChevronRight } from '@/components/ui/icons'
import { Badge } from '@/components/ui/Badge'
import { Dialog } from '@/components/ui/Dialog'
import { ProgressCircle } from '@/components/ui/ProgressCircle'
import { STEPS, type StepPhase } from './types'

interface SetupApplyingOverlayProps {
  currentStep: StepPhase | null
  completedSteps: Set<StepPhase>
  tr: (key: string, fallback: string) => string
}

export default function SetupApplyingOverlay({
  currentStep,
  completedSteps,
  tr,
}: SetupApplyingOverlayProps) {
  return (
    <Dialog centerTitle title={tr('setup.applying.title', 'Applying cluster setup')} onClose={() => {}} dismissible={false} footer={null}>
        <div className="flex items-center justify-center gap-1">
          {STEPS.map((step, idx) => {
            const isDone = completedSteps.has(step.phase)
            const isActive = currentStep === step.phase
            const isPending = !isDone && !isActive

            return (
              <div key={step.phase} className="flex items-center gap-1">
                <Badge
                  tone={isDone ? 'positive' : isActive ? 'informative' : 'neutral'}
                  icon={isDone ? (
                    <Check className="text-fg-positive" />
                  ) : isActive ? (
                    <ProgressCircle size={14} tone="brand" />
                  ) : (
                    <span className="h-2 w-2 rounded-full bg-bg-neutral-weak-pressed" />
                  )}
                >
                  <span className={isPending ? 'text-fg-neutral-muted' : ''}>
                    {tr(step.labelKey, step.fallback)}
                  </span>
                </Badge>

                {idx < STEPS.length - 1 && (
                  <ChevronRight
                    className={`h-3.5 w-3.5 shrink-0 transition-colors duration-500 ${
                      isDone ? 'text-fg-positive/60' : 'text-fg-neutral-subtle'
                    }`}
                  />
                )}
              </div>
            )
          })}
        </div>

        <p className="mt-5 text-center text-xs text-fg-neutral-subtle">
          {tr('setup.applying.desc', 'This may take up to 2 minutes.')}
        </p>
    </Dialog>
  )
}
