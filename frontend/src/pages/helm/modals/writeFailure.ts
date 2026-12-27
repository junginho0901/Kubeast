import type { TFunction } from 'i18next'

// Where the outcome of a Helm write is seen: a value change or rollback writes a revision, an uninstall leaves the list,
// a test leaves only the release's Pods.
export type HelmWrite = 'upgrade' | 'rollback' | 'uninstall' | 'test'

const WHERE: Record<HelmWrite, string> = {
  upgrade: 'helmReleaseDetail.stillRunning.history',
  rollback: 'helmReleaseDetail.stillRunning.history',
  uninstall: 'helmReleaseDetail.stillRunning.list',
  test: 'helmReleaseDetail.stillRunning.pods',
}

// What a failed Helm write says. open: the action may still be going on, or has changed the release already, so it is
// not offered again. undefined for any other failure, which the window says in its own words.
export function helmWriteFailure(err: any, write: HelmWrite, t: TFunction): { text: string; open: boolean } | undefined {
  // the screen stopped waiting (axios's timeout); the server goes on with the action
  if (err?.code === 'ECONNABORTED' && !err?.response) return { text: t(WHERE[write]), open: true }
  const { code, detail } = err?.response?.data ?? {}
  // a proxy in front that stopped waiting sooner answers with a page of its own, without a code
  if (!code && !detail && (err?.response?.status === 502 || err?.response?.status === 504)) return { text: t(WHERE[write]), open: true }
  if (code === 'hook_timeout') return { text: `${t('helmReleaseDetail.hookTimeout')} ${detail ?? ''}`.trim(), open: false }
  if (code === 'deleted_with_errors') return { text: `${t('helmReleaseDetail.uninstall.deletedWithErrors')} ${detail ?? ''}`.trim(), open: true }
  return undefined
}
