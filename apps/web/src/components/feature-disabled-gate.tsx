'use client'

import React from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { menuItemForPath } from './view-permission-gate'
import { isSettingsAreaPath } from './layout/settings-inner-nav'
import Button from '@/components/shared/button'
import ListState from '@/components/shared/list-state'
import { useOptionalAccount } from '@/contexts/account-context'
import { beginFeatureDisabledContext, type FeatureDisabledContext } from '@/lib/feature-disabled-context'
import {
  FEATURE_DISABLED_EVENT,
  type FeatureDisabledEventDetail,
} from '@/lib/api'

/** Pencil の共通エラー状態と同じ枠で、復旧先まで案内する。 */
export function FeatureDisabledScreen({ featureId }: { featureId?: string }) {
  return (
    <section
      className="rounded-card border border-hairline bg-canvas p-6 shadow-card-surface"
      data-feature-disabled={featureId ?? 'unknown'}
    >
      <ListState
        kind="forbidden"
        title="この機能は設定でオフになっています"
        description="機能設定で有効にすると使えます。"
        action={<Button href="/settings" variant="secondary">機能設定を開く</Button>}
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

  if (disabledFeatureId) return <FeatureDisabledScreen featureId={disabledFeatureId} />
  return <>{children}</>
}
