import { test } from '@playwright/test'

// A spec that needs a kit the run script turns on (Cilium, an OIDC provider, a private CA ...) is told whether the kit is on
// from outside the product: the run script sets the kit's flag to 1. The product's own answer (features, config) is what
// the spec checks, so it cannot also be what decides to skip: with the flag at 1 an answer that says the feature is off fails.
// Without the flag the spec skips with the reason, as the kit is not on in this run.
// E2E_AI_MODEL=1 is the same kind of flag for a spec that waits for a real model answer: without it that test skips with
// "needs a real model answer (E2E_AI_MODEL=1)"; there is no product answer to compare it with, so it never fails for want of one.

export const kitOn = (flag: string): boolean => process.env[flag] === '1'

/** Call inside a test, beforeAll or beforeEach. `off` is the reason the product gives for the feature not answering, or '' when it does. */
export function skipUnlessKit(flag: string, off: string): void {
  if (!off) return
  if (kitOn(flag)) throw new Error(`${flag}=1 but ${off}`)
  test.skip(true, `${off} (${flag} is not 1)`)
}

/**
 * For a part of a test whose precondition is not on this install. `off` is why it is not, or '' when it is: the part runs (false).
 * With the flag at 1 an `off` fails the test; otherwise the part is left out with the reason on the report (true), as a part
 * cannot be a Playwright skip. `alsoOn` lets a second signal from outside the product (a run setting, named by `alsoOnName`) count as the flag.
 */
export function leaveOutUnlessKit(flag: string, off: string, alsoOn = false, alsoOnName = 'a run setting'): boolean {
  if (!off) return false
  if (kitOn(flag) || alsoOn) throw new Error(`${kitOn(flag) ? `${flag}=1` : alsoOnName} but ${off}`)
  test.info().annotations.push({ type: 'skip', description: `${off} (${flag} is not 1)` })
  return true
}
