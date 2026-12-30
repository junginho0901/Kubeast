// Shared axios client + cross-cutting helpers used by every domain
// sub-file (auth, cluster, workloads, ...). Extracted from the
// original services/api.ts so each domain can import a single
// `client` rather than duplicating the axios setup.

import { isClusterGone } from '@/utils/clusterGone'
import { CLUSTER_CREDENTIALS_REFUSED } from '@/utils/clusterRefused'
import { onlineManager } from '@tanstack/react-query'
import axios from 'axios'
import i18n from 'i18next'
import { CSRF_HEADER, handleUnauthorized } from '../auth'
import { getCurrentClusterID } from '../clusterRef'

// Authentication is the HttpOnly session cookie (sent by the browser on every
// same-origin call); the CSRF header goes on every request, see services/auth.
export const client = axios.create({
  baseURL: '/api/v1',
  headers: {
    'Content-Type': 'application/json',
    ...CSRF_HEADER,
  },
  timeout: 10000, // 10초 타임아웃 (백엔드 재시도 시간 고려)
})

// auth-service waits for k8s-service's probe of a cluster for up to 15 s (a 10 s probe and 5 s more) on every call that
// dials the cluster (the tests, Register, Edit, the first setup): they wait past that, where the 10 s default ended an EKS
// kubeconfig's call (its token is made by a command first) before the answer and the dialog fell to its failure branch.
export const CLUSTER_PROBE_TIMEOUT_MS = 20_000

// The addresses of one object's describe, YAML or JSON, by their whole shape: a last segment that a person named (a CRD's
// plural `json`, in the address of that kind's list) is no window read.
const WINDOW_READ_SHAPES = [
  /^\/cluster\/(namespaces\/[^/]+\/)?[^/]+\/[^/]+\/(describe|yaml|json)$/,
  /^\/cluster\/namespaces\/[^/]+\/(describe|yaml|json)$/,
  /^\/cluster\/resources\/(describe|yaml|json)$/,
  /^\/cluster\/custom-resources\/([^/]+\/){5}describe$/,
]
export const isWindowReadUrl = (url: string): boolean => WINDOW_READ_SHAPES.some((shape) => shape.test(url))

client.interceptors.request.use((config) => {
  config.headers = config.headers ?? {}
  // Inject the selected cluster (step 09). An explicit cluster on the call wins;
  // an empty selection omits it so the server uses its default cluster.
  const cid = getCurrentClusterID()
  const params = (config.params ?? {}) as Record<string, unknown>
  config.sentUnder = { cluster: cid, namesCluster: params.cluster !== undefined }
  config.sentOffline = !onlineManager.isOnline()
  // A cluster read of one object's describe, YAML or JSON is its window's read whichever file makes the call.
  if (config.ownsRefusal === undefined && config.listStatus === undefined && String(config.method || 'get').toLowerCase() === 'get' &&
      isWindowReadUrl(String(config.url || ''))) {
    config.ownsRefusal = OF_WINDOW.ownsRefusal
    config.listStatus = OF_WINDOW.listStatus
  }
  if (cid && params.cluster === undefined) {
    config.params = { ...params, cluster: cid }
  }
  return config
})

declare module 'axios' {
  interface AxiosRequestConfig {
    // false on a read beside a screen's list (the GPU metrics next to the GPU lists, a drawer's Prometheus sums): its
    // answer, failure or refusal is not the list's, so it does not go into the list status or forbidden state of its API segment
    listStatus?: false
    // true on a read whose window says its own refusal (Admin → Clusters → Check): its 403 is not sent to the banner
    // that tells the page it may not read this kind on the selected cluster
    ownsRefusal?: true
    // set by the client as the request goes out: the cluster selected then, and whether the call named a cluster of its own
    sentUnder?: { cluster: string; namesCluster: boolean }
    // set by the client as the request goes out: the browser said it was offline then
    sentOffline?: boolean
  }
}

/** For a read of one object (its describe, YAML or JSON, what hangs on it): its refusal and failure are its window's to say, not those of the list of its kind. */
export const OF_WINDOW = { ownsRefusal: true as const, listStatus: false as const }

// The services whose answers are not a cluster's: they take the cluster the client adds and answer the same.
const CLUSTER_FREE_PATHS = ['/auth/', '/clusters', '/sessions', '/ai/', '/system/', '/audit/']

/** The message of the cancel a read of the cluster selected before ends with (axios.isCancel is true for it). */
export const CLUSTER_LEFT = 'another cluster was selected while this read was on its way'

