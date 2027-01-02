'use client'

import { createContext, useContext, useMemo, type ReactNode } from 'react'
import ListState from '@/components/shared/list-state'
import { useWaitElapsed, WaitChain, WaitChainContext } from '@/components/shared/wait-continuity'
import type { RoutePending } from '@/lib/route-pending'
import { InboxConversationPane, InboxListPane, InboxPage } from './inbox-page'
import { PageContent, PageFrame, PageHeading } from './page-frame'
import SettingsNavigation from './settings-navigation'
import styles from './page-templates.module.css'

type Layout = RoutePending & { settingsNavigation?: ReactNode }
const PendingLayout = createContext<Layout>({ variant: 'detail' })

/**
 * 外枠が行き先の型を渡す。認証や役割を待つ段階でも本文の位置をそろえる。
 * path が同じ間の待ちは、段が替わっても1つの待ちとして数える。
 */
export function PagePendingLayout({ path = '', variant, title, shape, settingsNavigation, children }: RoutePending & { path?: string; settingsNavigation?: ReactNode; children: ReactNode }) {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 道が替わったら待ちを数え直す
  const chain = useMemo(() => new WaitChain(), [path])
  return <WaitChainContext.Provider value={chain}><PendingLayout.Provider value={{ variant, title, shape, settingsNavigation }}>{children}</PendingLayout.Provider></WaitChainContext.Provider>
}

export function usePagePendingVariant() { return useContext(PendingLayout).variant }
export function usePagePendingTitle() { return useContext(PendingLayout).title }

/** 画面をまだ出せない間の共通の骨組み。板の型・題・設定のメニューを、行き先の画面と同じ場所に置く。 */
export default function PagePending({ failed = false, onRetry, stage = 'identity', variant, title, shape, error, errorTitle, description, retrying, loadingTitle }: { failed?: boolean; onRetry?: () => void; stage?: 'auth' | 'identity' | 'route' | 'root' | 'store' | 'handover' | 'style'; error?: unknown; errorTitle?: string; description?: string; retrying?: boolean; loadingTitle?: string } & Partial<RoutePending>) {
  const inherited = useContext(PendingLayout)
  useWaitElapsed(true)
  const kind = variant ?? inherited.variant
  const dashboard = kind === 'dashboard'
  const heading = title ?? inherited.title ?? (dashboard ? 'ダッシュボード' : undefined)
  const loadingShape = shape ?? (variant && variant !== inherited.variant ? undefined : inherited.shape) ?? (dashboard ? 'cards' : undefined)
  const content = <PageContent layout={dashboard ? 'stats' : undefined} data-page-pending={stage}>
    <ListState kind={failed ? 'error' : 'loading'} loadingShape={loadingShape} title={failed ? errorTitle : loadingTitle} error={error} description={description} onRetry={onRetry} retrying={retrying} />
  </PageContent>
  if (kind === 'inbox') return <InboxPage composed>
    <InboxListPane selected={false}>{failed ? null : content}</InboxListPane>
    <InboxConversationPane selected={failed}>{failed ? content : null}</InboxConversationPane>
  </InboxPage>
  const navigation = kind === 'settings' ? inherited.settingsNavigation : null
  return <PageFrame kind={kind}>
    {heading ? <PageHeading title={heading} /> : null}
    {navigation ? <div className={styles.settingsFlow}><div className={styles.settings}>
      <SettingsNavigation className={styles.settingsNav}>{navigation}</SettingsNavigation>
      <div className={styles.settingsContent}>{content}</div>
    </div></div> : content}
  </PageFrame>
}
