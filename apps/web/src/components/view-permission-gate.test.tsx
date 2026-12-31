// @vitest-environment happy-dom
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StaffMember } from '@/lib/api'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'

const nav = vi.hoisted(() => ({ path: '/broadcasts', search: '', me: vi.fn(), accountMount: vi.fn(), preinit: vi.fn() }))
vi.mock('react-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom')>()
  return { ...actual, preinit: nav.preinit }
})
vi.mock('@/lib/api', () => ({ api: { staff: { me: nav.me } } }))
vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(), usePathname: () => nav.path, useSearchParams: () => new URLSearchParams(nav.search) }))

import { forgetSessionSnapshot, rememberSessionSnapshot } from '@/lib/session-snapshot'
vi.mock('@/app/accounts/migration', () => ({ default: () => <p>UID移行</p> }))
vi.mock('@/v8/settings/accounts/accounts', () => ({ default: function AccountList() { React.useEffect(nav.accountMount, []); return <p>アカウント一覧</p> } }))
import AccountsPage from '@/app/accounts/page'
import ViewPermissionGate, { menuItemForPath } from './view-permission-gate'

beforeEach(() => { forgetStaffIdentity(); forgetSessionSnapshot(); nav.path = '/broadcasts'; nav.search = ''; nav.accountMount.mockReset(); nav.preinit.mockReset(); nav.me.mockReset().mockResolvedValue({ success: false, error: 'unavailable' }) })
afterEach(() => { cleanup(); forgetStaffIdentity(); forgetSessionSnapshot(); window.localStorage.clear() })

const gate = () => render(<ViewPermissionGate><p>一覧の中身</p></ViewPermissionGate>)
const signIn = (identity: Partial<StaffMember>) => {
  window.localStorage.setItem('lh_staff_role', String(identity.role))
  rememberStaffIdentity(identity as StaffMember)
}

describe('メニューに無い画面を URL で開いた時', () => {
  it('見られる鍵の無い担当者には中身を出さず、権限が無いことと［ダッシュボードへ］だけを出す', () => {
    signIn({ role: 'staff', permissionKeys: [], permissionViewKeys: [] } as Partial<StaffMember>)
    gate()
    expect(screen.queryByText('一覧の中身')).toBeNull()
    expect(screen.getByText('この画面を見る権限がありません')).toBeTruthy()
    expect(screen.getByRole('link', { name: /ダッシュボードへ/ }).getAttribute('href')).toBe('/')
    expect(screen.queryByRole('button', { name: /もう一度読み込む/ })).toBeNull()
  })

  it('見られる鍵か変えられる鍵があれば中身を出す（閲覧のみの見る鍵も同じ）', () => {
    signIn({ role: 'staff', readOnly: true, roleBundle: 'view_only', permissionKeys: [], permissionViewKeys: ['/broadcasts'] } as Partial<StaffMember>)
    gate()
    expect(screen.getByText('一覧の中身')).toBeTruthy()
  })

  it('オーナーと必須の項目は通し、担当者にはメニューに無い道筋を拒む', () => {
    signIn({ role: 'owner' } as Partial<StaffMember>)
    gate()
    expect(screen.getByText('一覧の中身')).toBeTruthy()
    cleanup(); forgetStaffIdentity()
    signIn({ role: 'staff', permissionKeys: [], permissionViewKeys: [] } as Partial<StaffMember>)
    nav.path = '/no-such-menu'
    gate()
    expect(screen.getByText('この画面を見る権限がありません')).toBeTruthy()
    expect(screen.queryByText('一覧の中身')).toBeNull()
  })

  it('いちばん長く一致するメニューの項目で決める', () => {
    expect(menuItemForPath('/broadcasts/new')?.href).toBe('/broadcasts')
    expect(menuItemForPath('/contents/vars/edit')?.href).toBe('/contents/vars')
    expect(menuItemForPath('/')?.href).toBe('/')
  })
})

