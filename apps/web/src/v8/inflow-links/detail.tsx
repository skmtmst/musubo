'use client'

import { Suspense, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { ArrowRight, Play } from 'lucide-react'
import { useAccount } from '@/contexts/account-context'
import { api } from '@/lib/api'
import { canEditFeature } from '@/lib/staff-capability'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import type { ActionMenuItem } from '@/components/shared/action-menu'
import { describeApiFailure } from '@/components/shared/api-error-message'
import { emptyValue } from '@/components/shared/empty-value'
import { useListNavigationRouter as useRouter } from '@/components/shared/list-navigation'
import { RowMenu } from '@/components/shared/row-actions'
import StatusBadge from '@/components/shared/status-badge'
import TargetMissing from '@/components/shared/target-missing'
import { notifyToast } from '@/components/shared/toast'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import { DetailPage } from '@/components/templates'
import { DetailLoading } from '@/components/templates/detail-page'
import RouteSettingsForm from './detail-form'
import RouteRedirectNotice from './detail-redirect'
import RouteRecords from './detail-records'
import RouteEndDialog, { type RouteEndChoice } from './detail-route-dialog'
import RouteShareCard from './detail-share'
import RouteStats from './detail-stats'
import { givesCoupon } from './redirect-target'
import { isRouteVersionConflict, useRouteConflict } from './use-route-conflict'
import { useRouteCandidates, useRouteDetail } from './use-route-detail'
import styles from './detail.module.css'

const LIST_HREF = '/inflow-links'
const backToList = { backHref: LIST_HREF, backLabel: '流入経路の一覧へ戻る' }

/** 友だち追加URLの詳細。数の帯 → 設定と配る物 → 来た友だち・月別の内訳・注文。 */
function InflowDetailContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const detail = useRouteDetail(searchParams.get('id') ?? '', searchParams.get('ref') ?? '')
  const { route } = detail
  const choices = useRouteCandidates(route)
  const { accounts = [], selectedAccountId } = useAccount()
  const role = useStaffRole()
  const canDelete = canManageRole(role)
  // 「流入」を任されたスタッフも、設定と受付の状態は変えられる（保存先と同じ条件）。
  const canEdit = canDelete || canEditFeature('/inflow-links', role)
  const lock = usePermissionLockReason(canEdit)
  // どの経路の操作かも持ち、開いたまま別の経路へ移っても窓を持ち越さない。
  const [ending, setEnding] = useState<{ routeId: string; choice: RouteEndChoice } | null>(null)
  const [reopening, setReopening] = useState(false)
  const reopenConflict = useRouteConflict(route?.id ?? '', detail.applyRoute)
  const shownId = useRef(detail.selectedId)
  shownId.current = detail.selectedId

  usePageTitle(route?.name ?? '友だち追加URL')
  usePageCrumbs([{ label: 'ホーム', href: '/' }, { label: '友だち追加URL', href: LIST_HREF }])

  if (!detail.selectedId) {
    if (searchParams.get('ref') && !detail.listed) return <DetailLoading />
    return <TargetMissing kind="unspecified" title="見る流入経路が指定されていません" description="一覧から、見たい流入経路を選び直してください。" {...backToList} />
  }
  if (detail.routeState === 'error') return <TargetMissing kind="error" title="流入経路を読み込めませんでした"
    description="通信が切れたか、サーバが応えませんでした。しばらくしてから、もう一度読み込んでください。" onRetry={detail.retryRoute} />
  if (detail.routeState === 'missing') return <TargetMissing kind="not-found" title="この流入経路は見つかりません"
    description="削除されたか、リンクが古くなっています。一覧から選び直してください。" {...backToList} />

  const reopen = async () => {
    if (!route || reopening) return
    setReopening(true)
    // 待つ間に画面や経路を移っていたら、そこへは知らせを出さない。
    const current = () => reopenConflict.active.current && shownId.current === route.id
    try {
      const response = await api.entryRoutes.update(route.id, { isActive: true, expectedUpdatedAt: route.updatedAt })
      if (!response.success) throw new Error(response.error)
      detail.applyRoute(response.data ?? { ...route, isActive: true })
      if (current()) notifyToast('受付を再開しました', { tone: 'success' })
    } catch (error) {
      if (!current()) return
      if (isRouteVersionConflict(error)) reopenConflict.mark()
      else notifyToast(describeApiFailure(error, '受付の再開'), { tone: 'error' })
    } finally {
      setReopening(false)
    }
  }

  const menuItems: ActionMenuItem[] = !route ? [] : [
    route.isActive
      ? { id: 'stop', label: '受付を止める', onSelect: () => setEnding({ routeId: route.id, choice: 'stop' }) }
      : { id: 'resume', label: '受付を再開する', icon: <Play size={16} aria-hidden="true" />, disabled: reopening, onSelect: () => void reopen() },
    { id: 'redirect', label: route.redirectUrl ? '送り先を変更する' : '別リンクへ送る', icon: <ArrowRight size={16} aria-hidden="true" />,
      disabled: givesCoupon(route), disabledReason: givesCoupon(route) ? 'クーポンを渡すURLは送れません' : undefined, onSelect: () => setEnding({ routeId: route.id, choice: 'redirect' }) },
    ...(canDelete ? [{ id: 'delete', label: '削除する', tone: 'danger' as const, onSelect: () => setEnding({ routeId: route.id, choice: 'delete' }) }] : []),
  ]
  const accountName = accounts.find((account) => account.id === route?.lineAccountId)?.name ?? route?.lineAccountId ?? emptyValue('unknown')

  return (
    <DetailPage
      boardId="Q5le3"
      title={route?.name ?? '読み込み中…'}
      readOnly={!canEdit}
      titleAccessory={route ? <StatusBadge tone={route.isActive ? 'success' : 'neutral'}>{route.isActive ? '受付中' : '停止中'}</StatusBadge> : undefined}
      actions={route ? <RowMenu label="この経路の操作" items={menuItems} lockedReason={lock} triggerProps={{ disabled: !canEdit && !lock }} /> : undefined}
    >
      {!route ? <DetailLoading /> : <>
        {reopenConflict.notice}
        {detail.listed ? <RouteRedirectNotice key={`redirect-${route.id}`} route={route} routes={detail.routes} canEdit={canEdit} lock={lock}
          onLatest={detail.applyRoute}
          onReleased={(next) => { detail.applyRoute(next); notifyToast('別リンクへ送るのをやめました', { tone: 'success' }) }} /> : null}
        <RouteStats route={route} funnel={detail.funnel.data} funnelState={detail.funnel.state} onRetryFunnel={detail.retryFunnel}
          orders={detail.orders.data} ordersState={detail.orders.state} onRetryOrders={detail.retryOrders} />
        <div className={styles.columns}>
          <RouteSettingsForm key={route.id} route={route} candidates={choices.candidates} candidatesStatus={choices.status} onRetryCandidates={choices.retry}
            folderNames={detail.folderNames} accountName={accountName} accountId={route.lineAccountId ?? selectedAccountId} canEdit={canEdit} onRouteChange={detail.applyRoute} />
          <RouteShareCard key={`share-${route.id}`} route={route} shopName={accounts.find((account) => account.id === (route.lineAccountId ?? selectedAccountId))?.name ?? ''} />
        </div>
        <div className={styles.records}>
          <RouteRecords route={route} funnel={detail.funnel.data} funnelState={detail.funnel.state} onRetryFunnel={detail.retryFunnel}
            friends={detail.friends.data} friendsState={detail.friends.state} onRetryFriends={detail.retryFriends}
            orders={detail.orders.data} ordersState={detail.orders.state} />
        </div>
      </>}
      {route && ending?.routeId === route.id ? (
        <RouteEndDialog route={route} routes={detail.routes} accountName={accountName} initialChoice={ending.choice} canDelete={canDelete}
          friendAddCount={detail.funnel.data?.friend_add_count ?? null}
          onUpdated={(next, choice) => {
            setEnding(null)
            detail.applyRoute(next)
            notifyToast(choice === 'stop' ? '受付を止めました' : '別のリンクへ送るようにしました', { tone: 'success' })
          }}
          onLatest={detail.applyRoute}
          onDeleted={() => router.replace(LIST_HREF)}
          onClose={() => setEnding(null)} />
      ) : null}
    </DetailPage>
  )
}

export default function InflowDetailV8() {
  // useSearchParams は Suspense の中でしか使えない（静的書き出しのため）。
  return <Suspense fallback={<DetailLoading />}><InflowDetailContent /></Suspense>
}
