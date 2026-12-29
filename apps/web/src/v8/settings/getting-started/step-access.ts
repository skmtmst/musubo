import {
  BOOKING_MENUS_KEY,
  BOOKING_SETTINGS_KEY,
  effectiveStaffEditKeys,
  hasDeliveryAccess,
  hasStaffAccess,
  type StaffAccessSubject,
  type StaffMember,
} from '@line-crm/shared'
import type { PermissionLockKind } from '@/components/shared/permission-lock'
import { MENU_SECTIONS, menuOwnerForScreen, type MenuItem } from '@/lib/menu'
import { readStaffIdentity } from '@/lib/staff-identity-state'
import { canAdministerRole, canManageRole } from '@/lib/staff-role'
import type { StepState } from './steps'

export type StepActionLockKind = Extract<PermissionLockKind, 'viewer' | 'manager' | 'tenantWide' | 'feature'>

export type StepAccessIdentity = Pick<
  StaffMember,
  'role' | 'accountScope' | 'hqRole' | 'readOnly' | 'roleBundle' | 'permissionKeys' | 'permissionViewKeys'
> | null | undefined

const MENU_ITEMS = MENU_SECTIONS.flatMap((section) => section.items)

const RESTAURANT_SETUP_PREFIXES = [
  '/restaurant-test/tables',
  '/restaurant-test/menu',
  '/restaurant-test/inventory',
  '/restaurant-test/line-followup',
] as const

