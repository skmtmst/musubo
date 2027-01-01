'use client'

import React from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { FeatureTurnOnDialog } from './feature-turn-on-dialog'
import { menuItemForPath } from './view-permission-gate'
import { isSettingsAreaPath } from './layout/settings-inner-nav'
import Button from '@/components/shared/button'
import ListState from '@/components/shared/list-state'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { useOptionalAccount } from '@/contexts/account-context'
import type { FeatureKey } from '@/lib/feature-key'
import { FEATURE_SETTINGS_UPDATED_EVENT, type FeatureSettingsUpdate } from '@/lib/feature-settings-event'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import { beginFeatureDisabledContext, type FeatureDisabledContext } from '@/lib/feature-disabled-context'
import {
  FEATURE_DISABLED_EVENT,
  type FeatureDisabledEventDetail,
} from '@/lib/api'

/**
 * オフの画面から、その場でオンにできる機能。
 * 同意・契約・準備の確認が要る機能は入れない（機能設定で確かめてからオンにする）。
 */
const TURN_ON_HERE: Partial<Record<string, { feature: FeatureKey; name: string; description: string }>> = {
  automations: {
    feature: 'automations',
    name: 'オートメーション',
    description: 'オンにすると、この画面が使えるようになり、左のメニューにも出ます。「動かす」にしてあるオートメーションは、また動き始めます。オフの間の分は送られません。',
  },
}

function TurnOnHereAction({ feature, name, description }: { feature: FeatureKey; name: string; description: string }) {
  const accountId = useOptionalAccount()?.selectedAccountId ?? null
  const canManage = canManageRole(useStaffRole())
  const lockedReason = usePermissionLockReason(canManage, 'manager')
  const [open, setOpen] = useState(false)
  useEffect(() => { setOpen(false) }, [accountId])
  return (
    <>
      <Button variant="primary" disabled={!canManage || !accountId} lockedReason={lockedReason} onClick={() => setOpen(true)}>{name}をオンにする</Button>
      {open && accountId ? (
        <FeatureTurnOnDialog accountId={accountId} feature={feature} name={name} description={description} confirmLabel="オンにする"
          reason={`${name}の画面からオンにしました`} canManage={canManage} lockedReason={lockedReason}
          onCancel={() => setOpen(false)} onTurnedOn={() => setOpen(false)} />
      ) : null}
    </>
  )
}

/** Pencil の共通エラー状態と同じ枠で、復旧先まで案内する。 */
export function FeatureDisabledScreen({ featureId }: { featureId?: string }) {
  const here = featureId ? TURN_ON_HERE[featureId] : undefined
  return (
    <section
      className="rounded-card border border-hairline bg-canvas p-6 shadow-card-surface"
      data-feature-disabled={featureId ?? 'unknown'}
    >
      <ListState
        kind="forbidden"
        title="この機能は設定でオフになっています"
        description={here ? 'オンにすると、ここですぐに使えます。' : '機能設定で有効にすると使えます。'}
        action={here ? <TurnOnHereAction {...here} /> : <Button href="/settings" variant="secondary">機能設定を開く</Button>}
      />
    </section>
  )
}

/**
 * 左のメニューに項目が無いのに、画面まるごとが1つの機能に属するもの（その下の画面も含む）。
 * メニューから機能を引けないと、機能オフ（403 FEATURE_DISABLED）を画面が「権限がありません」と出してしまう。
 */
const UNLISTED_PAGE_FEATURES: ReadonlyArray<readonly [string, string]> = [
  ['/line-notifications', 'line_notifications'],
]

export function unlistedPageFeature(pathname: string): string | undefined {
  return UNLISTED_PAGE_FEATURES.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`))?.[1]
}

/**
 * URLを直接開いた場合も、ページ固有の失敗表示へ落とさず本文を差し替える。
 * 通常の403はイベントが来ないため、各画面の従来の権限案内を保つ。
 */
export default function FeatureDisabledGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const selectedAccountId = useOptionalAccount()?.selectedAccountId ?? null
  const [disabledFeatureId, setDisabledFeatureId] = useState<string | undefined>()
  const context = useRef<FeatureDisabledContext | undefined>(undefined)

  /*
   * 機能のオン・オフはアカウントごと。同じ URL のままアカウントを切り替えたときも
   * 案内を外して中身を描き直す（外さないと、オンのアカウントでも中身が読み込まれない：監査 WEB-007）。
   * 中身がまたオフを返せば、そのときに案内が戻る。
   */
  useLayoutEffect(() => {
    context.current = beginFeatureDisabledContext(pathname)
    setDisabledFeatureId(undefined)
  }, [pathname, selectedAccountId])

  useEffect(() => {
    const onDisabled = (event: Event) => {
      // 設定内の画面は停止中の機能をつなぎ直す入口。補助APIの停止で閉じない。
      if (isSettingsAreaPath(pathname)) return
      const detail = (event as CustomEvent<FeatureDisabledEventDetail>).detail
      // 必須画面の補助APIがオフでも画面全体を閉じない。
      // 任意機能の画面では、その画面自身の機能だけを案内する。
      const pageFeature = menuItemForPath(pathname)?.featureKey ?? unlistedPageFeature(pathname)
      if (!pageFeature || detail?.featureId !== pageFeature) return
      if (detail?.accountId != null && detail.accountId !== selectedAccountId) return
      if (detail?.featureContext && (detail.featureContext.generation !== context.current?.generation
        || detail.featureContext.pathname !== pathname)) return
      setDisabledFeatureId(detail?.featureId ?? 'unknown')
    }
    window.addEventListener(FEATURE_DISABLED_EVENT, onDisabled)
    return () => window.removeEventListener(FEATURE_DISABLED_EVENT, onDisabled)
  }, [pathname, selectedAccountId])

  /* この店の機能の設定が保存されたら案内を外し、中身を描き直す。まだオフなら、中身の読み込みがまた案内を出す。 */
  useEffect(() => {
    const onUpdated = (event: Event) => {
      const accountId = (event as CustomEvent<FeatureSettingsUpdate>).detail?.accountId
      if (accountId && accountId !== selectedAccountId) return
      context.current = beginFeatureDisabledContext(pathname)
      setDisabledFeatureId(undefined)
    }
    window.addEventListener(FEATURE_SETTINGS_UPDATED_EVENT, onUpdated)
    return () => window.removeEventListener(FEATURE_SETTINGS_UPDATED_EVENT, onUpdated)
  }, [pathname, selectedAccountId])

  if (disabledFeatureId) return <FeatureDisabledScreen featureId={disabledFeatureId} />
  return <>{children}</>
}