it.each([
  ['/common-actions', '/automations'],
  ['/common-actions/edit', '/automations'],
  ['/common-actions/versions/detail', '/automations'],
  ['/affiliate-offers/new', '/conversions?tab=affiliates'],
  ['/affiliate-offers/edit/detail', '/conversions?tab=affiliates'],
  ['/booking/staff/new', '/booking/menus'],
])('別名 %s は所属機能 %s の見る鍵を確かめ、拒否時は子の処理を始めない', (path, key) => {
  nav.path = path
  const mounted = vi.fn()
  function Probe() { React.useEffect(mounted, []); return <p>読めた中身</p> }
  signIn({ role: 'staff', permissionKeys: [], permissionViewKeys: [] })
  const view = render(<ViewPermissionGate><Probe /></ViewPermissionGate>)
  expect(screen.getByText('この画面を見る権限がありません')).toBeTruthy()
  expect(mounted).not.toHaveBeenCalled()
  act(() => { signIn({ role: 'staff', permissionKeys: /\/(?:new|create)(?:\/|$)/.test(path) ? [key] : [], permissionViewKeys: [key] }) })
  view.rerender(<ViewPermissionGate><Probe /></ViewPermissionGate>)
  expect(screen.getByText('読めた中身')).toBeTruthy()
  expect(mounted).toHaveBeenCalledTimes(1)
})

it('別名のクエリは所属先の鍵で判断し、必須メニューの迂回を許さない', () => {
  nav.path = '/accounts'; nav.search = 'tab=migration&from=sidebar'
  signIn({ role: 'staff', accountScope: 'all', permissionKeys: [], permissionViewKeys: ['/friends'] })
  gate()
  expect(screen.getByText('一覧の中身')).toBeTruthy()
  cleanup()
  nav.path = '/staff'; nav.search = ''
  signIn({ role: 'staff', permissionKeys: [], permissionViewKeys: ['/friends'] })
  gate()
  expect(screen.getByText('この画面を見る権限がありません')).toBeTruthy()
})

it('本人の勤務は本人用の鍵で開き、管理者は予約設定の所属として開く', () => {
  nav.path = '/booking/staff/shifts'
  signIn({ role: 'staff', permissionKeys: [], permissionViewKeys: ['booking.staff.own'] })
  gate()
  expect(screen.getByText('一覧の中身')).toBeTruthy()
  cleanup()
  signIn({ role: 'admin' })
  gate()
  expect(screen.getByText('一覧の中身')).toBeTruthy()
})

it.each(['owner', 'admin', 'staff'] as const)('役割 %s の閲覧のみの束は作成画面をマウントせず、見る画面は読める', role => {
  nav.path = '/broadcasts/new'
  const mounted = vi.fn()
  function Draft() { React.useEffect(mounted, []); return <p>下書き作成</p> }
  signIn({ role, readOnly: true, roleBundle: 'view_only', permissionViewKeys: ['/broadcasts'] })
  const view = render(<ViewPermissionGate><Draft /></ViewPermissionGate>)
  expect(screen.getByText('閲覧のみのため、ここでは作れません')).toBeTruthy()
  expect(mounted).not.toHaveBeenCalled()
  nav.path = '/broadcasts'
  view.rerender(<ViewPermissionGate><Draft /></ViewPermissionGate>)
  expect(mounted).toHaveBeenCalledTimes(1)
})

it('権限未確定・読込失敗では作成の副作用を始めず、再読込で許可を確認してから始める', async () => {
  nav.path = '/broadcasts/new'
  let resolve!: (value: unknown) => void
  nav.me.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  const mounted = vi.fn()
  function Draft() { React.useEffect(mounted, []); return <p>下書き作成</p> }
  render(<ViewPermissionGate><Draft /></ViewPermissionGate>)
  expect(screen.getByLabelText('読み込んでいます').getAttribute('aria-busy')).toBe('true')
  expect(screen.queryByText(/権限/)).toBeNull()
  expect(mounted).not.toHaveBeenCalled()
  await act(async () => { await Promise.resolve(); resolve({ success: false, error: 'unavailable' }) })
  expect(await screen.findByText('読み込めませんでした')).toBeTruthy()
  expect(mounted).not.toHaveBeenCalled()
  nav.me.mockResolvedValueOnce({ success: true, data: { role: 'owner' } })
  fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
  await waitFor(() => expect(mounted).toHaveBeenCalledTimes(1))
  expect(nav.me).toHaveBeenCalledTimes(2)
})

