'use client'

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import type { AccountStyle } from '@line-crm/shared'
import AccountRequiredState from './account-required-state'
import Button from './button'
import ListState from './list-state'
import Notice from './notice'
import { useAccount } from '@/contexts/account-context'
import { useAccountStyle } from '@/hooks/use-account-style'
import { ApiError } from '@/lib/api'
import { restaurantTestApi } from '@/lib/restaurant-test-api'
import { useStaffIdentityLoad } from '@/lib/staff-role'
import { useIsStoreDevice } from '@/lib/store-device-identity'
import { styleTerm } from '@/lib/terms'

export type StyleRoute = {
  /** この画面を開けるスタイル。 */
  styles: readonly AccountStyle[]
  /** 案内に出す画面の名前。 */
  feature: string
  /** スタイルを選び終えていること（「あとで選ぶ」の店では開かない）も求める。 */
  requireSelected?: boolean
  /**
   * 飲食店から別のスタイルへ変えた店（そのLINEアカウントに飲食の店舗が残っている店）でも、前の予約を確かめるために開く。
   * 要件 styles.md §3「スタイル変更後も過去の予約等を…従来のURLから確認できる」。
   */
  pastRestaurantReadable?: boolean
}

const RESTAURANT_FEATURES: Record<string, string> = {
  reservations: '予約台帳',
  tables: '座席・卓管理',
  inventory: '予約枠・在庫',
  menu: 'メニュー管理',
  delivery: 'デリバリー受注',
  'line-followup': 'LINE来店フォロー',
  approvals: 'メニューの承認',
  'close-tasks': 'ほかの予約サイトの空きを閉じるお知らせ',
}

/**
 * パスだけでは決めない画面。
 * - 統括から使う画面（店舗を足す・規約・組織）は、選んでいる店のスタイルで止めない。
 * - ダッシュボードは `?view=stores`（全店の一覧）と店ごとの画面で条件が違うので、入口（entry.tsx）が決める。
 */
const RESTAURANT_SKIP_SEGMENTS = new Set(['stores', 'terms', 'organization', 'dashboard'])

/** 飲食の店ごとのダッシュボード（`/restaurant-test/dashboard`、`?view=stores` 以外）。 */
export const RESTAURANT_DASHBOARD_ROUTE: StyleRoute = { styles: ['restaurant'], feature: '飲食店のダッシュボード' }

export const BOOKING_MEDIA_ROUTE: StyleRoute = { styles: ['restaurant'], feature: '予約サイト・グルメ媒体' }
export const DELIVERY_SETTINGS_ROUTE: StyleRoute = { styles: ['restaurant'], feature: 'デリバリー連携' }
export const LINE_DELIVERY_ROUTE: StyleRoute = { styles: ['restaurant'], feature: 'デリバリー' }
export const EC_COMMERCE_ROUTE: StyleRoute = { styles: ['ec'], feature: 'EC連携', requireSelected: true }

/** 末尾の「/」と下の階層も同じ画面の門に含める。 */
function underPath(path: string, base: string): boolean {
  return path === base || path.startsWith(`${base}/`)
}

/**
 * URL ごとの「開けるスタイル」。ここに無い画面はスタイルで止めない（機能のオン・オフは別の門）。
 * 判断の表：design/v8/review/style-gate-table-1129.md。正本は docs/v8-requirements/styles.md §3。
 */
export function styleRouteForPath(path: string): StyleRoute | null {
  if (underPath(path, '/settings/booking-media')) return BOOKING_MEDIA_ROUTE
  if (underPath(path, '/settings/delivery')) return DELIVERY_SETTINGS_ROUTE
  if (underPath(path, '/settings/line-delivery')) return LINE_DELIVERY_ROUTE
  if (underPath(path, '/ec-commerce')) return EC_COMMERCE_ROUTE
  const restaurant = /^\/restaurant-test\/([^/]+)/.exec(path)
  // Googleビジネスは全業種で使う（12/20 Masato承認）。業種では止めない。
  if (restaurant && restaurant[1] === 'google') return null
  if (restaurant && !RESTAURANT_SKIP_SEGMENTS.has(restaurant[1])) {
    return {
      styles: ['restaurant'],
      feature: RESTAURANT_FEATURES[restaurant[1]] ?? '飲食店向けの画面',
      ...(restaurant[1] === 'reservations' ? { pastRestaurantReadable: true } : {}),
    }
  }
  return null
}

function styleNames(styles: readonly AccountStyle[]): string {
  return styles.map(style => styleTerm(style, 'V01')).join('・')
}

const BACK = <Button href="/" variant="secondary">ダッシュボードへ戻る</Button>

/** スタイルに合わない画面を URL で直接開いた時の案内。機能オフの案内（FeatureDisabledScreen）と同じ枠。 */
export function StyleUnavailableScreen({ route, current }: { route: StyleRoute; current: AccountStyle | null }) {
  const now = current ? `いまのスタイル（${styleTerm(current, 'V01')}）` : 'スタイルを選ぶ前'
  return (
    <section className="rounded-card border border-hairline bg-canvas p-6 shadow-card-surface" data-style-unavailable={route.styles.join(',')}>
      <ListState
        kind="forbidden"
        title="このスタイルでは使えません"
        description={`${route.feature}は${styleNames(route.styles)}の店で使う画面です。${now}では使えません。`}
        action={BACK}
      />
    </section>
  )
}

/** 前に飲食店だった店として予約台帳を開いている時、新しい予約を作る入口に出す理由。既存の予約の変更・取消は止めない。 */
export const PAST_RESTAURANT_NEW_BOOKING_LOCK = '飲食店だったころの予約を確かめる画面です。新しい予約は入れられません。'
const NewBookingLock = createContext<string | null>(null)

