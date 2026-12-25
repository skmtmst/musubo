/**
 * 店舗を選ばなくても扱える画面の正本。
 *
 * ここに無い画面はすべて店舗単位として扱う。新しい画面を追加したときに
 * 判定漏れでデータが見えることがないよう、fail closed にしている。
 */
export const ACCOUNT_INDEPENDENT_ROUTE_PREFIXES = [
  '/hq',
  '/login',
  '/staff',
  '/settings',
  '/emergency',
  '/health',
  '/accounts',
  '/restaurant-test/stores',
  '/restaurant-test/terms',
] as const

export function isAccountIndependentRoute(pathname: string): boolean {
  return ACCOUNT_INDEPENDENT_ROUTE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  )
}

export type StoreRouteDecision = 'show' | 'wait' | 'block-unselected'

export function decideStoreRoute(
  pathname: string,
  loading: boolean,
  selectedAccountId: string | null,
): StoreRouteDecision {
  if (isAccountIndependentRoute(pathname)) return 'show'
  if (loading) return 'wait'
  if (!selectedAccountId) return 'block-unselected'
  return 'show'
}

/**
 * 店舗未選択の案内で名指しする、元の一覧のアカウント。
 * 一覧から開いた詳細は URL に `returnAccount`（開いたときに選んでいたアカウント）を持つ。
 * URL の値はそのまま信じず、今の人が見られるアカウントに入っているときだけ返す。
 */
export function returnAccountTarget<T extends { id: string }>(location: string, accounts: readonly T[]): T | null {
  if (!location) return null
  try {
    const id = new URL(location, 'https://local.invalid').searchParams.get('returnAccount')
    return id ? accounts.find((account) => account.id === id) ?? null : null
  } catch {
    return null
  }
}

/** 店舗未選択の予約詳細で、サーバーへ所属店を問い合わせる対象の予約ID。 */
export function bookingDetailLookupId(pathname: string | null, location: string): string | null {
  if (pathname !== '/booking/bookings/detail' || !location) return null
  try {
    const id = new URL(location, 'https://local.invalid').searchParams.get('id')?.trim() ?? ''
    return id || null
  } catch {
    return null
  }
}