it('閲覧の代理ログインはオーナーでも作成を始めず、見る画面と書込への切替は許可する', () => {
  nav.path = '/broadcasts/new'
  signIn({ role: 'owner' })
  rememberSessionSnapshot({ impersonation: { mode: 'read' } } as unknown as Parameters<typeof rememberSessionSnapshot>[0])
  const mounted = vi.fn()
  function Draft() { React.useEffect(mounted, []); return <p>下書き作成</p> }
  const view = render(<ViewPermissionGate><Draft /></ViewPermissionGate>)
  expect(screen.getByText('代理ログイン（閲覧）中のため、ここでは作れません')).toBeTruthy()
  expect(mounted).not.toHaveBeenCalled()
  act(() => { rememberSessionSnapshot({ impersonation: { mode: 'write' } } as unknown as Parameters<typeof rememberSessionSnapshot>[0]) })
  expect(mounted).toHaveBeenCalledTimes(1)
  nav.path = '/broadcasts'
  act(() => { rememberSessionSnapshot({ impersonation: { mode: 'read' } } as unknown as Parameters<typeof rememberSessionSnapshot>[0]) })
  view.rerender(<ViewPermissionGate><Draft /></ViewPermissionGate>)
  expect(screen.getByText('下書き作成')).toBeTruthy()
})


it('見るだけの機能鍵を持つ担当者は一覧を読めても作成の副作用を始めない', () => {
  nav.path = '/common-actions/new'
  signIn({ role: 'staff', permissionKeys: [], permissionViewKeys: ['/automations'] })
  const mounted = vi.fn()
  function Draft() { React.useEffect(mounted, []); return <p>下書き作成</p> }
  const view = render(<ViewPermissionGate><Draft /></ViewPermissionGate>)
  expect(screen.getByText('この画面を変える権限がありません')).toBeTruthy()
  expect(mounted).not.toHaveBeenCalled()
  nav.path = '/common-actions'
  view.rerender(<ViewPermissionGate><Draft /></ViewPermissionGate>)
  expect(mounted).toHaveBeenCalledTimes(1)
})


it('別画面のクエリを付けても担当者用でないアカウント詳細を開けない', () => {
  nav.path = '/accounts/detail'; nav.search = 'tab=migration'
  signIn({ role: 'staff', permissionKeys: ['/friends'], permissionViewKeys: ['/friends'] })
  gate()
  expect(screen.getByText('この画面を見る権限がありません')).toBeTruthy()
  expect(screen.queryByText('一覧の中身')).toBeNull()
})

it('UID移行からURLのタブを外すとアカウント一覧はマウントせず、移行へ戻れば再び読める', () => {
  nav.path = '/accounts'; nav.search = 'tab=migration'
  signIn({ role: 'staff', accountScope: 'all', permissionKeys: [], permissionViewKeys: ['/friends'] })
  const view = render(<ViewPermissionGate><AccountsPage /></ViewPermissionGate>)
  expect(screen.getByText('UID移行')).toBeTruthy()
  nav.search = ''
  view.rerender(<ViewPermissionGate><AccountsPage /></ViewPermissionGate>)
  expect(screen.getByText('この画面を見る権限がありません')).toBeTruthy()
  expect(nav.accountMount).not.toHaveBeenCalled()
  nav.search = 'tab=migration'
  view.rerender(<ViewPermissionGate><AccountsPage /></ViewPermissionGate>)
  expect(screen.getByText('UID移行')).toBeTruthy()
})

it.each([
  { role: 'staff', permissionKeys: ['/removed-feature'], permissionViewKeys: ['/removed-feature'] },
  { role: 'viewer' },
  { role: 'owner', readOnly: true },
  { role: 'admin', roleBundle: 'view_only' },
] satisfies Partial<StaffMember>[])('メニューから外れた道筋は役割 $role でも鍵の文字だけで許可せず、子を始めない', identity => {
  signIn(identity)
  const mounted = vi.fn()
  function Probe() { React.useEffect(mounted, []); return <p>未登録の中身</p> }
  nav.path = '/removed-feature'
  const view = render(<ViewPermissionGate><Probe /></ViewPermissionGate>)
  for (const path of ['/removed-feature', '/removed-feature/detail', '/removed-feature/new']) {
    nav.path = path
    view.rerender(<ViewPermissionGate><Probe /></ViewPermissionGate>)
    expect(screen.getByText('この画面を見る権限がありません')).toBeTruthy()
    expect(screen.queryByText('未登録の中身')).toBeNull()
    expect(mounted).not.toHaveBeenCalled()
  }
})

it.each(['owner', 'admin'] as const)('制限のない %s はメニューに無い道筋でも従来どおり中身を読める', role => {
  nav.path = '/removed-feature'
  signIn({ role })
  gate()
  expect(screen.getByText('一覧の中身')).toBeTruthy()
  expect(screen.queryByText('この画面を見る権限がありません')).toBeNull()
})

