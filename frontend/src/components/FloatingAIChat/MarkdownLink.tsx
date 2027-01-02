import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { useChatAnswerCluster } from '@/contexts/ChatAnswerClusterContext'
import { useCluster } from '@/contexts/ClusterContext'
import { clusterLabel, useKnownClusters } from '@/hooks/useKnownClusters'
import { useResourceDetail } from '../ResourceDetailContext'
import { linkHost, textOf } from '@/utils/linkHost'
import { parseResourceLink } from '@/utils/resourceLink'

interface MarkdownLinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  children?: ReactNode
  node?: unknown
}

/**
 * react-markdown 이 렌더하는 `<a>` 를 교체하는 커스텀 링크.
 *
 * `href` 가 `kubest://` 로 시작하면 기본 네비게이션을 막고 `useResourceDetail.open()`
 * 으로 상세 드로어를 연다. 그 외 `http(s)://` 등은 기본 동작 (`target="_blank"`,
 * `rel="noopener noreferrer"`) 유지. 다른 호스트로 가는 링크는 글이 그 주소가 아니면 글 뒤에
 * 호스트를 작게 보인다 (`linkHost`: "docs (example.com)").
 *
 * 잘못된 파라미터(`kubest://pod?ns=../etc&name=<script>`)는 `parseResourceLink` 의
 * DNS-1123 규격 검증을 통과하지 못하면 링크가 **비활성 텍스트**로 렌더된다 (XSS 방어).
 */
export function MarkdownLink({ node: _node, href, children, ...rest }: MarkdownLinkProps) {
  const { open } = useResourceDetail()
  const { t } = useTranslation()
  // the cluster of the answer or report the link stands in (null: not known) and the one the drawer reads
  const writtenOn = useChatAnswerCluster()
  const { currentCluster } = useCluster()
  const clusters = useKnownClusters()

  // a footnote and its reference are on this page
  if (href?.startsWith('#')) {
    return (
      <a {...rest} href={href} className="text-fg-brand underline hover:text-fg-brand-contrast">
        {children}
      </a>
    )
  }

  if (href?.startsWith('kubest://')) {
    const parsed = parseResourceLink(href)
    if (!parsed) {
      // 유효하지 않은 링크 — 텍스트만 렌더 (XSS/오탐 방어)
      return <span className="text-fg-neutral-muted">{children}</span>
    }
    // the drawer would open the selected cluster's object of that name, with its Delete and Restart
    // a cluster not known leaves one place to point at when the person has only one
    const elsewhere = writtenOn === null ? clusters?.length !== 1 : writtenOn !== undefined && writtenOn !== currentCluster
    if (elsewhere) {
      return (
        <>
          <span>{children}</span>
          <span className="text-xs text-fg-neutral-muted" data-testid="link-other-cluster">
            {!writtenOn
              ? ` (${t('common.linkClusterUnknown', { defaultValue: 'cluster not known: open it from its list' })})`
              : clusters && !clusters.some((c) => c.id === writtenOn)
                ? ` (${t('common.linkGoneCluster', { cluster: writtenOn, defaultValue: 'on cluster {{cluster}}, which is not among your clusters' })})`
                : ` (${t('common.linkOtherCluster', { cluster: clusterLabel(clusters, writtenOn), defaultValue: 'on cluster {{cluster}}: select it to open' })})`}
          </span>
        </>
      )
    }
    const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
      e.preventDefault()
      open({
        kind: parsed.kind,
        name: parsed.name,
        namespace: parsed.namespace,
        ...(parsed.apiVersion ? { apiVersion: parsed.apiVersion } : {}),
      })
    }
    return (
      <a
        {...rest}
        href={href}
        onClick={handleClick}
        className="text-fg-brand underline decoration-dotted hover:text-fg-brand-contrast"
      >
        {children}
      </a>
    )
  }

  // 외부 링크 기본 동작
  const link = (
    <a
      {...rest}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-fg-brand underline hover:text-fg-brand-contrast"
    >
      {children}
    </a>
  )
  const host = linkHost(href, textOf(children))
  if (!host) return link
  return (
    <>
      {link}
      <span className="text-xs text-fg-neutral-muted" data-testid="link-host">{` (${host})`}</span>
    </>
  )
}
