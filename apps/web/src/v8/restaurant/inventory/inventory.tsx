'use client'

import { useUrlTab } from '@/lib/use-url-tab'
import { useSearchParams } from 'next/navigation'

/*
 * ★V8 予約枠・休業日（板 `Y8SjT2`・媒体を閉じる知らせ ・予約経路の連携 `hQQlt`・競合 ・
 * 休業日・貸切 ／足す窓 ）。
 *
 * 板の頭 → 検証環境の帯 → タブ（時間帯ごとの在庫／休業日・貸切／予約経路の連携／自動で合わせるルール）→ 中身。
 * 「休業日・貸切」は開いたときの見出しを「休業日・貸切」にし、頭の「？」が「店舗 ・ 総数」の説明（題の下に行は出さない）、［＋臨時休業・貸切を足す］はカレンダーの上の帯に置き、検証環境の帯を出さない。
 * 「自動で合わせるルール」は既存の版付き設定と停止・復元記録へつなぐ。
 * `?tab=channels`・`?tab=closures` で開く（押したタブも URL に残す）。動きは BEHAVIOR.md。
 */
import { useState, type ReactNode } from 'react'
import ListState from '@/components/shared/list-state'
import SegmentedControl from '@/components/shared/segmented'
import { useAccount } from '@/contexts/account-context'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import { canEditFeature } from '@/lib/staff-capability'
import { RestaurantShell, type RestaurantV8Context } from '@/v8/restaurant/booking-kit/public/shell/index'
import { ClosuresBoard } from '@/v8/restaurant/closures/public/closures/index'
import type { ClosureDialogTarget } from '@/v8/restaurant/closures/public/closure-dialog/index'
import { todayIn } from '@/v8/restaurant/closures/public/format/index'
import StockBoard from './stock'
import ChannelsBoard from './channels'
import RulesBoard from './rules'

type InventoryTab = 'stock' | 'closures' | 'channels' | 'rules'

function InventorySwitch({ tab, onTab }: { tab: InventoryTab; onTab: (tab: InventoryTab) => void }) {
  return (
    <SegmentedControl<InventoryTab>
      aria-label="予約枠・休業日の切り替え"
      value={tab}
      onChange={onTab}
      options={[
        { value: 'stock', label: '時間帯ごとの在庫' },
        { value: 'closures', label: '休業日・貸切' },
        { value: 'channels', label: '予約経路の連携' },
        { value: 'rules', label: '自動で合わせるルール' },
      ]}
    />
  )
}

function InventoryTabs({ ctx, tab, onTab, dialog, onDialog, heading, notice }: {
  ctx: RestaurantV8Context
  tab: InventoryTab
  onTab: (tab: InventoryTab) => void
  dialog: ClosureDialogTarget | null
  onDialog: (target: ClosureDialogTarget | null) => void
  heading?: ReactNode
  notice?: ReactNode
}) {
  const { selectedAccountId } = useAccount()
  const role = useStaffRole()
  /* 変更の可否を各画面へ渡し、変更操作は共通の理由付きロックで残す。 */
  const canEdit = canEditFeature('/restaurant-test/inventory', role)
  const today = todayIn(ctx.store?.timezone)
  /* 88: 店の行き来（上の段）が下線のタブなので、中の切り替え（下の段）は灰の箱の切り替えにする。 */

  const tabs = <InventorySwitch tab={tab} onTab={onTab} />
  let body: ReactNode
  if (tab === 'stock') {
    return <StockBoard key={ctx.selectedStoreId} ctx={ctx} canEdit={canEdit} heading={heading} notice={notice} tabs={tabs} />
  }
  if (!selectedAccountId || !ctx.selectedStoreId) {
    const emptyDescription = tab === 'channels'
      ? '予約経路を見たい店舗を選んでください。'
      : tab === 'rules'
        ? '自動で合わせるルールを見たい店舗を選んでください。'
        : '休業日・貸切を見たい店舗を選んでください。'
    body = <ListState kind="empty" title="店舗を選んでください" description={emptyDescription} />
  } else if (tab === 'rules') {
    body = <RulesBoard key={`${selectedAccountId}:${ctx.selectedStoreId}`} accountId={selectedAccountId} storeId={ctx.selectedStoreId} today={today} timezone={ctx.store?.timezone} canEdit={canEdit} />
  } else if (tab === 'channels') {
    body = <ChannelsBoard accountId={selectedAccountId} storeId={ctx.selectedStoreId} storeName={ctx.store?.id === ctx.selectedStoreId ? ctx.store.name : null} date={today} canEdit={canManageRole(role)} timezone={ctx.store?.timezone} />
  } else {
    body = (
      <ClosuresBoard
        key={ctx.selectedStoreId}
        ctx={ctx}
        accountId={selectedAccountId}
        today={today}
        canWrite={canEdit}
        canGoogle={canEditFeature('/restaurant-test/google', role)}
        dialog={dialog}
        onDialog={onDialog}
        onOpenManualHours={() => {
          window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}#rs-hours-title`)
          onTab('stock')
        }}
      />
    )
  }
  return (
    <>
      {tabs}
      {body}
    </>
  )
}

/** 「然-NEN 本店 ・ 1つの時間帯の総数 26席（有効な卓 8 卓）」。 */
function closuresDescription(ctx: RestaurantV8Context | null): string {
  if (!ctx?.store) return '日付を選んで、席の予約を閉じます。'
  const active = ctx.data.tables.filter((t) => t.store_id === ctx.selectedStoreId && t.is_active)
  const allValid = active.every((t) => typeof t.max_capacity === 'number' && Number.isFinite(t.max_capacity) && t.max_capacity >= 0)
  if (!allValid) return `${ctx.store.name}・1つの時間帯の総数 確認できません（有効な卓 ${active.length} 卓）`
  const seats = active.reduce((sum, t) => sum + t.max_capacity, 0)
  return `${ctx.store.name}・1つの時間帯の総数 ${seats}席（有効な卓 ${active.length} 卓）`
}

export default function InventoryPage() {
  const initialStoreId = useSearchParams().get('storeId') || ''
  const [tab, setTab] = useUrlTab(['stock', 'closures', 'channels', 'rules'] as const, 'stock')
  const [dialog, setDialog] = useState<ClosureDialogTarget | null>(null)
  const changeTab = setTab
  const closures = tab === 'closures'
  return (
    <RestaurantShell initialStoreId={initialStoreId} templateHeading pendingContent={<InventorySwitch tab={tab} onTab={changeTab} />}
      boardId={closures ? 'UVnvR' : tab === 'rules' ? 'nGcY1' : 'Y8SjT2'}
      title={closures ? '休業日・貸切' : '予約枠・休業日'}
      explanation={tab === 'stock' ? 'ここは「席（卓）」に対して受ける予約の枠です。担当スタッフなど「人」に対して受ける予約は、予約設定（メニュー・受付枠・担当スタッフ）で決めます。' : undefined}
      description={closures ? closuresDescription : '時間帯ごとの総枠と、媒体・LINE・当日枠の配分を確認します。'}
      boundary={!closures}
      headSize={closures ? 'compact' : undefined}
      hideSubtitle={closures}
      renderPage={tab === 'stock' ? (ctx, heading, notice) => (
        <InventoryTabs ctx={ctx} tab={tab} onTab={changeTab} dialog={dialog} onDialog={setDialog} heading={heading} notice={notice} />
      ) : undefined}
    >
      {(ctx) => <InventoryTabs ctx={ctx} tab={tab} onTab={changeTab} dialog={dialog} onDialog={setDialog} />}
    </RestaurantShell>
  )
}
