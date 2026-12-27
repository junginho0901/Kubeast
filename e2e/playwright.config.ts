import { defineConfig, devices } from '@playwright/test'

// Opt-in action suite (e2e/actions): E2E_ACTIONS=1 adds the seed + actions projects. Playwright runs every
// project by default, so the gate keeps `npx playwright test` unchanged; run it with --project=actions.
const ACTIONS = process.env.E2E_ACTIONS === '1'
// Site recordings (e2e/demo, scripts/site-media.sh): E2E_DEMO=1 adds the demo project.
const DEMO = process.env.E2E_DEMO === '1'
// Safety nets (e2e/guard): E2E_GUARD=1 adds the guard project.
const GUARD = process.env.E2E_GUARD === '1'
// tests/rollout-in-use.spec.ts restarts the install's services: E2E_ROLLOUT=1 adds the rollout project, chromium leaves it out.
const ROLLOUT = process.env.E2E_ROLLOUT === '1'
const ROLLOUT_SPEC = /rollout-in-use\.spec\.ts$/
// The floating chat's layers on every screen in refused, failed, not served and empty states: E2E_AI_LAYERS=1 adds the
// ai-layers project (tests/ai-layers-every-screen.spec.ts, which the chromium project leaves out).
const AI_LAYERS = process.env.E2E_AI_LAYERS === '1'
const AI_LAYERS_SPEC = /ai-layers-every-screen\.spec\.ts$/
// Fault tests (e2e/fault, v0.7.8 step 4 §5): E2E_FAULT=1 adds the fault project. They kill pods and stop Redis or
// PostgreSQL on the dev install, so they never run by default.
const FAULT = process.env.E2E_FAULT === '1'
// When the run started, for tests/refusals.teardown.ts: set once in the runner, which the workers inherit. An
// E2E_RUN_STARTED exported in the shell from an earlier run is reused.
process.env.E2E_RUN_STARTED ||= new Date().toISOString()

// A run on a cluster of its own (tests/kind-names.ts) must say where that install answers: the default address is the dev one's.
if ((process.env.E2E_KIND_CLUSTER || 'kubeast') !== 'kubeast' && !process.env.E2E_BASE_URL) {
  throw new Error('E2E_KIND_CLUSTER names another cluster than kubeast: set E2E_BASE_URL to its address')
}

