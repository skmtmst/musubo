'use client'

import { useState } from 'react'
import Button from '@/components/shared/button'
import ListState from '@/components/shared/list-state'
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import StickyBar from '@/components/shared/sticky-bar'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import { useAccount } from '@/contexts/account-context'
import { freeOverFloor } from '@/lib/api/helpers/line-delivery'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { RestaurantPage } from '@/v8/restaurant/common-a/public/frame/index'
import LineMenus from './menus'
import { lowMenus, yen } from './prices'
import LineProfit from './profit'
import LineSettingsForm from './settings'
import DeliveryTabs, { type LineDeliveryView } from './tabs'
import { useLineSettings } from './use-line-settings'
import styles from './line.module.css'

const HELP = 'LINE の中で注文とお支払いを受けて、Uber の配達員が届けます。'

function Editor({ view, accountId }: { view: 'menu' | 'settings'; accountId: string }) {
  const canManage = canManageRole(useStaffRole())
  const lockedReason = usePermissionLockReason(canManage, 'manager')
  const { draft, failed, error, busy, load, save, put, reset, dirty: changed } = useLineSettings(accountId)
  const [percentOk, setPercentOk] = useState(true)
  const [round, setRound] = useState(0)
  const dirty = changed || !percentOk
  const { leaveTarget, confirmLeave, cancelLeave } = useUnsavedGuard({ dirty, busy })
  if (failed) return <ListState kind="error" title="設定を表示できませんでした" onRetry={() => load()} />
  if (!draft) return <ListState kind="loading" title="設定を読み込んでいます" />
  const freeFrom = draft.feeMode === 'free_over' ? freeOverFloor(draft.menus, draft) : 0
  const blocked = !percentOk ? 'Uber Eats の手数料は 20〜50 で入れてください' : lowMenus(draft).length > 0 ? '最低より安い料理があります' : draft.feeMode === 'free_over' && draft.freeOver < freeFrom ? `0円になる額は ${yen(freeFrom)} からにしてください` : undefined
  return <>
    {canManage ? null : <ReadOnlyNotice />}
    <fieldset className={styles.body} disabled={!canManage}>
      {view === 'menu' ? <LineMenus draft={draft} put={put} lockedReason={lockedReason} /> : <LineSettingsForm key={round} draft={draft} put={put} lockedReason={lockedReason} onPercentOk={setPercentOk} />}
    </fieldset>
    {dirty ? <StickyBar status={error || blocked} actions={<><Button disabled={busy} onClick={() => { reset(); setPercentOk(true); setRound((now) => now + 1) }}>元に戻す</Button><Button variant="primary" busy={busy} disabled={!!blocked} disabledReason={blocked} lockedReason={lockedReason} onClick={() => void save()}>保存する</Button></>} /> : null}
    <UnsavedLeaveDialog open={leaveTarget !== null} subject="デリバリーの設定" onConfirm={confirmLeave} onCancel={cancelLeave} />
  </>
}

/** デリバリーの「メニューと値段」「利益」「設定」。「受注」は delivery.tsx。 */
export default function LineDeliveryScreen({ view }: { view: LineDeliveryView }) {
  usePageTitle('デリバリー')
  usePageCrumbs([{ label: 'ダッシュボード', href: '/' }])
  const { selectedAccountId } = useAccount()
  return <RestaurantPage boardId={`line-delivery-${view}`} title="デリバリー" description={HELP}>
    <DeliveryTabs current={view} />
    {!selectedAccountId ? <ListState kind="empty" title="LINE公式アカウントを選んでください" /> : view === 'profit' ? <LineProfit key={selectedAccountId} accountId={selectedAccountId} /> : <Editor key={`${selectedAccountId}-${view}`} view={view} accountId={selectedAccountId} />}
  </RestaurantPage>
}
