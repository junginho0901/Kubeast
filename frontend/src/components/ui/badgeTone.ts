export type Tone = 'neutral' | 'brand' | 'informative' | 'positive' | 'warning' | 'critical'

export const BADGE_CLASS: Record<Tone, string> = {
  neutral: 'badge-neutral',
  brand: 'badge-brand',
  informative: 'badge-info',
  positive: 'badge-success',
  warning: 'badge-warning',
  critical: 'badge-error',
}

/** The same tones as words alone, for a count beside a label (SummaryBadge) */
export const TONE_TEXT: Record<Tone, string> = {
  neutral: 'text-fg-neutral-muted',
  brand: 'text-fg-brand',
  informative: 'text-fg-informative-contrast',
  positive: 'text-fg-positive-contrast',
  warning: 'text-fg-warning-contrast',
  critical: 'text-fg-critical-contrast',
}

// the default for a status with no kind of its own, read by the words it contains; bad words first ("Unready", "ActiveDeadlineExceeded")
const STATUS_WORDS: [Tone, string[]][] = [
  ['critical', ['notready', 'not ready', 'unready', 'unhealthy', 'unavailable', 'unbound', 'failed', 'failure', 'error', 'exceeded', 'backoff', 'oomkilled', 'errimagepull', 'false', 'lost']],
  ['neutral', ['inactive', 'incomplete']],
  ['warning', ['pending', 'warning', 'terminating', 'unknown', 'suspended']],
  ['positive', ['active', 'running', 'ready', 'bound', 'available', 'true', 'succeeded', 'completed', 'successcriteriamet']],
]

export function statusTone(status: string): Tone {
  const lower = (status || '').toLowerCase()
  if (lower === 'complete') return 'positive'
  return STATUS_WORDS.find(([, words]) => words.some((word) => lower.includes(word)))?.[0] ?? 'informative'
}

// which way a condition points is in its name, not in True or False
const BAD_WHEN_TRUE = /(Failed|Failure|FailureTarget|Pressure|Unavailable|Error|Degraded|Stalled)$|^(ScalingLimited|KernelDeadlock|ReadonlyFilesystem|Conflicted|PartiallyInvalid|NoPodsMatched|ConfigUnsupported|InvalidSpec)$/
const GOOD_WHEN_TRUE = /^(Ready|ContainersReady|PodReadyToStartContainers|PodScheduled|Initialized|Available|Progressing|Complete|SuccessCriteriaMet|Established|NamesAccepted|Accepted|Programmed|ResolvedRefs|AbleToScale|ScalingActive|DisruptionAllowed|SufficientPods|RecommendationProvided|Healthy|Synced)$/
// False is the normal state; True is work under way or worth a look
const NOTICE_WHEN_TRUE = /^(Suspended|DisruptionTarget|Resizing|FileSystemResizePending|ModifyingVolume|PodResizePending|PodResizeInProgress|LowConfidence|FetchingHistory|NamespaceContentRemaining|NamespaceFinalizersRemaining|Paused|Fallback)$/
// Paused, Fallback: github.com/kedacore/keda pkg/fallback/fallback.go, github.com/argoproj/argo-rollouts rollout/sync.go
// idle, not broken, when False: github.com/kedacore/keda pkg/scaling/executor/scale_scaledobjects.go
const IDLE_WHEN_FALSE = /^Active$/

export function conditionTone(type: string, status: string, reason?: string, podPhase?: string): Tone {
  const value = String(status).toLowerCase()
  const bad = BAD_WHEN_TRUE.test(type)
  if (NOTICE_WHEN_TRUE.test(type)) return value === 'false' ? 'neutral' : 'warning'
  if (IDLE_WHEN_FALSE.test(type)) return value === 'true' ? 'positive' : value === 'false' ? 'neutral' : 'warning'
  // a pod that ran to its end has its sandbox gone
  if (value === 'false' && podPhase === 'Succeeded' && type === 'PodReadyToStartContainers') return 'neutral'
  // the documented reasons that make a False no failure: a pod that ran to its end, a budget with no disruption to spare
  if (value === 'false' && reason === 'PodCompleted' && (type === 'Ready' || type === 'ContainersReady')) return 'neutral'
  if (value === 'false' && reason === 'InsufficientPods' && type === 'DisruptionAllowed') return 'warning'
  // a name of unknown direction: True says nothing, False and Unknown still show
  if (!bad && !GOOD_WHEN_TRUE.test(type)) return value === 'false' ? 'critical' : value === 'true' ? 'neutral' : 'warning'
  if (value !== 'true' && value !== 'false') return 'warning'
  // an HPA held at its min or max is at a limit, not broken
  if (type === 'ScalingLimited' && value === 'true') return 'warning'
  return (value === 'true') === bad ? 'critical' : 'positive'
}
