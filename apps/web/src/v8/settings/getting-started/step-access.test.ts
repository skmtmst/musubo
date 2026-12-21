import { describe, expect, it } from 'vitest'
import { BOOKING_MENUS_KEY, BOOKING_SETTINGS_KEY, scopeLevelsToKeys } from '@line-crm/shared'
import { stepActionLockKind, stepHrefLockKind, type StepAccessIdentity } from './step-access'

const staffBase: NonNullable<StepAccessIdentity> = {
  role: 'staff',
  accountScope: 'all',
  readOnly: false,
  permissionKeys: ['/tags'],
  permissionViewKeys: [],
}

const hqOperator: NonNullable<StepAccessIdentity> = {
  role: 'staff',
  hqRole: 'operator',
  accountScope: 'all',
  readOnly: false,
  permissionKeys: [],
  permissionViewKeys: [],
}

describe('はじめの設定・はじめにやることの導線権限判定（Worker 認可との一致）', () => {
  it('owner/admin 専用（auth.ts で統括担当者も 403）の行き先は staff と hqRole=operator を manager で止める', () => {
    for (const href of ['/recipes', '/recipes/clone', '/settings', '/settings?tab=features', '/staff', '/booking/menus?tab=payments']) {
      expect(stepHrefLockKind(href, 'staff', staffBase), `staff ${href}`).toBe('manager')
      expect(stepHrefLockKind(href, 'staff', hqOperator), `hqOperator ${href}`).toBe('manager')
      expect(stepHrefLockKind(href, 'admin', { role: 'admin', accountScope: 'all', readOnly: false }), `admin ${href}`).toBeNull()
      expect(stepHrefLockKind(href, 'owner', { role: 'owner', accountScope: 'all', readOnly: false }), `owner ${href}`).toBeNull()
    }
  })

  it('requireRole(owner, admin) かつ業務 API の行き先は通常 staff（機能鍵あり含む）を manager で止め、統括担当者と管理者以上は許可する', () => {
    const staffWithAllMenuKeys: NonNullable<StepAccessIdentity> = {
      ...staffBase,
      permissionKeys: [
        '/tags',
        '/friend-add-settings',
        '/restaurant-test/tables',
        '/restaurant-test/menu',
        '/restaurant-test/inventory',
        '/restaurant-test/line-followup',
        '/events',
        '/ec-commerce',
      ],
    }
    for (const href of [
      '/accounts',
      '/?guide=richMenu',
      '/settings/google-hours',
      '/restaurant-test/google?tab=hours',
      '/tags?tab=tags',
      '/friend-add-settings',
      '/restaurant-test/tables',
      '/restaurant-test/menu',
      '/restaurant-test/inventory',
      '/restaurant-test/line-followup',
      '/events',
      '/ec-commerce',
    ]) {
      expect(stepHrefLockKind(href, 'staff', staffWithAllMenuKeys), `staff ${href}`).toBe('manager')
      expect(stepHrefLockKind(href, 'staff', hqOperator), `hqOperator ${href}`).toBeNull()
      expect(stepHrefLockKind(href, 'admin', { role: 'admin', accountScope: 'all', readOnly: false }), `admin ${href}`).toBeNull()
    }
  })

  it('店舗限定の管理者にはアカウント管理を tenantWide で止め、レシピや機能設定は許可する', () => {
    const scopedAdmin: NonNullable<StepAccessIdentity> = {
      role: 'admin',
      accountScope: 'accounts',
      readOnly: false,
    }
    expect(stepHrefLockKind('/accounts', 'admin', scopedAdmin)).toBe('tenantWide')
    expect(stepHrefLockKind('/recipes', 'admin', scopedAdmin)).toBeNull()
    expect(stepHrefLockKind('/settings?tab=features', 'admin', scopedAdmin)).toBeNull()
    expect(stepHrefLockKind('/settings/google-hours', 'admin', scopedAdmin)).toBeNull()
  })

  it('シナリオの編集・テスト送信（/scenarios）は /scenarios と scenario.definition.edit の両方が揃った担当者だけ許可する', () => {
    // 画面鍵 '/scenarios' だけでは Worker の requireDeliveryAccess('scenarios', 'test') が 403
    expect(stepHrefLockKind('/scenarios', 'staff', { ...staffBase, permissionKeys: ['/scenarios'] })).toBe('feature')
    // 操作鍵 'scenario.definition.edit' だけでも '/scenarios' が無く 403
    expect(stepHrefLockKind('/scenarios', 'staff', { ...staffBase, permissionKeys: ['scenario.definition.edit'] })).toBe('feature')
    // 閲覧鍵だけでは不可
    expect(stepHrefLockKind('/scenarios', 'staff', {
      ...staffBase,
      permissionKeys: [],
      permissionViewKeys: ['/scenarios', 'scenario.definition.edit'],
    })).toBe('feature')
    // 両方あれば許可
    expect(stepHrefLockKind('/scenarios', 'staff', {
      ...staffBase,
      permissionKeys: ['/scenarios', 'scenario.definition.edit'],
    })).toBeNull()
    // 配信束（delivery=edit）でも effectiveStaffEditKeys で展開されて許可
    const deliveryEdit = scopeLevelsToKeys({ delivery: 'edit' }).edit
    expect(stepHrefLockKind('/scenarios', 'staff', { ...staffBase, permissionKeys: deliveryEdit })).toBeNull()
    // 統括担当者・管理者も許可
    expect(stepHrefLockKind('/scenarios', 'staff', hqOperator)).toBeNull()
  })

  it('予約設定（/booking/menus）はメニュー編集と担当者・受付枠設定で必要な権限の組み合わせを分けて判定する', () => {
    // メニュー編集（/booking/menus）は '/booking/menus' の編集鍵が必要
    expect(stepHrefLockKind('/booking/menus', 'staff', staffBase)).toBe('feature')
    expect(stepHrefLockKind('/booking/menus', 'staff', {
      ...staffBase,
      permissionKeys: [],
      permissionViewKeys: [BOOKING_MENUS_KEY],
    })).toBe('feature')
    expect(stepHrefLockKind('/booking/menus', 'staff', {
      ...staffBase,
      permissionKeys: [BOOKING_MENUS_KEY],
    })).toBeNull()

    // 担当者（?tab=staff）・受付枠（?tab=hours）は '/booking/menus' だけでは不可（booking.settings と /booking/bookings が必要）
    for (const href of ['/booking/menus?tab=staff', '/booking/menus?tab=hours']) {
      expect(stepHrefLockKind(href, 'staff', { ...staffBase, permissionKeys: [BOOKING_MENUS_KEY] }), `menus only ${href}`).toBe('feature')
      expect(stepHrefLockKind(href, 'staff', { ...staffBase, permissionKeys: [BOOKING_SETTINGS_KEY] }), `settings only ${href}`).toBe('feature')
      expect(stepHrefLockKind(href, 'staff', { ...staffBase, permissionKeys: [BOOKING_MENUS_KEY, BOOKING_SETTINGS_KEY] }), `missing bookings ${href}`).toBe('feature')
      expect(stepHrefLockKind(href, 'staff', { ...staffBase, permissionKeys: ['/booking/bookings', BOOKING_SETTINGS_KEY] }), `missing menu view ${href}`).toBe('feature')
      expect(stepHrefLockKind(href, 'staff', {
        ...staffBase,
        permissionKeys: ['/booking/bookings', BOOKING_SETTINGS_KEY],
        permissionViewKeys: [BOOKING_MENUS_KEY],
      }), `view menu + edit bookings/settings ${href}`).toBeNull()
      expect(stepHrefLockKind(href, 'staff', {
        ...staffBase,
        permissionKeys: [BOOKING_MENUS_KEY, '/booking/bookings', BOOKING_SETTINGS_KEY],
      }), `all edit ${href}`).toBeNull()
      expect(stepHrefLockKind(href, 'staff', hqOperator), `hqOperator ${href}`).toBeNull()
    }
  })

  it('教室の会員登録（/friends）と最初の1通の確認（qr=base / guide=firstMessage）も Worker の権限条件で判定する', () => {
    // /friends（PUT /api/dashboard/style/members/:friendId）は /friends 閲覧 + '/' 編集 + '/events' 編集が必要
    expect(stepHrefLockKind('/friends', 'staff', { ...staffBase, permissionKeys: ['/friends'] })).toBe('feature')
    expect(stepHrefLockKind('/friends', 'staff', { ...staffBase, permissionKeys: ['/friends', '/events'] })).toBe('feature')
    expect(stepHrefLockKind('/friends', 'staff', {
      ...staffBase,
      permissionKeys: ['/', '/events'],
      permissionViewKeys: ['/friends'],
    })).toBeNull()

    // 最初の1通の確認（標準 /getting-started#first-message・/?qr=base、飲食 /?guide=firstMessage）は
    // いずれも auth.ts の '/getting-started' と route の ('/chats' または 'message.test.send') が必要
    for (const href of ['/getting-started#first-message', '/?qr=base', '/?guide=firstMessage']) {
      expect(stepHrefLockKind(href, 'staff', staffBase), `none ${href}`).toBe('feature')
      expect(stepHrefLockKind(href, 'staff', { ...staffBase, permissionKeys: ['/chats'] }), `chats only ${href}`).toBe('feature')
      expect(stepHrefLockKind(href, 'staff', { ...staffBase, permissionKeys: ['message.test.send'] }), `test.send only ${href}`).toBe('feature')
      expect(stepHrefLockKind(href, 'staff', { ...staffBase, permissionKeys: ['/getting-started'] }), `getting-started only ${href}`).toBe('feature')
      expect(stepHrefLockKind(href, 'staff', {
        ...staffBase,
        permissionKeys: [],
        permissionViewKeys: ['/getting-started', '/chats'],
      }), `view only ${href}`).toBe('feature')
      expect(stepHrefLockKind(href, 'staff', { ...staffBase, permissionKeys: ['/getting-started', '/chats'] }), `getting-started + chats ${href}`).toBeNull()
      expect(stepHrefLockKind(href, 'staff', { ...staffBase, permissionKeys: ['/getting-started', 'message.test.send'] }), `getting-started + test.send ${href}`).toBeNull()
      expect(stepHrefLockKind(href, 'staff', hqOperator), `hqOperator ${href}`).toBeNull()
    }
  })

  it('閲覧のみ（role=viewer / readOnly / view_only）は viewer、未確認は null、forbidden 段のフォールバック種別も一致する', () => {
    expect(stepHrefLockKind('/recipes', 'viewer', { ...staffBase, role: 'viewer', readOnly: true })).toBe('viewer')
    expect(stepHrefLockKind('/scenarios', 'staff', { ...staffBase, readOnly: true, permissionKeys: ['/scenarios', 'scenario.definition.edit'] })).toBe('viewer')
    expect(stepHrefLockKind('/scenarios', 'staff', { ...staffBase, roleBundle: 'view_only', permissionKeys: ['/scenarios', 'scenario.definition.edit'] })).toBe('viewer')
    expect(stepHrefLockKind('/recipes', null, null)).toBeNull()
    expect(stepActionLockKind({ key: 'accounts', state: 'forbidden', href: null }, 'staff', staffBase)).toBe('manager')
    expect(stepActionLockKind({ key: 'featureSet', state: 'forbidden', href: null }, 'staff', hqOperator)).toBe('manager')
    expect(stepActionLockKind({ key: 'followup', state: 'forbidden', href: null }, 'staff', staffBase)).toBe('manager')
  })
})