it('担当者の必須メニューと、見る鍵がある親項目の下の画面は閉じない', () => {
  signIn({ role: 'staff', permissionKeys: [], permissionViewKeys: ['/broadcasts'] })
  nav.path = '/friends'
  const view = gate()
  expect(screen.getByText('一覧の中身')).toBeTruthy()
  nav.path = '/broadcasts/detail'
  view.rerender(<ViewPermissionGate><p>一覧の中身</p></ViewPermissionGate>)
  expect(screen.getByText('一覧の中身')).toBeTruthy()
  expect(screen.queryByText('この画面を見る権限がありません')).toBeNull()
})

it.each(['/notifications', '/updates', '/support', '/restaurant-test', '/restaurant-test/stores', '/scoring', '/scoring/new'])('明示した本人用・転送の入口 %s は鍵なしでも通すが、未登録の子は通さない', path => {
  nav.path = path
  signIn({ role: 'staff', accountScope: 'all', permissionKeys: [], permissionViewKeys: [] })
  const view = gate()
  expect(screen.getByText('一覧の中身')).toBeTruthy()
  nav.path = path + '/unknown-child'
  view.rerender(<ViewPermissionGate><p>一覧の中身</p></ViewPermissionGate>)
  expect(screen.getByText('この画面を見る権限がありません')).toBeTruthy()
  expect(screen.queryByText('一覧の中身')).toBeNull()
})

it.each([
  ['/health', '/health'],
  ['/booking/passes/new', '/booking/bookings'],
  ['/booking/sales', '/booking/bookings'],
  ['/restaurant-test/approvals', '/restaurant-test/menu'],
  ['/restaurant-test/dashboard', '/'],
  ['/restaurant-test/organization', '/hq'],
])('メニューの外の %s も指定された %s の鍵だけで読み、作成には編集の鍵が要る', (path, key) => {
  nav.path = path
  const mounted = vi.fn()
  function Probe() { React.useEffect(mounted, []); return <p>機能の中身</p> }
  signIn({ role: 'staff', accountScope: 'all', permissionKeys: [], permissionViewKeys: ['/friends'] })
  const view = render(<ViewPermissionGate><Probe /></ViewPermissionGate>)
  expect(screen.getByText('この画面を見る権限がありません')).toBeTruthy()
  expect(mounted).not.toHaveBeenCalled()
  act(() => { signIn({ role: 'staff', accountScope: 'all', permissionKeys: [], permissionViewKeys: [key] }) })
  if (path.endsWith('/new')) {
    expect(screen.getByText('この画面を変える権限がありません')).toBeTruthy()
    expect(mounted).not.toHaveBeenCalled()
  } else expect(mounted).toHaveBeenCalledTimes(1)
  act(() => { signIn({ role: 'staff', accountScope: 'all', permissionKeys: [key], permissionViewKeys: [] }) })
  view.rerender(<ViewPermissionGate><Probe /></ViewPermissionGate>)
  expect(screen.getByText('機能の中身')).toBeTruthy()
  expect(mounted).toHaveBeenCalledTimes(1)
})

it.each(['owner', 'admin'] as const)('閲覧のみにした %s でも統括のアカウント一覧の閲覧は保つ', role => {
  nav.path = '/accounts'
  signIn({ role, readOnly: true, accountScope: 'all' })
  gate()
  expect(screen.getByText('一覧の中身')).toBeTruthy()
})

it.each(['/accounts', '/accounts/detail', '/accounts/new', '/accounts/handover'])('店舗内で作成された管理者は %s を直接開いても中身を開始しない', path => {
  nav.path = path
  nav.search = path === '/accounts' ? 'tab=migration' : ''
  signIn({ role: 'admin', accountScope: 'accounts', permissionKeys: ['/accounts'], permissionViewKeys: ['/accounts'] })
  const mounted = vi.fn()
  function Directory() { React.useEffect(mounted, []); return <p>アカウント管理</p> }
  render(<ViewPermissionGate><Directory /></ViewPermissionGate>)
  expect(screen.getByText('LINEアカウントの管理は統括のメンバーが行います。')).toBeTruthy()
  expect(screen.queryByText('アカウント管理')).toBeNull()
  expect(mounted).not.toHaveBeenCalled()
})

it('統括に所属する管理者はLINEアカウント一覧を開ける', () => {
  nav.path = '/accounts'
  signIn({ role: 'admin', accountScope: 'all' })
  gate()
  expect(screen.getByText('一覧の中身')).toBeTruthy()
})

