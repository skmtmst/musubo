'use client'
import dynamic from '@/components/shared/deferred-component'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { rememberedAccountStyle, useAccountStyle } from '@/hooks/use-account-style'
import { isLineAccountEntryReady, subscribeLineAccountEntry } from '@/lib/line-account-entry'
import { forgetHome, rememberHome, usePreviousHome } from '@/lib/previous-home'
import StaleStyleNotice from '@/components/shared/stale-style-notice'
import PagePending from '@/components/templates/page-pending'
import { PageContent, PageFrame, PageHeading } from '@/components/templates/page-frame'
import ListState from '@/components/shared/list-state'
import { useAccount } from '@/contexts/account-context'
import type { IndustryStyle, UsageStyle } from './model'
import { DashboardV8 as StandardDashboard } from '@/v8/dashboard/index'
import { loadComponentAssets } from '@/lib/load-component-assets'

/*
 * ホーム（/）の入口。アカウントの使い方のスタイルで出し分ける。
 * 飲食・サロン・面談・教室は業種ダッシュボード、標準・ECは共通のダッシュボードに、それぞれ使うカードだけを出す。
 * スタイルは GET /api/dashboard/style（styleApi.get）の正本を読む。未取得・失敗は分ける。
 * 読んでいる間は、同じ本人・同じ権限が前に開けた業種（previous-home）の時だけ、前回の数字を出すためにその業種で先に組む。
 */

/* 業種が分かるまでの同じ形。題は最初からダッシュボード、中身は骨組み。別の画面や別の題を出さない。 */
function HomeLoading({ error, onRetry }: { error?: unknown; onRetry?: () => void }) {
  return <PagePending variant="dashboard" stage="style" failed={Boolean(error)} error={error} errorTitle="使い方のスタイルを読み込めませんでした" onRetry={onRetry} />
}

const loadStyleDashboard = () => import('./style-dashboard')
const StyleDashboard = dynamic(loadStyleDashboard, { ssr: false, loading: () => <HomeLoading /> })

const INDUSTRY: readonly UsageStyle[] = ['restaurant', 'salon', 'consult', 'lesson', 'hotel']

export default function HomeDashboard() {
  const { selectedAccountId, loading: accountsLoading, error: accountsError, accounts, refreshAccounts } = useAccount()
  const profile = useAccountStyle(selectedAccountId)
  // 前に業種の画面だったアカウントは、スタイルを読み直している間に業種の画面の部品を先に読み始める（表示はスタイルの答えで決める）。
  useEffect(() => {
    if (!selectedAccountId) return
    const style = rememberedAccountStyle(selectedAccountId)
    if (style && INDUSTRY.includes(style)) void loadComponentAssets(loadStyleDashboard).catch(() => undefined)
  }, [selectedAccountId])
  const previousStyle = usePreviousHome(selectedAccountId)
  const entryReady = useSyncExternalStore(subscribeLineAccountEntry, () => isLineAccountEntryReady(selectedAccountId), () => false)
  const confirmedStyle = entryReady && profile.status === 'ready' && !profile.stale ? profile.data?.style ?? null : null
  useEffect(() => {
    if (!selectedAccountId || !confirmedStyle) return
    if (INDUSTRY.includes(confirmedStyle)) rememberHome(selectedAccountId, confirmedStyle)
    else forgetHome(selectedAccountId)
  }, [selectedAccountId, confirmedStyle])
  // 先に組むのは開いた時だけ。開いたまま業種を変えた後の読み直しでは、前の業種へ戻さない。
  const settledFor = useRef<string | null>(null)
  if (selectedAccountId && (profile.status === 'ready' || profile.status === 'error')) settledFor.current = selectedAccountId
  const earlyStyle = settledFor.current !== selectedAccountId && profile.status === 'loading' && previousStyle && INDUSTRY.includes(previousStyle) ? previousStyle : null
  if (!accountsLoading && !selectedAccountId && accountsError) return <PagePending variant="dashboard" stage="style" failed error={accountsError} errorTitle="アカウント一覧を読み込めませんでした" onRetry={() => void refreshAccounts()} />
  if (!accountsLoading && !selectedAccountId && accounts.length > 1) return <PageFrame kind="dashboard"><PageHeading title="ダッシュボード" /><PageContent layout="stats"><ListState kind="empty" title="上部でLINE公式アカウントを選んでください" /></PageContent></PageFrame>
  // 店が1件も無い時だけ共通画面へ。それ以外は業種が分かるまで読み込み中の同じ形。
  const noAccounts = !accountsLoading && !accountsError && accounts.length === 0
  if (!profile.data && !profile.error && !noAccounts && !earlyStyle) return <HomeLoading />
  if (profile.error && !profile.data) return <HomeLoading error={profile.error} onRetry={profile.reload} />
  const style = profile.data?.style ?? earlyStyle ?? 'standard'
  const stale = profile.stale ? <StaleStyleNotice onRetry={profile.reload} /> : null
  if (INDUSTRY.includes(style)) return <>{stale}<StyleDashboard key={style} style={style as IndustryStyle} /></>
  return <>{stale}<StandardDashboard key={selectedAccountId} usageStyle={style === 'ec' ? 'ec' : 'standard'} accountStyle={style} /></>
}