/** 新しい予約を作る入口（ボタン・空き枠）を止める理由。止めない時は null。 */
export function useNewBookingLockReason(): string | null {
  return useContext(NewBookingLock)
}

type PastStore = { key: string; status: 'ready' | 'error'; has: boolean }

/**
 * そのLINEアカウントに飲食の店舗が結び付いているか（＝前に飲食店だったか）。accountId に null を渡すと読まない。
 * 結果はアカウント・スタイル・読み直しの回ごとに分けて持ち、別の組み合わせの結果は出さない。
 */
export function usePastRestaurantStore(accountId: string | null, style: AccountStyle | null = null) {
  const [state, setState] = useState<PastStore | null>(null)
  const [attempt, setAttempt] = useState(0)
  const key = accountId ? `${accountId}:${style ?? ''}:${attempt}` : null
  useEffect(() => {
    if (!accountId || !key) return
    let active = true
    restaurantTestApi.listStores(accountId).then(result => {
      const readable = typeof result.data.pastRestaurantReadable === 'boolean'
        ? result.data.pastRestaurantReadable
        : result.data.stores.some(store => store.line_account_id === accountId)
      if (active) setState({ key, status: 'ready', has: readable })
    }, error => {
      // 飲食の口は対象外の店に 404（機能オフ時は 403 FEATURE_DISABLED）を返す。確かめた結果の「無い」として閉じる。
      const notPast = error instanceof ApiError && (error.status === 404 || (error.status === 403 && error.code === 'FEATURE_DISABLED'))
      if (active) setState(notPast ? { key, status: 'ready', has: false } : { key, status: 'error', has: false })
    })
    return () => { active = false }
  }, [accountId, key])
  const current = key && state?.key === key ? state : null
  const status = !key ? 'idle' as const : current?.status ?? 'loading' as const
  const retry = useCallback(() => {
    // 失敗した時だけ読み直す。読み直している間は読み込み中に戻り、押す口も消える。
    if (status !== 'error') return
    setAttempt(n => n + 1)
  }, [status])
  return { status, has: current?.has === true, retry }
}

/**
 * 店のスタイルに合わない画面を URL で直接開いた時、中身を読み込まずに共通の案内を出す。
 * 店を選んでいない時は店を選ぶ案内、スタイルを確かめられない間（読み込み中・失敗・前に読めた値だけ）は中身を出さない。
 * `route` を渡すとパスの判定の代わりに使う（null ならスタイルで止めない）。
 */
export default function StyleGate({ children, route: given }: { children: ReactNode; route?: StyleRoute | null }) {
  const pathname = usePathname() ?? ''
  const route = given !== undefined ? given : styleRouteForPath(pathname)
  const { selectedAccountId, accounts, loading } = useAccount()
  const storeDevice = useIsStoreDevice()
  const accountId = route ? selectedAccountId : null
  const profile = useAccountStyle(storeDevice ? null : accountId)
  const style = profile.status === 'ready' && !profile.stale ? profile.data?.style ?? null : null
  const allowed = route !== null && style !== null && route.styles.includes(style)
    && (!route.requireSelected || profile.data?.styleSelected === true)
  const past = usePastRestaurantStore(!storeDevice && route?.pastRestaurantReadable && style !== null && !allowed ? accountId : null, style)

  if (!route) return <>{children}</>
  if (!selectedAccountId) return loading ? <ListState kind="loading" /> : <AccountRequiredState hasAccounts={accounts.length > 0} />
  if (storeDevice) {
    if (route.styles.includes('restaurant')) return <>{children}</>
    return <StyleUnavailableScreen route={route} current="restaurant" />
  }
  if (profile.status === 'idle' || profile.status === 'loading') return <ListState kind="loading" />
  if (profile.status === 'error' || profile.stale || style === null) {
    return <ListState kind="error" title="使い方のスタイルを確認できませんでした" onRetry={profile.reload} />
  }
  if (allowed) return <>{children}</>
  if (route.pastRestaurantReadable) {
    if (past.status === 'loading' || past.status === 'idle') return <ListState kind="loading" />
    if (past.status === 'error') return <ListState kind="error" title="飲食店だったころの予約があるか確認できませんでした" onRetry={past.retry} />
    if (past.has) {
      return (
        <>
          <div data-past-restaurant-notice="">
            <Notice tone="info" density="compact" role="status">
              {`いまのスタイルは${styleTerm(style, 'V01')}です。飲食店だったころの予約を確かめるために開いています。新しい予約はこの画面では入れられません。`}
            </Notice>
          </div>
          <NewBookingLock.Provider value={PAST_RESTAURANT_NEW_BOOKING_LOCK}>{children}</NewBookingLock.Provider>
        </>
      )
    }
  }
  // スタイルを選び切っていない店に「いまのスタイル」は無い。
  const current = route.requireSelected && profile.data?.styleSelected !== true ? null : style
  return <StyleUnavailableScreen route={route} current={current} />
}

/** 全店の一覧（`/restaurant-test/dashboard?view=stores`）。選んでいる店のスタイルではなく、全アカウントを見られる人か（統括と同じ条件）で決める。 */
export function AllStoresGate({ children }: { children: ReactNode }) {
  const { identity, failed, retry } = useStaffIdentityLoad()
  if (!identity) return failed ? <ListState kind="error" title="あなたの権限を確認できませんでした" onRetry={retry} /> : <ListState kind="loading" />
  if (identity.accountScope === 'all') return <>{children}</>
  return (
    <section className="rounded-card border border-hairline bg-canvas p-6 shadow-card-surface" data-all-stores-unavailable="">
      <ListState kind="forbidden" title="全店の一覧は使えません" description="全店の一覧は、すべてのアカウントを見られる人（統括）が使う画面です。" action={BACK} />
    </section>
  )
}