it('自動で改訂下書きを作る入口だけは事前に止め、保存済み下書きの閲覧は維持する', () => {
  nav.path = '/automations/drafts'; nav.search = 'automationId=a1'
  signIn({ role: 'owner' })
  rememberSessionSnapshot({ impersonation: { mode: 'read' } } as unknown as Parameters<typeof rememberSessionSnapshot>[0])
  const mounted = vi.fn()
  function Editor() { React.useEffect(mounted, []); return <p>下書き編集</p> }
  const view = render(<ViewPermissionGate><Editor /></ViewPermissionGate>)
  expect(screen.getByText('代理ログイン（閲覧）中のため、ここでは変えられません')).toBeTruthy()
  expect(mounted).not.toHaveBeenCalled()
  nav.search = 'id=d1'
  view.rerender(<ViewPermissionGate><Editor /></ViewPermissionGate>)
  expect(screen.getByText('下書き編集')).toBeTruthy()
  expect(mounted).toHaveBeenCalledTimes(1)
})

it('紹介の別名URLを、別機能のconversionsキーだけで許可しない', () => {
  nav.path = '/affiliate-offers'
  signIn({ role: 'staff', permissionKeys: ['/conversions'], permissionViewKeys: ['/conversions'] })
  gate()
  expect(screen.getByText('この画面を見る権限がありません')).toBeTruthy()
  expect(screen.queryByText('一覧の中身')).toBeNull()
})

it('サーバー描画では手元に権限が残っていても、確定前の子を描画しない', () => {
  signIn({ role: 'owner' })
  const child = vi.fn(() => <p>確定前の本文</p>)
  const html = renderToStaticMarkup(<ViewPermissionGate>{React.createElement(child)}</ViewPermissionGate>)
  expect(html).not.toContain('確定前の本文')
  expect(child).not.toHaveBeenCalled()
  expect(nav.me).not.toHaveBeenCalled()
})

it('権限確認中も子を開始しないまま初期HTMLの画面用CSSだけを先行初期化する', () => {
  nav.path = '/tags'
  nav.me.mockImplementationOnce(() => new Promise(() => {}))
  const happy = (window as Window & { happyDOM?: { settings: { disableCSSFileLoading: boolean } } }).happyDOM
  const existing = document.createElement('link')
  existing.setAttribute('rel', 'stylesheet')
  existing.setAttribute('href', '/_next/static/css/already-loaded.css')
  const preload = document.createElement('link')
  preload.setAttribute('rel', 'preload')
  preload.setAttribute('as', 'style')
  preload.setAttribute('href', '/_next/static/css/from-preload.css')
  if (happy) happy.settings.disableCSSFileLoading = true
  try {
    document.head.append(existing, preload)
  } finally {
    if (happy) happy.settings.disableCSSFileLoading = false
  }
  const win = window as Window & { __next_f?: unknown[] }
  const previousFlight = win.__next_f
  win.__next_f = [
    [1, ':HL["/_next/static/css/already-loaded.css","style"]\n["$","link","0",{"rel":"stylesheet","href":"/_next/static/css/from-flight.css","precedence":"next"}]'],
  ]
  const mounted = vi.fn()
  function TagsBody() { React.useEffect(mounted, []); return <p>タグ本文</p> }
  try {
    render(<ViewPermissionGate><TagsBody /></ViewPermissionGate>)
    expect(mounted).not.toHaveBeenCalled()
    expect(nav.preinit.mock.calls).toEqual([
      ['/_next/static/css/from-preload.css', { as: 'style', precedence: 'next' }],
      ['/_next/static/css/from-flight.css', { as: 'style', precedence: 'next' }],
    ])
  } finally {
    win.__next_f = previousFlight
    existing.remove()
    preload.remove()
  }
})

it.each([
  ['/restaurant-test/inventory', true],
  ['/restaurant-test/reservations', true],
  ['/restaurant-test/menu', false],
] as const)('他サイトを閉じる作業の画面は、%s の鍵で開けるか：%s', (key, opens) => {
  nav.path = '/restaurant-test/close-tasks'
  signIn({ role: 'staff', accountScope: 'all', permissionKeys: [key], permissionViewKeys: [] })
  gate()
  expect(screen.queryByText('一覧の中身') !== null).toBe(opens)
  expect(screen.queryByText('この画面を見る権限がありません') === null).toBe(opens)
})

