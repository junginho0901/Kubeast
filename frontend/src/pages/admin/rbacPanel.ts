import type { ConnectionResult, TargetRbac } from '@/services/api/clusters'

// What the "Prepare the cluster" panel of the Register cluster window and the "RBAC for this cluster" panel of the Edit
// window draw from GET /clusters/target-rbac: the two files, the commands that apply them, and the access entry command of
// an EKS cluster. Nothing here asks the server or touches the page.

export const RBAC_FILE = 'kubeast-rbac.yaml'
export const CREDENTIAL_FILE = 'kubeast-credential.yaml'
export const KUBECONFIG_FILE = 'kubeast-kubeconfig.yaml'

export const NO_CONTEXT = '<context>'

const PLAIN = /^[A-Za-z0-9_.:@/=+,-]+$/

// A value as a shell takes it as one word: left alone when it holds nothing the shell reads, else in single quotes.
export function shellWord(value: string): string {
  if (value !== '' && PLAIN.test(value)) return value
  return `'${value.replace(/'/g, `'\\''`)}'`
}

// The kubeconfig context to name in a command; the placeholder while none is typed.
export function contextWord(context: string): string {
  const c = context.trim()
  return c === '' ? NO_CONTEXT : shellWord(c)
}

export function applyRbacCommand(context: string): string {
  return `kubectl --context ${contextWord(context)} apply -f ${RBAC_FILE}`
}

export function applyCredentialCommand(context: string): string {
  return `kubectl --context ${contextWord(context)} apply -f ${CREDENTIAL_FILE}`
}

// The commands that make a kubeconfig for the pasted-in registration from what the credential file made: the server
// address and CA of the context, and the token the cluster fills into the Secret. The token goes to a file, not to the
// screen, which only its owner can read.
export function credentialCommands(context: string): string {
  const ctx = contextWord(context)
  return [
    'umask 077',
    `SERVER=$(kubectl --context ${ctx} config view --raw --minify -o jsonpath='{.clusters[0].cluster.server}')`,
    `CA=$(kubectl --context ${ctx} config view --raw --minify --flatten -o jsonpath='{.clusters[0].cluster.certificate-authority-data}')`,
    // the token may not be filled in yet, and kubectl then writes its error text to stdout: no file from that
    `if TOKEN=$(kubectl --context ${ctx} -n kube-system get secret kubeast-token -o go-template='{{.data.token|base64decode}}') && [ -n "$TOKEN" ]; then`,
    `printf '%s\\n' 'apiVersion: v1' 'kind: Config' 'current-context: kubeast' 'clusters:' '- name: kubeast' '  cluster:' "    server: $SERVER" "    certificate-authority-data: $CA" 'users:' '- name: kubeast' '  user:' "    token: $TOKEN" 'contexts:' '- name: kubeast' '  context:' '    cluster: kubeast' '    user: kubeast' > ${KUBECONFIG_FILE}`,
    "else echo 'No token was read from the Secret kubeast-token, so no file was written. See any error above, or run these commands again.' >&2; fi",
  ].join('\n')
}

// The access entry an EKS cluster needs next to the RBAC: the cluster name and role the kubeconfig's exec names. Null for
// any other kubeconfig, or when either is missing.
export function eksAccessEntryCommand(result: Pick<ConnectionResult, 'eks_cluster' | 'eks_role_arn'> | null | undefined): string | null {
  const cluster = result?.eks_cluster?.trim()
  const role = result?.eks_role_arn?.trim()
  if (!cluster || !role) return null
  return `aws eks create-access-entry --cluster-name ${shellWord(cluster)} --principal-arn ${shellWord(role)} --kubernetes-groups kubeast:impersonator`
}

export const UNAVAILABLE_FALLBACK = 'The chart did not give this window the RBAC text.'

export type PanelView =
  | { kind: 'unavailable'; reason: string }
  | { kind: 'ready'; rbac: string; credential: string; chartVersion: string }

// available false (Docker Compose: no chart) is the reason the server gives; an answer that claims available but holds no
// text is unavailable too, never an empty file to download.
export function panelView(answer: TargetRbac | null | undefined): PanelView {
  if (!answer) return { kind: 'unavailable', reason: UNAVAILABLE_FALLBACK }
  if (!answer.available) return { kind: 'unavailable', reason: answer.reason?.trim() || UNAVAILABLE_FALLBACK }
  const rbac = answer.rbac ?? ''
  const credential = answer.credential ?? ''
  if (rbac.trim() === '' || credential.trim() === '') return { kind: 'unavailable', reason: UNAVAILABLE_FALLBACK }
  return { kind: 'ready', rbac, credential, chartVersion: answer.chart_version ?? '' }
}

export type PanelTab = 'rbac' | 'credential'

export interface TabView {
  file: string
  text: string
  // the commands under the text, in the order to run them
  commands: string[]
}

export function tabView(view: Extract<PanelView, { kind: 'ready' }>, tab: PanelTab, context: string): TabView {
  if (tab === 'rbac') return { file: RBAC_FILE, text: view.rbac, commands: [applyRbacCommand(context)] }
  return { file: CREDENTIAL_FILE, text: view.credential, commands: [applyCredentialCommand(context), credentialCommands(context)] }
}