// A read of the selected cluster that answers once another one is selected: the screen has moved on, so its answer,
// failure or refusal reaches nothing — not a Refresh writing the old cluster's rows into the cache, nor a status
// store — as a watch frame of another cluster reaches nothing (watchMultiplexer.dispatch).
const leftBehind = (config: { method?: string; url?: string; sentUnder?: { cluster: string; namesCluster: boolean } } | undefined): boolean => {
  const sent = config?.sentUnder
  if (!sent || sent.namesCluster || sent.cluster === getCurrentClusterID()) return false
  const url = String(config?.url || '')
  return String(config?.method || 'get').toLowerCase() === 'get' && !CLUSTER_FREE_PATHS.some((p) => url.startsWith(p))
}

/** False for a status event of a request sent while another cluster was selected: the stores drop it. */
export const ofSelectedCluster = (detail: { cluster?: string } | null | undefined): boolean =>
  detail?.cluster === undefined || detail.cluster === getCurrentClusterID()

// A cluster read whose outcome is the list status of its segment (services/listStatusStore): every GET under
// /cluster/ but the reads that say `listStatus: false`.
const isListRead = (config: { method?: string; url?: string; listStatus?: false } | undefined): boolean =>
  config?.listStatus !== false && String(config?.method || 'get').toLowerCase() === 'get' && String(config?.url || '').startsWith('/cluster/')

// An address that names a list, not one object: `…/all`, a kind, a namespace's kind, a custom resource, the GPU and
// Pod table reads.
const LIST_ADDRESS = /^\/cluster\/(?:[^/?]+|[^?]+\/all|namespaces\/[^/?]+\/(?!(?:yaml|describe)$)[^/?]+|custom-resources(?:\/[^/?]+){3}|gpu\/dashboard|pods\/page)$/

const dispatchListStatus = (detail: ListStatusDetail) => {
  try {
    window.dispatchEvent(new CustomEvent(LIST_STATUS_EVENT, { detail }))
  } catch { /* non-browser */ }
}

// A registered cluster whose API server refuses what Kubeast holds for it (k8s-service's 502 with this code): the words
// the screens show are put in the person's language here, for every read at once.
const sayInTheirLanguage = (data: any) => {
  if (data?.code === CLUSTER_CREDENTIALS_REFUSED) data.detail = i18n.t('common.clusterCredentialsRefused', { cluster: data.cluster })
}

client.interceptors.response.use(
  (response) => {
    // A browser that says it is offline while requests are answered would keep the reads waiting. Only a request sent
    // since it said so tells: the late answer of one sent before would run the reads into a network that is down.
    if (response.config.sentOffline && !onlineManager.isOnline()) onlineManager.setOnline(true)
    if (leftBehind(response.config)) return Promise.reject(new axios.CanceledError(CLUSTER_LEFT, response.config, response.request))
    // A cluster read that answered: "not installed" when the server says the
    // cluster does not serve the kind, otherwise it clears an earlier failure.
    if (isListRead(response.config)) {
      const url = String(response.config.url)
      const cluster = response.config.sentUnder?.cluster
      const params = response.config.params
      dispatchListStatus(response.headers?.['x-kubeast-not-installed'] ? { url, state: 'notInstalled', cluster, params } : { url, state: 'ok', cluster, params })
    } else if (response.config?.listStatus === false && String(response.config.method || 'get').toLowerCase() === 'get' && String(response.config.url || '').startsWith('/cluster/')) {
      // A read beside a list answers no list's status, but it answers the refusal of its own address.
      const detail: ReadAnsweredDetail = { url: String(response.config.url), cluster: response.config.sentUnder?.cluster, params: response.config.params }
      try {
        window.dispatchEvent(new CustomEvent(READ_ANSWERED_EVENT, { detail }))
      } catch { /* non-browser */ }
    }
    return response
  },
  (error) => {
    const status = error?.response?.status
    const url = String(error?.config?.url || '')
    const cluster: string | undefined = error?.config?.sentUnder?.cluster
    sayInTheirLanguage(error?.response?.data)
    // /auth/me is the session probe: RequireAuth turns its 401 into an in-app
    // redirect to /login, so it must not trigger the page reload below.
    const isAuthRequest =
      url.startsWith('/auth/login') || url.startsWith('/auth/register') || url.startsWith('/auth/me')
    // auth-service ended this sign-in after too many wrong passwords: the same way out as a 401
    const signInEnded = status === 403 && error?.response?.data?.reason === 'sign_in_ended'
    if (signInEnded || (status === 401 && !isAuthRequest)) {
      handleUnauthorized()
    }
    if (leftBehind(error?.config) && !axios.isCancel(error)) {
      return Promise.reject(new axios.CanceledError(CLUSTER_LEFT, error.config, error.request))
    }
    // A 403 on a cluster read means the signed-in user's cluster role does not
    // cover that kind. Pages render an empty list in that case; the banner in
    // Layout listens for this event so the page says "no permission" instead of
    // "nothing here". A read saying `listStatus: false` is named in the banner but refuses no list (`list: false`).
    if (status === 403 && !error?.config?.ownsRefusal && String(error?.config?.method || 'get').toLowerCase() === 'get' && url.startsWith('/cluster/')) {
      const detail: ForbiddenDetail = { url, detail: error?.response?.data?.detail, list: isListRead(error?.config), cluster, params: error?.config?.params }
      try {
        window.dispatchEvent(new CustomEvent(FORBIDDEN_EVENT, { detail }))
      } catch { /* non-browser */ }
    }
    // A cluster read that failed on the server or on the way (5xx, timeout), was
    // turned away by the rate limit (429), named a cluster that is gone (404
    // "cluster not found") or got a 404 at a list's address (any other 404 is an
    // answer about one object): the table
    // says "could not load" instead of "no … found". metrics-server missing is a
    // known state with its own notices, not a failure.
    const listGone = status === 404 && (isClusterGone(error) || LIST_ADDRESS.test(url.split('?')[0]))
    if (isListRead(error?.config) && (status === undefined || status >= 500 || status === 429 || listGone) && !axios.isCancel(error) &&
        // a 404 here is a list's or a gone cluster's (no metrics address is a list's), whatever its words
        (status === 404 || !isMetricsUnavailableResponse(error))) {
      // the server's own reason when it wrote one (a 5xx of k8s-service carries `detail`), not the client's "status code"
      const detail = error?.response?.data?.detail
      dispatchListStatus({ url, state: 'error', code: status, reason: typeof detail === 'string' && detail.trim() ? detail.trim() : undefined, cluster })
    }
    return Promise.reject(error)
  },
)