describe('統括の料金・利用開始画面での権限と代理閲覧の案内', () => {
  it.each([
    '/hq/billing/payment-recovery',
    '/hq/billing/line-addition',
    '/hq/billing/last-line-end',
    '/hq/billing/resume',
    '/hq/onboarding/pricing',
    '/hq/onboarding/card',
    '/hq/onboarding/quotes',
  ])('運営の代理閲覧中は %s で子を開始せず、書き込みへ切り替える案内を出す', path => {
    nav.path = path
    signIn({ role: 'owner', readOnly: true, accountScope: 'all' })
    rememberSessionSnapshot({ impersonation: { mode: 'read' } } as unknown as Parameters<typeof rememberSessionSnapshot>[0])
    const mounted = vi.fn()
    function Probe() { React.useEffect(mounted, []); return <p>課金の本文</p> }
    render(<ViewPermissionGate><Probe /></ViewPermissionGate>)
    expect(mounted).not.toHaveBeenCalled()
    expect(screen.getByText('代理ログイン（閲覧）中のため、ここでは変えられません')).toBeTruthy()
    expect(screen.getByText('書き込みに切り替えてから操作してください。')).toBeTruthy()
    expect(screen.queryByText(/オーナーか管理者に頼んでください/)).toBeNull()
    expect(screen.getByRole('link', { name: /請求へ/ }).getAttribute('href')).toBe('/hq/billing')
  })

  it('閲覧のみがオーナー専用の終了・再開画面を開いた時はオーナーへ、統括管理画面を開いた時は統括の管理者へ案内する', () => {
    signIn({ role: 'staff', readOnly: true, roleBundle: 'view_only', accountScope: 'all' })
    nav.path = '/hq/billing/resume'
    const view = render(<ViewPermissionGate><p>再開本文</p></ViewPermissionGate>)
    expect(screen.getByText('この画面を見る権限がありません')).toBeTruthy()
    expect(screen.getByText('オーナーに権限を頼んでください。')).toBeTruthy()

    nav.path = '/hq/billing/payment-recovery'
    view.rerender(<ViewPermissionGate><p>支払い本文</p></ViewPermissionGate>)
    expect(screen.getByText('統括の管理者に権限を頼んでください。')).toBeTruthy()
  })
})

describe('料金の入口と役割の組合せ', () => {
  for (const path of ['/hq/billing/last-line-end', '/hq/billing/resume', '/hq/billing/line-addition', '/hq/onboarding/card']) {
    it.each(['owner', 'admin', 'viewer', 'impread', 'impwrite'])('%s の入口を判定する：' + path, (actor) => {
      nav.path = path
      const read = actor === 'viewer' || actor === 'impread'
      signIn({ role: actor === 'admin' ? 'admin' : actor === 'viewer' ? 'staff' : 'owner', readOnly: read, accountScope: 'all', ...(actor === 'viewer' ? { roleBundle: 'view_only' } : {}) })
      if (actor.startsWith('imp')) rememberSessionSnapshot({ impersonation: { mode: actor === 'impread' ? 'read' : 'write' } } as unknown as Parameters<typeof rememberSessionSnapshot>[0])
      const view = gate()
      if (read) {
        expect(screen.queryByText('一覧の中身')).toBeNull()
        expect(view.container.querySelectorAll('[data-target-missing="forbidden"]')).toHaveLength(1)
        if (path.endsWith('last-line-end')) expect(screen.getByRole('heading', { name: '解約' })).toBeTruthy()
        if (actor === 'impread') expect(view.container.textContent).not.toContain('権限を頼んで')
      } else expect(screen.getByText('一覧の中身')).toBeTruthy()
    })
  }
})

it.each(['owner', 'admin', 'staff', 'viewer'] as const)('旧店舗追加は %s でも転送を妨げず、移動先で権限を確認する', (role) => {
  signIn({ role, accountScope: 'accounts', permissionKeys: [], permissionViewKeys: [] })
  nav.path = '/restaurant-test/stores/new'
  gate()
  expect(screen.getByText('一覧の中身')).toBeTruthy()
  cleanup()
  nav.path = '/accounts/new'
  signIn({ role, accountScope: 'accounts', permissionKeys: [], permissionViewKeys: [] })
  gate()
  expect(screen.queryByText('一覧の中身')).toBeNull()
  expect(screen.getByText('この画面を見る権限がありません')).toBeTruthy()
})