function matchesPath(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`)
}

function parseStepHref(href: string): { pathname: string; search: string; hash: string; params: URLSearchParams } {
  const [withoutHash = '', hash = ''] = href.split('#')
  const [pathname = '/', search = ''] = withoutHash.split('?')
  return { pathname: pathname || '/', search, hash, params: new URLSearchParams(search) }
}

function menuItemsForStepPath(pathname: string, search: string): MenuItem[] {
  let path = pathname
  while (path !== '/') {
    const owners = menuOwnerForScreen(path, path === pathname ? search : '')
    const declared = owners?.flatMap((id) => MENU_ITEMS.filter((item) => item.id === id))
    if (declared?.length) return declared
    path = path.slice(0, path.lastIndexOf('/')) || '/'
  }
  let found: MenuItem | null = null
  for (const item of MENU_ITEMS) {
    const hit = item.href === '/' ? pathname === '/' : pathname === item.href || pathname.startsWith(`${item.href}/`)
    if (hit && (!found || item.href.length > found.href.length)) found = item
  }
  return found ? [found] : []
}

function isReadOnlyIdentity(role: string, identity: StepAccessIdentity): boolean {
  return Boolean(identity && identity.role === role && (identity.readOnly || identity.roleBundle === 'view_only'))
}

function isManagerAccess(role: string | null, identity: StepAccessIdentity): boolean {
  if (role === 'owner' || role === 'admin') return true
  if (identity) {
    return role === 'staff' && identity.role === 'staff' && identity.hqRole === 'operator'
      && !identity.readOnly && identity.roleBundle !== 'view_only'
  }
  return canManageRole(role)
}

function toAccessSubject(role: string, identity: StepAccessIdentity): StaffAccessSubject {
  if (identity && identity.role === role) {
    return {
      role: identity.role,
      hqRole: identity.hqRole,
      permissionKeys: effectiveStaffEditKeys(identity.permissionKeys ?? []),
      viewPermissionKeys: identity.permissionViewKeys,
      readOnly: Boolean(identity.readOnly || identity.roleBundle === 'view_only'),
    }
  }
  return {
    role,
    hqRole: null,
    permissionKeys: [],
    viewPermissionKeys: [],
    readOnly: role === 'viewer',
  }
}

/**
 * はじめの設定・はじめにやることの行き先が、現在の役割・所属・機能権限で開いて操作できるかを判定する。
 * Worker の認可（authMiddleware + requireRole / requirePermission / requireDeliveryAccess）と
 * 画面入口（ViewPermissionGate）の両方に合わせ、権限不足は隠さず灰色＋理由で止める。
 */
export function stepHrefLockKind(
  href: string | null | undefined,
  role: string | null,
  identity?: StepAccessIdentity,
): StepActionLockKind | null {
  if (!role) return null
  if (role === 'viewer') return 'viewer'

  const effectiveIdentity = identity !== undefined ? identity : readStaffIdentity()
  if (isReadOnlyIdentity(role, effectiveIdentity)) return 'viewer'
  if (!href) return null

  const adminOnly = canAdministerRole(role)
  const manager = isManagerAccess(role, effectiveIdentity)
  const subject = toAccessSubject(role, effectiveIdentity)
  const { pathname, search, hash, params } = parseStepHref(href)

  // Worker auth.ts で permissionForApiPath が無く isHqBusinessOperation も対象外の管理専用操作（owner/admin のみ）
  if (matchesPath(pathname, '/recipes') || pathname === '/settings' || matchesPath(pathname, '/staff')) {
    return adminOnly ? null : 'manager'
  }
  // LINE アカウント管理は統括スコープ必須かつ管理者（統括担当者含む）のみ
  if (matchesPath(pathname, '/accounts')) {
    if (effectiveIdentity?.accountScope === 'accounts') return 'tenantWide'
    return manager ? null : 'manager'
  }
  // 管理者以上（統括担当者含む）の requireRole('owner','admin') / edit(c) が必要な設定
  if (
    (pathname === '/' && (params.get('guide') === 'richMenu' || params.get('guide') === 'precheck'))
    || pathname === '/settings/google-hours'
    || (pathname === '/restaurant-test/google' && params.get('tab') === 'hours')
    || matchesPath(pathname, '/tags')
    || matchesPath(pathname, '/events')
    || matchesPath(pathname, '/ec-commerce')
    || RESTAURANT_SETUP_PREFIXES.some((prefix) => matchesPath(pathname, prefix))
  ) {
    return manager ? null : 'manager'
  }
  // 友だち追加時の配信（新規作成・公開）は Worker が requireDeliveryAccess('friendAdd', 'publish') を要求
  if (matchesPath(pathname, '/friend-add-settings')) {
    return hasDeliveryAccess(subject, 'friendAdd', 'publish') ? null : 'manager'
  }
  // シナリオの編集・テスト送信は Worker が requireDeliveryAccess('scenarios', 'edit' | 'test')
  // （'/scenarios' と 'scenario.definition.edit' の両方）を要求
  if (matchesPath(pathname, '/scenarios')) {
    return hasDeliveryAccess(subject, 'scenarios', 'test') ? null : 'feature'
  }
  // 予約設定（/booking/menus）：メニュー変更は '/booking/menus'、担当者・受付枠などの変更は
  // auth.ts の '/booking/bookings' ＋ route の 'booking.settings' ＋ 画面入口の '/booking/menus' 閲覧以上が必要
  if (matchesPath(pathname, '/booking/menus')) {
    const tab = params.get('tab')
    if (tab === 'payments') {
      return adminOnly ? null : 'manager'
    }
    if (tab && tab !== 'menus') {
      const canOpenScreen = hasStaffAccess(subject, BOOKING_MENUS_KEY, true)
      const canEditBookingSettings = hasStaffAccess(subject, '/booking/bookings', false)
        && hasStaffAccess(subject, BOOKING_SETTINGS_KEY, false)
      return canOpenScreen && canEditBookingSettings ? null : 'feature'
    }
    return hasStaffAccess(subject, BOOKING_MENUS_KEY, false) ? null : 'feature'
  }
  // 教室スタイルの会員管理（PUT /api/dashboard/style/members/:friendId）は
  // auth.ts の '/' ＋ route の edit(c, '/events') ＋ 友だち一覧閲覧が必要
  if (matchesPath(pathname, '/friends')) {
    const canRegisterMember = hasStaffAccess(subject, '/friends', true)
      && hasStaffAccess(subject, '/', false)
      && hasStaffAccess(subject, '/events', false)
    return canRegisterMember ? null : 'feature'
  }
  // 最初の1通の確認導線（ガイド・確認方法・QR）は、Worker の /api/getting-started/first-message/*
  // （auth.ts の '/getting-started' ＋ route の '/chats' または 'message.test.send'）と揃える
  if (
    (pathname === '/' && (params.get('guide') === 'firstMessage' || params.get('qr') === 'base'))
    || (pathname === '/getting-started' && hash === 'first-message')
  ) {
    const canRunFirstMessage = hasStaffAccess(subject, '/getting-started', false)
      && (hasStaffAccess(subject, '/chats', false) || hasStaffAccess(subject, 'message.test.send', false))
    return canRunFirstMessage ? null : 'feature'
  }
  if (role === 'staff' && !manager) {
    const items = menuItemsForStepPath(pathname, search)
    if (items.length > 0) {
      const allowed = items.some((item) => {
        if (item.required) return true
        const key = item.permissionKey ?? item.href
        return hasStaffAccess(subject, key, false)
      })
      if (!allowed) return 'feature'
    }
  }
  return null
}

/** 完了後の「ガイドをもう一度見る」の権限不足の種別を返す。押せる・権限未確認は null。 */
export function guideReviewLockKind(
  role: string | null,
  identity?: StepAccessIdentity,
): Extract<StepActionLockKind, 'viewer' | 'manager'> | null {
  if (!role) return null
  if (role === 'viewer') return 'viewer'
  const effectiveIdentity = identity !== undefined ? identity : readStaffIdentity()
  if (isReadOnlyIdentity(role, effectiveIdentity)) return 'viewer'
  return isManagerAccess(role, effectiveIdentity) ? null : 'manager'
}

/** 1段の権限不足の種別を返す。押せる段・権限未確認は null。 */
export function stepActionLockKind(
  step: { key: string; state: StepState; href?: string | null },
  role: string | null,
  identity?: StepAccessIdentity,
): StepActionLockKind | null {
  if (!role) return null
  if (role === 'viewer') return 'viewer'
  const effectiveIdentity = identity !== undefined ? identity : readStaffIdentity()
  if (isReadOnlyIdentity(role, effectiveIdentity)) return 'viewer'
  const byHref = stepHrefLockKind(step.href, role, effectiveIdentity)
  if (byHref) return byHref
  if (step.state !== 'forbidden') return null
  if (step.key === 'accounts') {
    if (effectiveIdentity?.accountScope === 'accounts') return 'tenantWide'
    if (!isManagerAccess(role, effectiveIdentity)) return 'manager'
  }
  if (step.key === 'featureSet' && !canAdministerRole(role)) {
    return 'manager'
  }
  if ((step.key === 'hours' || step.key === 'richMenu' || step.key === 'followup' || step.key === 'precheck') && !isManagerAccess(role, effectiveIdentity)) {
    return 'manager'
  }
  return 'feature'
}