/** Dispatched on window for every 403 on a GET /cluster/... request (detail: ForbiddenDetail). */
export const FORBIDDEN_EVENT = 'kubeast:forbidden'
/** `list` is false for a read saying `listStatus: false`: its refusal is not the list's. `cluster`: the one selected when the request went out. */
export type ForbiddenDetail = { url: string; detail?: unknown; list: boolean; cluster?: string; params?: Record<string, unknown> }

/** Dispatched on window for every GET /cluster/... outcome other than 403 (a read saying `listStatus: false` aside): ok, not installed, failed (5xx / network / 429 / cluster not found / 404 of a list address). */
export const LIST_STATUS_EVENT = 'kubeast:list-status'
export type ListStatusDetail = { url: string; state: 'ok' | 'notInstalled' | 'error'; code?: number; reason?: string; cluster?: string; params?: Record<string, unknown> }

/** Dispatched for an answered GET /cluster/... read that says `listStatus: false`: it clears the refusal of its own address, nothing else. */
export const READ_ANSWERED_EVENT = 'kubeast:read-answered'
export type ReadAnsweredDetail = { url: string; cluster?: string; params?: Record<string, unknown> }

const METRICS_UNAVAILABLE = 'metrics_unavailable'

/** k8s-service's words for a cluster that serves no metrics.k8s.io (no metrics-server): the API server's 404 for the lists. */
export const isMetricsNotServedText = (text: unknown): boolean =>
  typeof text === 'string' && /could not find the requested resource/i.test(text)

// Internal — used by domain files that want to fall through to a
// "metrics-server unavailable" branch instead of bubbling the error.
// The Nodes and Pods metrics reads answer 404 in those words when the cluster serves no metrics.k8s.io.
export const isMetricsUnavailableResponse = (error: any): boolean => {
  const data = error?.response?.data
  if (error?.response?.status === 404) return isMetricsNotServedText(data?.detail)
  if (error?.response?.status !== 503) return false
  return data?.detail === METRICS_UNAVAILABLE || data?.detail?.code === METRICS_UNAVAILABLE || data?.code === METRICS_UNAVAILABLE
}

/** The request answered 403: the section says "no permission", not that the cluster has nothing. */
export const isForbiddenError = (err: any): boolean => err?.response?.status === 403

/** metrics-server is missing: an answer that says so or the metrics calls' error for it. A 503 alone is a gateway or an unreachable cluster, which pass. */
export const isMetricsUnavailableError = (err: any): boolean =>
  err?.code === METRICS_UNAVAILABLE || isMetricsUnavailableResponse(err)