// E2E config — runs against the kind cluster's gateway (port 8000).
// Snapshots are committed-equivalent baselines that the refactor PRs
// must not change. The baseline pass is captured on `main`; subsequent
// runs on a feature branch must match pixel-for-pixel (within
// maxDiffPixels tolerance for sub-pixel font rendering / animation
// frames that survived the wait).
export default defineConfig({
  testDir: './tests',
  fullyParallel: false, // single-cluster; serialize to keep K8s state stable
  retries: 0,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  outputDir: 'test-results',

  expect: {
    // Animation / 1px sub-pixel rounding is the main diff source.
    // 100 pixel tolerance is empirically below "any meaningful UI change".
    toHaveScreenshot: {
      maxDiffPixels: 100,
      // Animations are explicitly disabled per-test via `animations: 'disabled'`.
      threshold: 0.2,
    },
  },

  use: {
    baseURL: process.env.E2E_BASE_URL || 'http://localhost:30080',
    trace: 'retain-on-failure',
    // No video: it records every test (ffmpeg per test) and keeps only failures; the trace covers those.
    video: 'off',
    screenshot: 'only-on-failure',
    // Avoid running into self-signed cert errors on kind.
    ignoreHTTPSErrors: true,
  },

  projects: [
    {
      name: 'setup',
      testMatch: /auth\.setup\.ts/,
      // after every project that depends on setup, also when one failed
      teardown: 'refusals',
    },
    {
      name: 'refusals',
      testMatch: /refusals\.teardown\.ts/,
      timeout: 300_000, // one kubectl logs read may take up to 120 s, past the 30 s default
    },
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        storageState: '.auth/user.json',
        // Copy 버튼 검증 (ai-chat.spec) 을 위해 clipboard 접근 허용
        permissions: ['clipboard-read', 'clipboard-write'],
      },
      dependencies: ['setup'],
      testIgnore: [/auth\.setup\.ts/, ROLLOUT_SPEC, AI_LAYERS_SPEC],
    },
    ...(ROLLOUT
      ? [
          {
            name: 'rollout',
            testMatch: ROLLOUT_SPEC,
            use: {
              ...devices['Desktop Chrome'],
              viewport: { width: 1440, height: 900 },
              locale: 'en-US',
              storageState: '.auth/user.json',
            },
            dependencies: ['setup'],
          },
        ]
      : []),
    ...(AI_LAYERS
      ? [
          {
            name: 'ai-layers',
            testMatch: AI_LAYERS_SPEC,
            use: {
              ...devices['Desktop Chrome'],
              // a missing element fails its step instead of the whole test timeout (Playwright Test defaults both to 0)
              actionTimeout: 15_000,
              navigationTimeout: 30_000,
              viewport: { width: 1440, height: 900 },
              locale: 'en-US', // the spec reads the screen's notices by the English catalog
              storageState: '.auth/user.json',
            },
            dependencies: ['setup'],
          },
        ]
      : []),
    ...(ACTIONS
      ? [
          {
            name: 'actions-seed',
            testDir: './actions',
            testMatch: /seed\.setup\.ts/,
          },
          {
            name: 'actions',
            testDir: './actions',
            testIgnore: /seed\.setup\.ts/,
            timeout: 120_000, // drivers poll the cluster for up to 20 s and a drain waits 8 s
            use: {
              ...devices['Desktop Chrome'],
              // Playwright Test defaults both to 0 (unbounded); the drivers expect a missing element or a
              // page that never goes network-idle to fail fast, not to eat the whole test timeout.
              actionTimeout: 15_000,
              navigationTimeout: 30_000,
              viewport: { width: 1440, height: 900 },
              locale: 'en-US',
              storageState: '.auth/user.json',
              permissions: ['clipboard-read', 'clipboard-write'], // Monaco edits paste through the clipboard
            },
            dependencies: ['setup', 'actions-seed'],
          },
        ]
      : []),
    ...(DEMO
      ? [
          {
            name: 'demo',
            testDir: './demo',
            testMatch: /\.demo\.ts$/,
            timeout: 300_000,
            use: {
              ...devices['Desktop Chrome'],
              viewport: { width: 1440, height: 900 },
              locale: 'en-US',
              storageState: '.auth/user.json',
              video: { mode: 'on' as const, size: { width: 1440, height: 900 } },
            },
            dependencies: ['setup'],
          },
        ]
      : []),
    ...(GUARD
      ? [
          {
            name: 'guard',
            testDir: './guard',
            // E2E_A11Y=1 runs the accessibility net alone; the comparisons need the old build beside the install (scripts/before-stack.sh); the other nets count what the namespace holds;
            // E2E_A11Y_VIEWS=1 runs the three accessibility views (guard/a11y-views.ts), the tree against the old build with E2E_BEFORE_URL
            testMatch: process.env.E2E_A11Y === '1'
              ? /a11y\.spec\.ts$/
              : process.env.E2E_A11Y_VIEWS
                ? /(aria-tree|reduced-motion|forced-colors)\.spec\.ts$/
                : process.env.E2E_BEFORE_URL
                  ? (process.env.E2E_SCREEN_DIFF ? /screen-diff\.spec\.ts$/ : /response-diff\.spec\.ts$/)
                  : /(permission-matrix|response-compare|screen-compare)\.spec\.ts$/,
            use: {
              ...devices['Desktop Chrome'],
              // a missing element fails its step instead of the whole test timeout (Playwright Test defaults both to 0)
              actionTimeout: 15_000,
              navigationTimeout: 30_000,
              viewport: { width: 1440, height: 900 },
              locale: 'en-US',
              storageState: '.auth/user.json',
            },
            dependencies: ['setup'],
          },
        ]
      : []),
    ...(FAULT
      ? [
          {
            name: 'fault',
            testDir: './fault',
            testMatch: /\.spec\.ts$/,
            use: {
              ...devices['Desktop Chrome'],
              // A trace would hold the admin password, tokens and the kind clusters' kubeconfigs the requests carry,
              // and a run's artifacts are kept as a record: the attachments say what happened instead.
              trace: 'off' as const,
              actionTimeout: 15_000,
              navigationTimeout: 30_000,
              viewport: { width: 1440, height: 900 },
              locale: 'en-US',
              storageState: '.auth/user.json',
            },
            dependencies: ['setup'],
          },
        ]
      : []),
  ],
})
